import { isUtf8 } from 'node:buffer';
import type { Checkout, PublishedPull } from '../application/ports';
import type { Artifact } from '../domain/coverage';
import { Problem } from '../domain/errors';
import type { JobRecord as Job } from '../domain/job';
import type { Commit, GitHubClient, Pull, Ref } from './github-client';

export class PullResolution {
  constructor(
    private readonly client: GitHubClient,
    private readonly head: () => Promise<{ branch: string; sha: string }>,
    private readonly checkout: (sha: string) => Promise<Checkout>,
  ) {}

  private async resolutionPull(url: string, base: string) {
    const pull = await this.client.request<Pull>('/pulls/' + this.client.pullNumber(url));
    if (
      pull.state !== 'open' ||
      pull.base?.ref !== base ||
      pull.head?.repo?.full_name.toLowerCase() !== this.client.repo.toLowerCase() ||
      !/^coverage\/job-[a-zA-Z0-9-]+$/.test(pull.head.ref) ||
      this.client.pullUrl(pull) !== url
    )
      throw new Problem(
        'conflict',
        'The pull request must still be open on its coverage branch and target the default branch.',
      );
    return pull;
  }
  private async checkResolutionFiles(url: string, path: string) {
    const files = await this.client.request<{ filename: string; status: string }[]>(
      '/pulls/' + this.client.pullNumber(url) + '/files?per_page=2',
    );
    if (files.length !== 1 || files[0]?.filename !== path || files[0]?.status !== 'added')
      throw new Problem(
        'conflict',
        'The PR contains other changes. Resolve those on GitHub to preserve them.',
      );
  }
  async resolutionSource(url: string, baseBranch: string, path: string) {
    const pull = await this.resolutionPull(url, baseBranch);
    await this.checkResolutionFiles(url, path);
    const checkout = await this.checkout(pull.head.sha);
    try {
      const content = checkout.get(path);
      if (!content || content.length > 64000 || content.includes(0) || !isUtf8(content))
        throw new Problem('conflict', 'The PR test could not be read as a supported test file.');
      return { headSha: pull.head.sha, content };
    } finally {
      await checkout.close?.();
    }
  }
  async publishResolution(
    job: Job,
    artifact: Artifact,
    saveVerifiedHead: (sha: string) => void,
  ): Promise<PublishedPull> {
    const expected = artifact.resolution;
    const url = job.url;
    if (!url || !expected) throw new Problem('execution', 'The verified resolution is incomplete.');
    const pull = await this.resolutionPull(url, artifact.branch);
    const baseCommit = await this.client.request<Commit>('/git/commits/' + artifact.sha);
    const proposed = await this.client.request<{ sha: string }>('/git/trees', {
      base_tree: baseCommit.tree.sha,
      tree: [{ path: artifact.path, mode: '100644', type: 'blob', content: artifact.content }],
    });
    const parents = [expected.headSha, artifact.sha];
    const matches = (commit: Commit) =>
      commit.tree.sha === proposed.sha &&
      commit.parents.length === parents.length &&
      commit.parents.every((parent, i) => parent.sha === parents[i]);
    const observation = (sha: string): PublishedPull => ({
      url,
      state: 'open',
      headSha: sha,
      baseBranch: artifact.branch,
    });
    if (job.verifiedHeadSha && pull.head.sha === job.verifiedHeadSha) {
      const published = await this.client.request<Commit>('/git/commits/' + job.verifiedHeadSha);
      if (matches(published)) return observation(job.verifiedHeadSha);
    }
    if (pull.head.sha !== expected.headSha)
      throw new Problem(
        'conflict',
        'The PR branch changed during verification. Resolve again against the latest head.',
      );
    await this.checkResolutionFiles(url, expected.originalPath);
    const checkBase = async () => {
      const current = await this.head();
      if (current.sha !== artifact.sha || current.branch !== artifact.branch)
        throw new Problem(
          'conflict',
          'The default branch changed during verification. Resolve again after coverage updates.',
        );
    };
    await checkBase();
    let next = job.verifiedHeadSha;
    if (!next) {
      const commit = await this.client.request<{ sha: string }>('/git/commits', {
        message: 'Resolve coverage test against ' + artifact.branch,
        tree: proposed.sha,
        parents,
      });
      next = commit.sha;
      saveVerifiedHead(next);
    } else if (!matches(await this.client.request<Commit>('/git/commits/' + next))) {
      throw new Problem(
        'conflict',
        'The checked resolution commit differs from the verified test.',
      );
    }
    const latest = await this.resolutionPull(url, artifact.branch);
    if (latest.head.sha !== expected.headSha)
      throw new Problem(
        'conflict',
        'The PR branch changed during verification. Resolve again against the latest head.',
      );
    await checkBase();
    // A merge commit preserves the PR head and base in its history. A fast-forward update protects concurrent edits.
    const reference = await this.client.request<Ref>(
      '/git/refs/heads/' + latest.head.ref,
      { sha: next, force: false },
      false,
      'PATCH',
    );
    const observed = await this.resolutionPull(url, artifact.branch);
    if (reference.object.sha === next && observed.head.sha === expected.headSha)
      throw new Problem('transient', 'Waiting for GitHub to confirm the updated PR head.');
    if (reference.object.sha !== next || observed.head.sha !== next)
      throw new Problem('conflict', 'The PR branch differs from the verified resolution.');
    return observation(next);
  }
}
