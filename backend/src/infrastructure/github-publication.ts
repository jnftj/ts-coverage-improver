import type { PublishedPull, PullObservation } from '../application/ports';
import { truncateUtf8 } from '../application/text';
import type { Artifact } from '../domain/coverage';
import { Problem } from '../domain/errors';
import { maxJobAttempts, type JobRecord as Job } from '../domain/job';
import { safePath } from '../domain/paths';
import type { Commit, GitHubClient, Pull, Ref } from './github-client';
import { pullBody } from './github-pull-body';
import { operationalLog } from './operational-log';

const coverageLabel = 'coverage-improvement';

interface PublicationClient {
  api: GitHubClient;
  head(): Promise<{ branch: string; sha: string }>;
  inspectPull(url: string): Promise<PullObservation>;
}

export class PullPublication {
  private readonly client: GitHubClient;
  private readonly branch: string;
  private readonly refPath: string;
  private verifiedHeadSha: string | null;

  constructor(
    private readonly host: PublicationClient,
    private readonly job: Job,
    private readonly artifact: Artifact,
    private readonly saveVerifiedHead: (sha: string) => void,
  ) {
    if (!/^[a-zA-Z0-9-]+$/.test(job.id))
      throw new Problem('execution', 'Invalid publication job ID');
    this.client = host.api;
    this.branch = 'coverage/job-' + job.id;
    this.refPath = '/git/ref/heads/' + this.branch;
    this.verifiedHeadSha = job.verifiedHeadSha ?? null;
  }

  async run() {
    const proposedTree = await this.createTree();
    const recovered = await this.existing();
    if (recovered) return this.publication(recovered, proposedTree);
    await this.confirmBase(proposedTree);
    const ref = await this.ensureBranch(proposedTree);
    await this.confirmBase(proposedTree);
    return this.openPull(ref.object.sha, proposedTree);
  }

  private async createTree() {
    const { artifact } = this;
    const baseCommit = await this.client.request<Commit>('/git/commits/' + artifact.sha);
    // Creating unreferenced Git objects is idempotent. This tree contains exactly the validated file addition.
    const proposed = await this.client.request<{ sha: string }>('/git/trees', {
      base_tree: baseCommit.tree.sha,
      tree: [{ path: artifact.path, mode: '100644', type: 'blob', content: artifact.content }],
    });
    return proposed.sha;
  }

  private async existing() {
    const branch = this.branch;
    // The generated head identifies the job across retargets. Prefer its original (oldest) PR.
    const query = new URLSearchParams({
      head: this.client.repo.split('/')[0] + ':' + branch,
      state: 'all',
      sort: 'created',
      direction: 'asc',
      per_page: '100',
    });
    for (let page = 1; ; page++) {
      const batch = await this.client.request<Pull[]>('/pulls?' + query + '&page=' + page);
      const found = batch.find(
        (p) =>
          p.head.ref === branch &&
          p.head.repo?.full_name.toLowerCase() === this.client.repo.toLowerCase(),
      );
      if (found || batch.length < 100) return found;
    }
  }

  private async matchesArtifact(sha: string, proposedTree: string) {
    const commit = await this.client.request<Commit>('/git/commits/' + encodeURIComponent(sha));
    return (
      commit.parents.length === 1 &&
      commit.parents[0]?.sha === this.artifact.sha &&
      commit.tree.sha === proposedTree
    );
  }

  private rememberHead(sha: string) {
    this.saveVerifiedHead(sha);
    this.verifiedHeadSha = sha;
  }

  private async publication(pull: Pull, proposedTree: string): Promise<PublishedPull> {
    const url = this.client.pullUrl(pull);
    const observed =
      pull.state === 'open'
        ? {
            state: 'open' as const,
            headSha: pull.head.sha || null,
            baseBranch: pull.base?.ref || null,
          }
        : await this.host.inspectPull(url);
    // A lost response can predate the local head checkpoint on older databases.
    if (
      !this.verifiedHeadSha &&
      observed.headSha &&
      (await this.matchesArtifact(observed.headSha, proposedTree))
    )
      this.rememberHead(observed.headSha);
    if (
      observed.headSha &&
      observed.headSha === this.verifiedHeadSha &&
      observed.baseBranch === this.artifact.branch
    )
      await this.labelPull(url);
    return { ...observed, url };
  }

