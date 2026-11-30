import { type JobRecord as Job } from '../domain/job';
import { type Artifact } from '../domain/coverage';
import type { Publisher, ResolutionPublisher } from './ports';
import type { PullSynchronizer } from './synchronize-pulls';
import type { JobProgress } from './job-progress';

export class PublishProposal {
  constructor(
    private readonly progress: JobProgress,
    private readonly publisher: Publisher & Pick<ResolutionPublisher, 'publishResolution'>,
    private readonly synchronize: PullSynchronizer,
  ) {}

  async checkOpenPull(job: Job) {
    const pulls = await this.synchronize(
      this.progress.context.repo,
      this.progress.context.store,
      job.kind === 'scan' ? job.id : undefined,
    );
    if (job.artifact && pulls.some((pull) => pull.jobId === job.id)) return false;
    const existing = pulls.find((p) => p.target === job.target && p.jobId !== job.id);
    if (!existing) return false;
    this.progress.update(job, 'PR already open', { url: existing.url });
    return true;
  }
  async publish(job: Job, artifact: Artifact) {
    this.progress.update(job, 'publishing', { artifact });
    const { store, repo } = this.progress.context;
    if (job.kind === 'resolution') {
      const revision = store.pullRevision(repo);
      const pull = await this.publisher.publishResolution(job, artifact, (sha) =>
        store.saveVerifiedHead(job, sha),
      );
      store.finishResolution(job, pull, revision);
      return;
    }
    if (await this.checkOpenPull(job)) return;
    const revision = store.pullRevision(repo);
    const pull = await this.publisher.publish(job, artifact, (sha) =>
      store.saveVerifiedHead(job, sha),
    );
    if (pull) store.finishPublication(job, pull, revision);
    else this.progress.update(job, 'preview ready');
  }
}
