import {
  isActiveStage,
  jobFailureReason,
  pendingCoverage,
  percent,
  progressDetail,
  stageLabel,
  pullVerificationNotice,
  pullStageLabel,
  type FileRow,
  type Job,
  type Status,
} from '@/lib/coverage';
import type { QueueFeedback } from '../repository-actions';

type Scan = NonNullable<Status['scan']>;
type RowRequest = {
  threshold: number;
  loadingPage: boolean;
  submitting: boolean;
  feedback?: QueueFeedback;
  pausedReason?: string;
};

function describeJob(file: FileRow, scan: Scan, jobs: Job[], request: RowRequest) {
  // An active job still owns the file after a newer scan.
  const active = jobs.find((job) => job.target === file.path && isActiveStage(job.stage));
  const onThisScan = (job: Job) => job.target === file.path && job.scanId === scan.id;
  const latest = active ?? jobs.find(onThisScan);
  const canShowPreview =
    !active && !file.openPullUrl && file.pull?.state !== 'open' && file.pull?.state !== 'merging';
  const preview = canShowPreview
    ? jobs.find(
        (job) => onThisScan(job) && job.stage === 'preview ready' && job.result?.sha === scan.sha,
      )
    : undefined;

  let progress = '';
  if (request.submitting) {
    progress = 'Submitting…';
  } else if (active) {
    progress = stageLabel(active.stage);
  } else if (request.feedback?.jobId) {
    progress = 'In progress';
  }

  return {
    active,
    latest,
    preview,
    progress,
    failure: !progress && latest?.stage === 'failed' ? latest : undefined,
  };
}

function describeVerification(pull: FileRow['pull'], scan: Scan) {
  if (!pull || (pull.state !== 'open' && pull.state !== 'merging')) return {};

  const notice = pull.after ? pullVerificationNotice(pull) : undefined;
  const { baseSha, verifiedBaseBranch, baseBranch, after } = pull;
  const differentCommit = baseSha && baseSha !== scan.sha;
  const differentBranch =
    verifiedBaseBranch && (verifiedBaseBranch !== scan.branch || verifiedBaseBranch !== baseBranch);
  const pendingNotice =
    notice ?? (differentCommit ? 'Default branch changed since verification' : undefined);

  if (!baseSha || (!notice && !differentBranch && !differentCommit)) return { pendingNotice };

  const label = notice ? 'Previously verified on ' : 'Verified on ';
  const branch = differentBranch ? verifiedBaseBranch + ' at ' : '';
  const counts = after ? ` · ${after.covered}/${after.total} lines` : '';
  return { pendingNotice, verification: label + branch + baseSha.slice(0, 9) + counts };
}

function describePull(file: FileRow, scan: Scan, activeJob?: Job) {
  const pull = file.pull;
  const { verification, pendingNotice } = describeVerification(pull, scan);
  const openUrl = pull?.state === 'open' ? pull.url : file.openPullUrl;
  const mergingUrl = pull?.state === 'merging' ? pull.url : undefined;

  const canResolveOnBranch =
    pull?.state === 'open' && (!pull.baseBranch || pull.baseBranch === scan.branch);
  const resolutionNeeded = activeJob?.kind === 'resolution' || (pendingNotice && pull?.after);
  const resolveUrl = canResolveOnBranch && resolutionNeeded ? pull.url : undefined;

  return { openUrl, mergingUrl, resolveUrl, verification, pendingNotice };
}

function announceRow(
  file: FileRow,
  pull: ReturnType<typeof describePull>,
  job: ReturnType<typeof describeJob>,
  submitting: boolean,
) {
  if (submitting) return 'Submitting';
  if (job.active) return job.active.stage;
  if (pull.mergingUrl) return pullStageLabel('merging');
  if (file.pull?.state === 'merged') {
    return 'Latest scan · ' + (file.excludedBy ? 'Ignored' : percent(file.lines));
  }
  if (file.pull?.state) return pullStageLabel(file.pull.state);
  return job.latest?.stage;
}

function describeCoverage(file: FileRow, scan: Scan, previewJob?: Job) {
  const preview = previewJob?.result?.after ?? undefined;
  const after = pendingCoverage(file, scan) ?? preview;
  return {
    lines: file.lines,
    preview,
    after,
    gain: after && file.lines ? after.covered - file.lines.covered : 0,
    previewBranches: previewJob?.result?.afterBranches,
  };
}

type PrimaryAction =
  | { kind: 'resolving' }
  | { kind: 'pull'; url: string; merging: boolean }
  | { kind: 'preview'; id: string }
  | { kind: 'improve' }
  | { kind: 'none' };

type SecondaryAction = 'improve' | 'resolve' | 'dry-run' | null;

