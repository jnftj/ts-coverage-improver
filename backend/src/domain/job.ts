import type { PullRevision } from '@tscoverage/contract';
import { isActiveStage, runningStages, type ActiveStage, type Stage } from './job-stages';
import type { Artifact } from './coverage';
import { Problem } from './errors';

export const maxJobAttempts = 3;

export interface JobRecord {
  verifiedHeadSha?: string | null;
  id: string;
  repo: string;
  kind: 'scan' | 'improvement' | 'resolution';
  stage: Stage;
  scanId: string | null;
  target: string | null;
  createdAt: string;
  updatedAt: string;
  attempts: number;
  reason: string | null;
  detail?: string;
  force?: boolean;
  dryRun?: boolean;
  cancelRequested?: boolean;
  repairRounds?: number;
  url: string | null;
  artifact: Artifact | null;
}
export function publicationFailure(
  job: JobRecord,
  returned: PullRevision,
  latest: PullRevision,
): string | undefined {
  if (!job.verifiedHeadSha || !returned.headSha || !latest.headSha)
    return 'Pull request head could not be confirmed during publication.';
  if (returned.headSha !== job.verifiedHeadSha || latest.headSha !== job.verifiedHeadSha)
    return 'Pull request head differs from the verified proposal.';
  const branch = job.artifact?.branch;
  if (!branch || returned.baseBranch !== branch || latest.baseBranch !== branch)
    return 'Pull request does not target the measured base branch.';
}

const next: Record<ActiveStage, readonly Stage[]> = {
  queued: ['preparing', 'cancelled'],
  preparing: ['measuring', 'publishing', 'PR already open', 'cancelled'],
  measuring: ['scanned', 'generating', 'cancelled'],
  generating: ['verifying', 'cancelled'],
  verifying: ['publishing', 'preview ready', 'PR already open', 'cancelled'],
  publishing: ['PR opened', 'PR updated', 'preview ready', 'PR already open'],
};
export class JobTransitionError extends Error {
  override name = 'JobTransitionError';
}

type StageRule = {
  kinds: readonly JobRecord['kind'][];
  needsUrl?: true;
  checkpoint?: 'publication' | 'preview';
};

const testJobs = ['improvement', 'resolution'] as const;
const stageRules: Partial<Record<Stage, StageRule>> = {
  scanned: { kinds: ['scan'] },
  generating: { kinds: testJobs },
  verifying: { kinds: testJobs },
  publishing: { kinds: testJobs, checkpoint: 'publication' },
  'preview ready': { kinds: ['improvement'], checkpoint: 'preview' },
  'PR opened': { kinds: ['improvement'], needsUrl: true },
  'PR already open': { kinds: ['improvement'], needsUrl: true },
  'PR updated': { kinds: ['resolution'], needsUrl: true },
};

function isRepairRound(job: JobRecord, stage: Stage, repairRounds?: number) {
  return (
    job.stage === 'verifying' &&
    stage === 'generating' &&
    repairRounds === (job.repairRounds ?? 0) + 1
  );
}

function assertCancellable(job: JobRecord) {
  if (job.artifact)
    throw new JobTransitionError('A job with a publication checkpoint cannot be cancelled');
  if (job.stage !== 'queued' && !job.cancelRequested)
    throw new JobTransitionError('Invalid job transition without a cancellation request');
}

function assertCheckpoint(job: JobRecord, checkpoint: NonNullable<StageRule['checkpoint']>) {
  if (checkpoint === 'preview') {
    if (!job.artifact) throw new JobTransitionError('Preview requires a verified test');
    return;
  }
  if (!job.artifact || (job.kind === 'resolution' && !job.artifact.resolution))
    throw new JobTransitionError('Publication requires a verified test');
}

function requireTransition(
  job: JobRecord,
  stage: Stage,
  url: string | null = null,
  repairRounds?: number,
) {
  if (
    !isActiveStage(job.stage) ||
    (stage !== 'failed' &&
      !isRepairRound(job, stage, repairRounds) &&
      !next[job.stage].includes(stage))
  )
    throw new JobTransitionError(`Invalid job transition from ${job.stage} to ${stage}`);
  const rule = stageRules[stage];
  if (rule?.needsUrl && !url) throw new JobTransitionError('A published job requires its PR URL');
  if (rule?.checkpoint) assertCheckpoint(job, rule.checkpoint);
  if (stage === 'cancelled') assertCancellable(job);
  if (rule && !rule.kinds.includes(job.kind))
    throw new JobTransitionError('Stage does not match job type');
}

export class Job {
  constructor(
    private readonly job: JobRecord,
    private readonly available = 0,
  ) {}

  toRecord(): JobRecord & { available: number } {
    return { ...this.job, available: this.available };
  }

  checkpoint(artifact: Artifact, at: number): Job {
    return this.advance('publishing', { artifact }, at);
  }

  advance(
    stage: Stage,
    changes: {
      artifact?: Artifact;
      reason?: string;
      url?: string;
      detail?: string;
      repairRounds?: number;
    },
    at: number,
  ): Job {
    const updated = { ...this.job, ...changes, stage, updatedAt: new Date(at).toISOString() };
    requireTransition(
      { ...this.job, artifact: updated.artifact },
      stage,
      updated.url,
      changes.repairRounds,
    );
    return new Job(updated, this.available);
  }

  cancel(at: number) {
    // A saved checkpoint may already correspond to a remote PR.
    if (this.job.artifact)
      throw new Problem(
        'conflict',
        'Publication may have started. Resume this job to reconcile the pull request.',
      );
    return this.advance('cancelled', { reason: 'Cancelled from the dashboard.' }, at);
  }

  approvePreview(at: number): Job {
    if (
      this.job.stage !== 'preview ready' ||
      !this.job.dryRun ||
      this.job.kind !== 'improvement' ||
      !this.job.artifact
    )
      throw new JobTransitionError('Only a verified dry-run preview can be published');
    return new Job({
      ...this.job,
      stage: 'queued',
      reason: null,
      updatedAt: new Date(at).toISOString(),
    });
  }

  claim(at: number): Job {
    const claimed = this.advance('preparing', {}, at);
    return new Job({
      ...claimed.job,
      reason: null,
      detail: undefined,
      attempts: this.job.attempts + 1,
    });
  }

  retry(reason: string, at: number, earliest = 0) {
    const available = Math.max(earliest, at + 1000 * 2 ** this.job.attempts);
    return this.requeue(reason, at, available, this.job.attempts);
  }

  deferForSignIn(reason: string, at: number) {
    return this.requeue(reason, at, 0, Math.max(0, this.job.attempts - 1));
  }

  recoverAfterInterruption(at: number, recoveringStorage: boolean) {
    const reason = 'Worker interrupted';
    if (!recoveringStorage && this.job.attempts >= maxJobAttempts && !this.job.artifact) {
      this.requireRunning('failed');
      return this.advance('failed', { reason }, at);
    }
    return this.requeue(reason, at, 0, Math.max(0, this.job.attempts - Number(recoveringStorage)));
  }

  private requeue(reason: string, at: number, available: number, attempts: number) {
    this.requireRunning('queued');
    return new Job(
      {
        ...this.job,
        stage: 'queued',
        reason,
        attempts,
        updatedAt: new Date(at).toISOString(),
      },
      available,
    );
  }

  private requireRunning(stage: Stage) {
    if (!(runningStages as readonly Stage[]).includes(this.job.stage))
      throw new JobTransitionError(`Invalid job transition from ${this.job.stage} to ${stage}`);
  }
}
