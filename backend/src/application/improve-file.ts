import { eligible } from '../domain/coverage';
import { Problem } from '../domain/errors';
import { type JobRecord as Job } from '../domain/job';
import type { SourceHost } from './ports';
import type { JobProgress } from './job-progress';
import type { RepositoryMeasurements } from './repository-measurements';
import type { VerifyProposal } from './verify-proposal';
import type { PublishProposal } from './publish-proposal';
import { testDestination } from './test-placement';

export class ImproveFile {
  constructor(
    private readonly progress: JobProgress,
    private readonly source: SourceHost,
    private readonly measurements: RepositoryMeasurements,
    private readonly verification: VerifyProposal,
    private readonly publication: PublishProposal,
  ) {}

  async execute(job: Job, signal: AbortSignal) {
    const { store, repo, threshold } = this.progress.context;
    signal.throwIfAborted();
    const snapshot = store.latestScan(repo);
    const head = await this.source.head({ requirePush: !job.dryRun });
    signal.throwIfAborted();
    if (
      !snapshot ||
      snapshot.id !== job.scanId ||
      head.sha !== snapshot.sha ||
      head.branch !== snapshot.branch
    )
      throw new Problem(
        'conflict',
        'Stale base. Wait for coverage to update on the current revision.',
      );

    const path = job.target!;
    const scanned = store.scanFile(snapshot.id, path);
    if (scanned && !eligible(scanned, threshold))
      throw new Problem('conflict', 'This file already meets the current coverage target.');
    const tree = await this.source.checkout(head.sha);
    try {
      signal.throwIfAborted();
      const guidance = this.measurements.refreshTestGuidance(tree, head.sha);
      this.progress.update(job, 'measuring');
      const suffix = job.id.slice(0, 8);
      const measurement = await this.measurements.improvement(
        snapshot.id,
        path,
        tree,
        { target: path, suffix },
        signal,
      );
      signal.throwIfAborted();
      const before = measurement.files.find((file) => file.path === path);
      if (
        !before ||
        !eligible(before, threshold) ||
        !scanned?.lines ||
        scanned.lines.covered !== before.lines?.covered ||
        scanned.lines.total !== before.lines?.total
      )
        throw new Problem('conflict', 'Baseline measurement differs from saved coverage.');
      const destination = testDestination(tree, path, suffix, measurement.testDestination);
      this.progress.update(job, 'generating');
      const result = await this.verification.generateAndVerify({
        job,
        tree,
        baseline: measurement,
        before,
        destination,
        guidance,
        signal,
      });
      signal.throwIfAborted();
      const artifact = { ...result, ...head, threshold };
      if (job.dryRun) this.progress.update(job, 'preview ready', { artifact });
      else await this.publication.publish(job, artifact);
    } finally {
      await tree.close?.();
    }
  }
}
