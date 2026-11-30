import {
  isActiveStage,
  runningStages,
  verifiedPending,
  type Stage,
  type RunningStage,
  type CoverageCounts,
  type DashboardStatus,
  type CoverageFile,
  type PullState,
  type TrackedPull,
  type JobSummary,
} from '@tscoverage/contract';

export { isActiveStage };
export type { ActivityFilter, ActivityPage } from '@tscoverage/contract';
export type Lines = CoverageCounts;
export type Status = DashboardStatus;
export type FileRow = CoverageFile;
export type FilePull = TrackedPull;
type PullRevision = Pick<
  FilePull,
  'headSha' | 'verifiedHeadSha' | 'baseBranch' | 'verifiedBaseBranch'
>;
export type Job = JobSummary;

export function initialScanStatus(stage?: Stage | null) {
  if (stage === 'failed') return 'Initial scan failed';
  if (stage === 'cancelled') return 'Initial scan cancelled';
  if (stage === 'queued') return 'Initial scan queued';
  if (stage && isActiveStage(stage)) return 'Measuring initial coverage…';
  return 'Waiting for initial coverage';
}
export function percent(lines: Lines | null) {
  if (!lines) return 'Unmeasured';
  if (!lines.total) return 'N/A';
  const numerator = 100 * lines.covered;
  const measured = numerator / lines.total;
  const rounded = Number(measured.toFixed(1));
  const difference = numerator - rounded * lines.total;
  if (Number.isInteger(rounded) && difference !== 0) {
    // Integral percentages can be eligibility targets or filter cutoffs.
    if (rounded !== 100) {
      const precise = Number(measured.toFixed(2));
      if (precise !== rounded) return precise + '%';
    }
    return (difference < 0 ? '<' : '>') + rounded + '%';
  }
  return rounded + '%';
}

type CoverageMetric = 'lines' | 'branches';

export function coverageMetric(metric: CoverageMetric, counts?: Lines | null) {
  const label = metric === 'lines' ? 'Lines' : 'Branches';
  const value =
    metric === 'branches' && counts?.total === 0 ? 'No branches' : percent(counts ?? null);
  const count = counts?.total ? `(${counts.covered}/${counts.total})` : undefined;
  return { label, value, count };
}

export function formatCoverage(
  metric: CoverageMetric,
  result?: Lines | null,
  before?: Lines | null,
) {
  const { label, value, count } = coverageMetric(metric, result);
  if (before === undefined && !count) return value;
  const change =
    before === undefined ? value : coverageMetric(metric, before).value + ' → ' + value;
  return [label, change, count].filter(Boolean).join(' ');
}

const stageLabels: Record<Stage, string> = {
  queued: 'Queued',
  preparing: 'Preparing',
  measuring: 'Measuring',
  generating: 'Generating',
  verifying: 'Verifying',
  publishing: 'Publishing',
  scanned: 'Scanned',
  'preview ready': 'Preview ready',
  'PR already open': 'PR already open',
  'PR opened': 'PR opened',
  'PR updated': 'PR updated',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export function stageLabel(stage: Stage) {
  return stageLabels[stage] ?? stage;
}

export function jobFailureReason(reason: string) {
  if (reason.startsWith('Stale base.'))
    return 'The default branch changed while this ran. Try again after coverage updates.';
  return reason;
}

const pullStages: Record<PullState, string> = {
  open: 'PR open',
  merging: 'PR merged · awaiting scan',
  merged: 'PR merged',
  closed: 'PR closed',
};

export function pullStageLabel(state?: PullState | null) {
  return state ? pullStages[state] : undefined;
}

export function pullVerificationNotice({
  headSha,
  verifiedHeadSha,
  baseBranch,
  verifiedBaseBranch,
}: Partial<PullRevision>) {
  if (baseBranch && verifiedBaseBranch && baseBranch !== verifiedBaseBranch)
    return 'PR retargeted to ' + baseBranch;
  if (headSha && verifiedHeadSha && headSha !== verifiedHeadSha)
    return 'PR head changed since verification';
  if (!baseBranch || !verifiedBaseBranch) return 'PR base could not be verified';
  if (!headSha || !verifiedHeadSha) return 'PR head could not be verified';
}

export function pendingCoverage(file: FileRow, scan: { sha: string; branch: string }) {
  return verifiedPending(file.lines, file.pull, scan);
}

export function progressDetail(job: Job, jobs: Job[]) {
  if (!isActiveStage(job.stage)) return;
  if (job.stage === 'queued') {
    const active = jobs.find((other) => other.stage !== 'queued' && isActiveStage(other.stage));
    const position = jobs.findIndex((other) => other.id === job.id);
    const earlier =
      position < 0 ? [] : jobs.slice(position + 1).filter((other) => other.stage === 'queued');
    const ahead = active ?? earlier.at(-1);
    return {
      description: ahead
        ? 'Waiting for ' + (ahead.target?.split('/').pop() ?? 'repository scan')
        : 'Waiting for worker',
      position: job.queuePosition ?? (position < 0 ? undefined : earlier.length + 1),
    };
  }
  const detail: Record<RunningStage, string> = {
    preparing: 'Fetching the source revision',
    measuring: job.kind === 'scan' ? 'Measuring coverage' : 'Running the baseline suite',
    generating:
      job.kind === 'resolution'
        ? 'Checking and adapting the existing test'
        : 'Writing a test for uncovered lines',
    verifying: 'Running Jest with the new test',
    publishing:
      job.kind === 'resolution'
        ? 'Updating the existing pull request'
        : 'Publishing the verified test',
  };
  const total =
    job.kind === 'scan' ? 2 : job.dryRun && job.stage !== 'publishing' ? 4 : runningStages.length;
  return { description: detail[job.stage], step: runningStages.indexOf(job.stage) + 1, total };
}