function describeActions(
  job: ReturnType<typeof describeJob>,
  pull: ReturnType<typeof describePull>,
  showImprove: boolean,
): { primary: PrimaryAction; secondary: SecondaryAction } {
  const { openUrl, mergingUrl, resolveUrl } = pull;
  const url = openUrl ?? mergingUrl;
  const previewId = job.preview?.id;
  let primary: PrimaryAction = { kind: 'none' };
  if (job.progress && resolveUrl) primary = { kind: 'resolving' };
  else if (url) primary = { kind: 'pull', url, merging: Boolean(mergingUrl) };
  else if (previewId) primary = { kind: 'preview', id: previewId };
  else if (showImprove) primary = { kind: 'improve' };

  let secondary: SecondaryAction = null;
  if (!job.progress) {
    if (previewId) secondary = showImprove ? 'improve' : null;
    else if (resolveUrl) secondary = 'resolve';
    else if (showImprove && !job.preview) secondary = 'dry-run';
  }
  return { primary, secondary };
}

function describeFailure(failure?: Job) {
  if (!failure) return undefined;
  return jobFailureReason(
    failure.reason ?? (failure.kind === 'resolution' ? 'Resolution failed' : 'Improvement failed'),
  );
}

function coverageTargetMet(file: FileRow) {
  return (
    !file.excludedBy &&
    !file.eligible &&
    file.lines != null &&
    file.lines.covered < file.lines.total
  );
}

function describeIdleStatus(
  file: FileRow,
  pull: ReturnType<typeof describePull>,
  jobs: Job[],
  request: RowRequest,
  options: { showImprove: boolean; hasProgress: boolean },
) {
  if (
    !options.hasProgress &&
    (options.showImprove || pull.resolveUrl) &&
    request.pausedReason != null
  )
    return request.pausedReason;
  if (pull.mergingUrl) {
    return jobs.find((item) => item.kind === 'scan')?.stage === 'failed'
      ? 'Rescan failed · see activity'
      : 'Awaiting measured coverage';
  }
  if (file.pull?.state === 'closed') return 'PR closed';
  if (coverageTargetMet(file)) return `${request.threshold}% target met`;
}

function describeRowStatus({
  file,
  job,
  pull,
  jobs,
  request,
  showImprove,
}: {
  file: FileRow;
  job: ReturnType<typeof describeJob>;
  pull: ReturnType<typeof describePull>;
  jobs: Job[];
  request: RowRequest;
  showImprove: boolean;
}) {
  const jobFailure = describeFailure(job.failure);
  const failure = request.feedback?.message ?? jobFailure;
  const text =
    failure ??
    (job.active?.cancelRequested ? 'Cancellation requested' : undefined) ??
    describeIdleStatus(file, pull, jobs, request, {
      showImprove,
      hasProgress: Boolean(job.progress),
    });
  return {
    status: text
      ? {
          text,
          tone: failure ? ('danger' as const) : ('muted' as const),
          alert: Boolean(request.feedback),
        }
      : null,
    progressDetail:
      !failure && job.active && !job.active.cancelRequested
        ? progressDetail(job.active, jobs)
        : undefined,
    detailsJobId: jobFailure ? job.failure?.id : undefined,
  };
}

function describeJobControls(job: ReturnType<typeof describeJob>, request: RowRequest) {
  const { progress, active, failure } = job;
  return {
    disabled: Boolean(request.loadingPage || request.pausedReason || progress),
    busy: progress
      ? active?.stage === 'queued'
        ? ('queued' as const)
        : ('working' as const)
      : undefined,
    stageUpdatedAt: active?.updatedAt,
    improveLabel: progress || (failure ? 'Retry' : 'Improve'),
    resolveLabel: progress || (failure?.kind === 'resolution' ? 'Retry' : 'Resolve'),
    cancelJobId: active && active.stage !== 'publishing' && !active.result ? active.id : undefined,
    cancelRequested: active?.cancelRequested,
    focusJobId: job.preview?.id ?? job.latest?.id,
  };
}

function describeImprovement({
  file,
  job,
  pull,
  coverage,
  request,
  jobs,
}: {
  file: FileRow;
  job: ReturnType<typeof describeJob>;
  pull: ReturnType<typeof describePull>;
  coverage: ReturnType<typeof describeCoverage>;
  request: RowRequest;
  jobs: Job[];
}) {
  const { preview } = coverage;
  const { progress } = job;
  const previewComplete = preview && preview.total > 0 && preview.covered === preview.total;
  const canStartImprovement = file.eligible && !previewComplete;
  const showImprove =
    !pull.openUrl && !pull.mergingUrl && (Boolean(progress) || canStartImprovement);
  return {
    ...describeActions(job, pull, showImprove),
    ...describeRowStatus({ file, job, pull, jobs, request, showImprove }),
    announced: announceRow(file, pull, job, request.submitting),
    ...describeJobControls(job, request),
    resolveUrl: pull.resolveUrl,
    showHistory:
      !progress &&
      (file.pull?.state === 'merged' ||
        file.pull?.state === 'closed' ||
        file.pull?.hasPreviousPull),
  };
}

export function describeCoverageRow(file: FileRow, scan: Scan, jobs: Job[], request: RowRequest) {
  const job = describeJob(file, scan, jobs, request);
  const pull = describePull(file, scan, job.active);
  const coverage = describeCoverage(file, scan, job.preview);
  return {
    file,
    coverage: { ...coverage, verification: pull.verification, pendingNotice: pull.pendingNotice },
    improvement: describeImprovement({ file, job, pull, coverage, request, jobs }),
  };
}

export type CoverageRowModel = ReturnType<typeof describeCoverageRow>;
