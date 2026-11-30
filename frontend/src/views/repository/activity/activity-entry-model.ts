import {
  formatCoverage,
  isActiveStage,
  jobFailureReason,
  progressDetail,
  pullVerificationNotice,
  type Job,
} from '@/lib/coverage';

type ActivityCancellation = {
  cancellingJobId?: string;
  cancelPending?: boolean;
  cancelError?: Error | null;
};

export type ActivityActions = ActivityCancellation & {
  onPreview: (id: string) => void;
  onCancel: (id: string) => void;
};

function describeCancellation(
  job: Job,
  { cancellingJobId, cancelPending = true, cancelError }: ActivityCancellation,
) {
  const targeted = cancellingJobId === job.id;
  const error = targeted ? cancelError : undefined;
  if (!isActiveStage(job.stage) || job.stage === 'publishing' || job.result) {
    return { button: null, error };
  }
  const cancelling = targeted && cancelPending;
  const disabled = cancelling || job.cancelRequested;
  const label = cancelling
    ? 'Cancelling…'
    : job.cancelRequested
      ? 'Cancellation requested'
      : 'Cancel job';
  return { button: { label, disabled }, error };
}

function describeEvidence(job: Job, hasCoverage: boolean) {
  if (!hasCoverage) return null;
  const historical = job.url && pullVerificationNotice(job);
  if (
    historical ||
    job.pullState === 'merging' ||
    job.pullState === 'merged' ||
    job.pullState === 'closed'
  ) {
    const revision = job.result?.sha?.slice(0, 9);
    return revision && 'Verified on ' + revision;
  }
  return 'Proposed';
}

export function describeActivity(job: Job, activeJobs: Job[], cancellation: ActivityCancellation) {
  const reason = job.scanUnchanged ? null : job.reason && jobFailureReason(job.reason);
  const result = job.result;
  const lines =
    result?.before && result.after && formatCoverage('lines', result.after, result.before);
  const branches =
    (result?.beforeBranches || result?.afterBranches) &&
    formatCoverage('branches', result.afterBranches, result.beforeBranches ?? null);
  return {
    name: job.target ?? 'Repository scan',
    detail: reason || lines || branches || (job.scanUnchanged ? 'No change' : null),
    branches: lines && branches,
    evidence: describeEvidence(job, Boolean(lines || branches)),
    progress: progressDetail(job, activeJobs),
    failure: job.stage === 'failed' ? reason : null,
    cancel: describeCancellation(job, cancellation),
    showPreview: job.stage === 'preview ready',
    pullUrl: job.url,
  };
}

export type ActivityEntryModel = ReturnType<typeof describeActivity>;
