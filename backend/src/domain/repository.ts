import type { PullState, SavedRepository, SyncRecord } from '@tscoverage/contract';
import { ImprovementInProgress, Problem } from './errors';
import type { Snapshot } from './coverage';
import type { JobRecord as Job } from './job';

export class CoverageRepository {
  constructor(private readonly repository: SavedRepository | undefined) {}

  canRemove(work: { checking: boolean; running: boolean; pendingPublication: boolean }) {
    if (!this.repository) return false;
    if (work.checking)
      throw new Problem('conflict', 'Wait for the GitHub check before removing this repository.');
    if (work.running)
      throw new Problem('conflict', 'Wait for the active job before removing this repository.');
    if (work.pendingPublication)
      throw new Problem('conflict', 'Resume pending publication before removing this repository.');
    return true;
  }

  isPublishablePreview(job: Job | undefined): job is Job & {
    target: string;
    artifact: NonNullable<Job['artifact']>;
  } {
    return Boolean(
      job?.stage === 'preview ready' &&
      job.kind === 'improvement' &&
      job.target &&
      job.dryRun &&
      job.artifact &&
      this.repository?.mode === 'github',
    );
  }

  assertPreviewBase(
    job: Job & { artifact: NonNullable<Job['artifact']> },
    latest: Omit<Snapshot, 'files'> | undefined,
    sync: SyncRecord | null,
  ) {
    if (
      !latest ||
      latest.id !== job.scanId ||
      latest.sha !== job.artifact.sha ||
      latest.branch !== job.artifact.branch ||
      sync?.phase === 'retrying' ||
      sync?.phase === 'scan-failed' ||
      (sync?.headSha && (sync.headSha !== latest.sha || sync.headBranch !== latest.branch))
    )
      throw new Problem('conflict', 'The preview base is stale. Scan and generate a new preview.');
  }

  assertFileAvailable(pullState: PullState | undefined, competing?: Job) {
    if (pullState === 'open' || pullState === 'merging')
      throw new Problem(
        'conflict',
        'This file already has an open or recently merged coverage pull request.',
      );
    if (competing) throw new ImprovementInProgress(competing);
  }
}
