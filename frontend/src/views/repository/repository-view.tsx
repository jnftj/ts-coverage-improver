import { useEffect, useState } from 'react';
import { Button } from '@/components/button';
import { Alert } from '@/components/feedback';
import { Page } from '@/components/page';
import { ConnectionNotice } from '@/features/dashboard-sync/connection-notice';
import { useConnection } from '@/features/dashboard-sync/use-connection';
import { HttpError, unavailable } from '@/lib/api';
import { isActiveStage } from '@/lib/coverage';
import type { DashboardLocation, NavigationOptions } from '@/lib/navigation';
import { JobActivity } from './activity/job-activity';
import { CoverageSummary } from './file-coverage/coverage-summary';
import { CoverageTable } from './file-coverage/coverage-table';
import { describeRepositoryState } from './file-coverage/repository-state';
import { RepositoryHeader } from './repository-header';
import { useActivityPanel } from './use-activity-panel';
import { useRowCommands } from './use-row-commands';
import { JobPreview } from './job-preview';
import { useRepositoryCoverage } from './use-repository-coverage';

export function RepositoryView({
  repository,
  signInRequired,
  onRemoved,
  coverageLocation,
  onCoverageLocation,
}: {
  repository: string;
  signInRequired: boolean;
  onRemoved: () => void;
  coverageLocation: DashboardLocation;
  onCoverageLocation: (params: URLSearchParams, options?: NavigationOptions) => void;
}) {
  const {
    coverage,
    status,
    page,
    loadingFiles,
    showingPreviousPage,
    lastReadAt,
    queue,
    cancel,
    pending,
    feedback,
    target,
    browsing,
  } = useRepositoryCoverage(repository, coverageLocation, onCoverageLocation);
  const { cutoff, applyCutoff, recoverFirstPage } = browsing;
  const connection = useConnection(
    { error: coverage.error, failureReason: coverage.failureReason, dataUpdatedAt: lastReadAt },
    target.submittedAt > queue.submittedAt ? target : queue,
  );
  const submittingScan = pending.has('/scans');
  const scanFeedback = feedback.get('/scans');
  const [cutoffRevision, refreshCutoff] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);
  const activity = useActivityPanel(status?.jobs);
  const actions = useRowCommands(queue, cancel, {
    preview: setPreview,
    history: activity.showPullHistory,
    details: activity.showJobDetails,
  });
  const loadError = coverage.error && !unavailable(coverage.error) ? coverage.error : null;
  const missingFromHistory =
    coverageLocation.fromHistory && loadError instanceof HttpError && loadError.status === 404;
  useEffect(() => {
    if (missingFromHistory) onRemoved();
  }, [missingFromHistory, onRemoved]);
  if (missingFromHistory) return null;
  if (!status && loadError) {
    return (
      <Page>
        <h1 className="break-all">{repository}</h1>
        <Alert>{loadError.message}</Alert>
      </Page>
    );
  }

  const state = describeRepositoryState(status, {
    reconnecting: !!connection.cause,
    signInRequired,
    rejectedPreviousPage: !!loadError && showingPreviousPage,
  });
  const { jobs, latestScan, scanPaused, improvePaused, retryReason } = state;
  return (
    <Page>
      <RepositoryHeader
        repository={repository}
        status={status}
        reconnecting={!!connection.cause}
        scanControl={state}
        submittingScan={submittingScan}
        onScan={() => queue.mutate({ path: '/scans', body: { force: Boolean(status?.scan) } })}
        onRemoved={onRemoved}
      />
      <ConnectionNotice connection={connection} />
      {retryReason && <Alert>{retryReason}</Alert>}
      {scanFeedback && <Alert>{scanFeedback.message}</Alert>}
      {loadError && <Alert>{loadError.message}</Alert>}
      {loadError && showingPreviousPage && (
        <Button className="mb-3" onClick={recoverFirstPage}>
          Return to first file page
        </Button>
      )}
      <CoverageSummary
        summary={status?.summary}
        threshold={status?.threshold}
        targetApplied={cutoff === 'target'}
        onFilterTarget={() => {
          refreshCutoff((revision) => revision + 1);
          applyCutoff('target');
        }}
      />
      <div className="mt-3 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,25%)]">
        <CoverageTable
          status={status}
          target={
            status && {
              threshold: status.threshold,
              saving: target.isPending,
              disabled: !!connection.cause,
              saved: target.data?.threshold === status.threshold,
              error: target.error,
              onSave: target.mutate,
              onEdit: target.reset,
            }
          }
          browsing={browsing}
          cutoffRevision={cutoffRevision}
          page={page}
          loadingPage={loadingFiles}
          showingPreviousPage={showingPreviousPage}
          pending={pending}
          feedback={feedback}
          improvePaused={improvePaused}
          actions={actions}
        />
        {status && (
          <JobActivity
            repository={repository}
            filter={activity.activityFilter}
            heading={activity.activityHeading}
            scanStage={latestScan?.stage}
            activeJobs={jobs}
            busy={jobs.some((job) => isActiveStage(job.stage))}
            onFilter={activity.changeFilter}
            onPreview={actions.preview}
            onCancel={actions.cancel}
            cancellingJobId={cancel.variables}
            cancelPending={cancel.isPending}
            cancelError={cancel.error}
            focusJob={activity.focusedJob}
          />
        )}
      </div>
      {preview && (
        <JobPreview
          key={preview}
          id={preview}
          publishRepository={repository}
          publishPaused={scanPaused}
          onClose={() => setPreview(null)}
        />
      )}
    </Page>
  );
}
