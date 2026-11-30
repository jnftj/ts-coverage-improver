import { initialScanStatus, isActiveStage, type Status } from '@/lib/coverage';

const syncPause = {
  pending: 'Waiting for updated coverage.',
  retrying: 'Waiting for the next GitHub check.',
  'scan-failed': 'Retry the scan to update coverage before improving this file.',
  current: undefined,
  checking: undefined,
};

type PauseOptions = {
  reconnecting: boolean;
  signInRequired: boolean;
  rejectedPreviousPage: boolean;
};

function describePauses(
  phase: NonNullable<Status['sync']>['phase'] | undefined,
  options: PauseOptions,
) {
  const connectionPause = options.reconnecting
    ? 'Waiting for the dashboard to reconnect.'
    : undefined;
  const gitHubPause = options.signInRequired ? 'Sign in to GitHub to resume.' : undefined;
  const rejectedPagePause = options.rejectedPreviousPage
    ? 'Return to the first file page before improving this file.'
    : undefined;
  const scanPaused = connectionPause ?? gitHubPause;
  const improvePaused = scanPaused ?? rejectedPagePause ?? (phase && syncPause[phase]);
  return { scanPaused, improvePaused };
}

function describeScanControl(status: Status | undefined, jobs: Status['jobs']) {
  const latestScan = jobs.find((job) => job.kind === 'scan');
  const activeScan = jobs.find((job) => job.kind === 'scan' && isActiveStage(job.stage));
  const phase = status?.sync?.phase;
  const missingBranches = status?.scan && !status.scan.hasBranchCoverage;
  const failedScan =
    !activeScan &&
    latestScan?.stage === 'failed' &&
    (!status?.scan || phase !== 'current' || missingBranches || latestScan.reason);
  const retryReason = failedScan && phase !== 'scan-failed' ? latestScan?.reason : undefined;
  let scanLabel: string | undefined;
  if (status?.scan) {
    if (activeScan && phase !== 'pending') {
      scanLabel =
        activeScan.stage === 'queued' ? 'Coverage scan queued' : 'Measuring updated coverage…';
    }
  } else if (status) {
    scanLabel = initialScanStatus((activeScan ?? latestScan)?.stage);
  }
  let scanAction: string | undefined;
  if (status && !activeScan) {
    if (failedScan) scanAction = 'Retry scan';
    else if (missingBranches) scanAction = 'Measure branches';
    else scanAction = status.scan ? 'Rescan coverage' : 'Scan repository';
  }
  return { latestScan, activeScan, scanLabel, scanAction, retryReason };
}

export function describeRepositoryState(status: Status | undefined, options: PauseOptions) {
  const jobs = status?.jobs ?? [];
  return {
    jobs,
    ...describeScanControl(status, jobs),
    ...describePauses(status?.sync?.phase, options),
  };
}
