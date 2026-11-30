import { eligible } from '../domain/coverage';
import { Problem } from '../domain/errors';
import { safePath } from '../domain/paths';
import { type JobRecord as Job } from '../domain/job';
import type { ResolutionPublisher, SourceHost } from './ports';
import type { JobProgress } from './job-progress';
import type { RepositoryMeasurements } from './repository-measurements';
import type { VerifyProposal } from './verify-proposal';
import type { PublishProposal } from './publish-proposal';
import { availablePath, testDestination } from './test-placement';

export class ResolvePull {
  constructor(
    private readonly progress: JobProgress,
    private readonly source: SourceHost,
    private readonly publisher: Pick<ResolutionPublisher, 'resolutionSource'>,
    private readonly measurements: RepositoryMeasurements,
    private readonly proposals: { verification: VerifyProposal; publication: PublishProposal },
  ) {}

  async execute(job: Job, signal: AbortSignal) {
    const { store, threshold } = this.progress.context;
    const { verification, publication } = this.proposals;
    const { head, snapshot, path, proposal, originalPath, current } = await this.loadPull(
      job,
      signal,
    );
    const tree = await this.source.checkout(head.sha);
    try {
      signal.throwIfAborted();
      const guidance = this.measurements.refreshTestGuidance(tree, head.sha);
      const needsNewPath = !availablePath(tree, originalPath);
      const suffix = job.id.slice(0, 8);
      this.progress.update(job, 'measuring');
      const measurement = await this.measurements.improvement(
        snapshot.id,
        path,
        tree,
        needsNewPath ? { target: path, suffix } : undefined,
        signal,
      );
      signal.throwIfAborted();
      const before = measurement.files.find((file) => file.path === path);
      if (!before || !eligible(before, 100))
        throw new Problem(
          'conflict',
          'The current scan has no uncovered measured lines for this file.',
        );
      const scanned = store.scanFile(snapshot.id, path)?.lines;
      if (scanned?.covered !== before.lines?.covered || scanned?.total !== before.lines?.total)
        throw new Problem('conflict', 'Baseline measurement differs from saved coverage.');
      const destination = needsNewPath
        ? testDestination(tree, path, suffix, measurement.testDestination)
        : originalPath;
      const request = { tree, baseline: measurement, before, destination, signal };
      const previousTest = current.content.toString();
      const reviewerEdited = !current.content.equals(Buffer.from(proposal.content));
      this.progress.update(job, 'generating');
      const evidence = {
        ...head,
        threshold,
        resolution: { headSha: current.headSha, originalPath },
      };
      if (!needsNewPath) {
        const verified = await verification
          .verify(request, previousTest)
          .catch((error: unknown) => {
            if (!(error instanceof Problem) || error.code !== 'candidate') throw error;
            return null;
          });
        if (verified) {
          this.progress.update(job, 'verifying');
          await publication.publish(job, { ...verified, ...evidence });
          return;
        }
      }
      if (reviewerEdited)
        throw new Problem(
          'conflict',
          'The edited PR test needs attention. Update it on GitHub, then Resolve again.',
        );
      const verified = await verification.generateAndVerify({
        ...request,
        job,
        guidance,
        previousTest,
      });
      await publication.publish(job, { ...verified, ...evidence });
    } finally {
      await tree.close?.();
    }
  }

  private async loadPull(job: Job, signal: AbortSignal) {
    const { store, repo } = this.progress.context;
    const head = await this.source.head({ requirePush: true });
    signal.throwIfAborted();
    const snapshot = store.latestScan(repo);
    if (
      !snapshot ||
      snapshot.id !== job.scanId ||
      snapshot.sha !== head.sha ||
      snapshot.branch !== head.branch
    )
      throw new Problem(
        'conflict',
        'The default branch changed. Resolve again after coverage updates.',
      );
    const path = job.target!;
    const proposal = store.pullProposal(repo, job.url!)?.artifact;
    if (!proposal)
      throw new Problem(
        'conflict',
        'The open pull request and its saved test could not be confirmed.',
      );
    const originalPath = safePath(proposal.path);
    const current = await this.publisher.resolutionSource(job.url!, head.branch, originalPath);
    signal.throwIfAborted();
    return { head, snapshot, path, proposal, originalPath, current };
  }
}