  private async cleanOrphan(error: unknown, proposedTree: string) {
    if (
      !(error instanceof Problem) ||
      error.code === 'github-auth' ||
      (error.code === 'transient' && this.job.attempts < maxJobAttempts)
    )
      return;
    try {
      // Never delete the default branch or one with a PR or unrelated changes.
      if ((await this.host.head()).branch === this.branch || (await this.existing())) return;
      const ref = await this.client.request<Ref | null>(this.refPath, undefined, true);
      if (
        !ref ||
        (this.verifiedHeadSha
          ? this.verifiedHeadSha !== ref.object.sha
          : !(await this.matchesArtifact(ref.object.sha, proposedTree)))
      )
        return;
      await this.client.request('/git/refs/heads/' + this.branch, undefined, true, 'DELETE');
    } catch (cleanupError) {
      operationalLog.log(
        'warn',
        'github.orphan_cleanup_failed',
        { repository: this.client.repo, jobId: this.job.id },
        cleanupError,
      );
    }
  }

  private async confirmBase(proposedTree: string) {
    try {
      const current = await this.host.head();
      if (current.sha !== this.artifact.sha || current.branch !== this.artifact.branch)
        throw new Problem('conflict', 'Stale base. Run a new scan');
    } catch (error) {
      await this.cleanOrphan(error, proposedTree);
      throw error;
    }
  }

  private async ensureBranch(proposedTree: string) {
    let ref = await this.client.request<Ref | null>(this.refPath, undefined, true);
    if (!ref) {
      if (!this.verifiedHeadSha) {
        const commit = await this.client.request<{ sha: string }>('/git/commits', {
          message: 'Test ' + this.job.target + ' coverage',
          tree: proposedTree,
          parents: [this.artifact.sha],
        });
        if (!(await this.matchesArtifact(commit.sha, proposedTree)))
          throw new Problem('execution', 'Publication commit differs from the verified artifact');
        // Persist the expected head before creating a branch so a crash can safely reconcile it.
        this.rememberHead(commit.sha);
      } else if (!(await this.matchesArtifact(this.verifiedHeadSha, proposedTree))) {
        throw new Problem('conflict', 'Publication checkpoint differs from the verified artifact');
      }
      try {
        ref = await this.client.request<Ref>('/git/refs', {
          ref: 'refs/heads/' + this.branch,
          sha: this.verifiedHeadSha,
        });
      } catch (error) {
        ref = await this.client.request<Ref | null>(this.refPath, undefined, true);
        if (!ref) throw error;
      }
    }
    if (
      this.verifiedHeadSha
        ? ref.object.sha !== this.verifiedHeadSha
        : !(await this.matchesArtifact(ref.object.sha, proposedTree))
    )
      throw new Problem('conflict', 'Publication branch differs from the verified artifact');
    if (!this.verifiedHeadSha) this.rememberHead(ref.object.sha);
    return ref;
  }

  private async openPull(headSha: string, proposedTree: string) {
    const target = safePath(this.job.target ?? this.artifact.before.path);
    const body = pullBody(target, this.artifact, headSha);
    let pull: Pull;
    try {
      pull = await this.client.request<Pull>('/pulls', {
        head: this.branch,
        base: this.artifact.branch,
        title: 'Improve test coverage for ' + truncateUtf8(target, 220),
        body,
      });
    } catch (error) {
      const found = await this.existing();
      if (!found) {
        await this.cleanOrphan(error, proposedTree);
        throw error;
      }
      pull = found;
    }
    return this.publication(pull, proposedTree);
  }

  private async labelPull(url: string) {
    const number = url.slice(url.lastIndexOf('/') + 1);
    try {
      if (!(await this.client.request('/labels/' + coverageLabel, undefined, true))) {
        await this.client.request('/labels', {
          name: coverageLabel,
          color: '426a99',
          description: 'Verified test coverage improvement',
        });
      }
      await this.client.request('/issues/' + number + '/labels', { labels: [coverageLabel] });
    } catch {
      // The PR already exists. File identity and duplicate detection are independent of its label.
      operationalLog.log('warn', 'github.pr_label_failed', {
        repository: this.client.repo,
        pull: number,
      });
    }
  }
}
