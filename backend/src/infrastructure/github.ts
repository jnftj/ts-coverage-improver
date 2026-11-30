import { fetchGitHubTree } from './git-checkout';
import type { WorkerScratchSpace } from './resources';
import type { Artifact } from '../domain/coverage';
import { Problem } from '../domain/errors';
import type { JobRecord as Job } from '../domain/job';
import type {
  Publisher,
  PullObservation,
  RemoteCoveragePull,
  SourceHost,
  PullInspector,
  ResolutionPublisher,
} from '../application/ports';
import { GitHubClient, type Pull, type Ref } from './github-client';
import { pullTarget } from './github-pull-body';
import { PullPublication } from './github-publication';
import { PullResolution } from './github-resolution';

const maxOpenPullPages = 10;
type ListedPull = Pull & { body: string | null };

export class GitHub implements SourceHost, Publisher, PullInspector, ResolutionPublisher {
  private readonly client: GitHubClient;
  private readonly resolution: PullResolution;

  constructor(
    private readonly repo: string,
    private readonly token?: string,
    fetcher: typeof fetch = fetch,
    private readonly resources?: WorkerScratchSpace,
  ) {
    this.client = new GitHubClient(repo, token, fetcher);
    this.resolution = new PullResolution(
      this.client,
      () => this.head(),
      (sha) => this.checkout(sha),
    );
  }

  async head(options?: { requirePush?: boolean }) {
    const { default_branch: branch, permissions } = await this.client.request<{
      default_branch: string;
      permissions?: { push?: boolean };
    }>('');
    if (options?.requirePush && permissions?.push === false)
      throw new Problem(
        'execution',
        'The connected GitHub account has no push access to this repository.',
      );
    const ref = await this.client.request<Ref>(
      '/git/ref/heads/' + branch.split('/').map(encodeURIComponent).join('/'),
    );
    return { branch, sha: ref.object.sha };
  }
  checkout(sha: string) {
    return fetchGitHubTree(this.repo, sha, this.token, this.resources);
  }
  async inspectPull(url: string): Promise<PullObservation> {
    const pull = await this.client.request<{
      state: string;
      merged: boolean;
      base: { ref: string };
      head: { sha: string };
    }>('/pulls/' + this.client.pullNumber(url));
    const revision = { headSha: pull.head?.sha || null, baseBranch: pull.base?.ref || null };
    if (pull.state === 'open') return { state: 'open', ...revision };
    if (pull.state !== 'closed' || typeof pull.merged !== 'boolean')
      throw new Problem('transient', 'GitHub returned an incomplete pull request state');
    if (!pull.merged) return { state: 'closed', ...revision };
    const repository = await this.client.request<{ default_branch: string }>('');
    return {
      state: pull.base.ref === repository.default_branch ? 'merged' : 'closed',
      ...revision,
    };
  }
  async openPulls() {
    const pulls: RemoteCoveragePull[] = [];
    for (let page = 1; page <= maxOpenPullPages; page++) {
      const batch = await this.client.request<ListedPull[]>(
        '/pulls?state=open&per_page=100&page=' + page,
      );
      for (const pull of batch) {
        const jobId = /^coverage\/job-([a-zA-Z0-9-]+)$/.exec(pull.head.ref)?.[1];
        if (!jobId || pull.head.repo?.full_name.toLowerCase() !== this.repo.toLowerCase()) continue;
        const target = pullTarget(pull.body ?? '');
        pulls.push({
          jobId,
          target,
          url: this.client.pullUrl(pull),
          headSha: pull.head.sha || null,
          baseBranch: pull.base?.ref || null,
        });
      }
      if (batch.length < 100) return pulls;
    }
    // Reconciliation treats missing results as significant. Keep the prior registry on overflow.
    throw new Problem(
      'execution',
      'GitHub reconciliation requires fewer than 1,000 open pull requests.',
    );
  }

  resolutionSource(url: string, baseBranch: string, path: string) {
    return this.resolution.resolutionSource(url, baseBranch, path);
  }

  publishResolution(job: Job, artifact: Artifact, saveVerifiedHead: (sha: string) => void) {
    return this.resolution.publishResolution(job, artifact, saveVerifiedHead);
  }

  async publish(job: Job, artifact: Artifact, saveVerifiedHead: (sha: string) => void) {
    return new PullPublication(
      { api: this.client, head: () => this.head(), inspectPull: (url) => this.inspectPull(url) },
      job,
      artifact,
      saveVerifiedHead,
    ).run();
  }
}
