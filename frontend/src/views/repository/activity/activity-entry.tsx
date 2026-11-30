import type { ActivityFilter, Job } from '@/lib/coverage';
import { Button } from '@/components/button';
import { PullRequestLink } from '@/components/external-link';
import { Alert } from '@/components/feedback';
import { JobProgress } from './job-progress';
import { JobOutput } from './job-output';
import { ActivityStatus } from './activity-status';
import { ActivityTime } from './activity-time';
import {
  describeActivity,
  type ActivityActions,
  type ActivityEntryModel,
} from './activity-entry-model';

export function ActivityEntry({
  job,
  scope,
  activeJobs,
  now,
  onPreview,
  onCancel,
  ...cancellation
}: ActivityActions & {
  job: Job;
  scope: ActivityFilter['scope'];
  activeJobs: Job[];
  now: number;
}) {
  const model = describeActivity(job, activeJobs, cancellation);
  const { name, progress, detail, branches, cancel } = model;
  return (
    <li tabIndex={-1} data-preview-focus data-activity-id={job.id} className="activity-entry grid">
      <div className="min-h-0 overflow-hidden">
        <div className="relative ml-4 border-l border-rule py-2 pr-3 pl-3.5">
          <i
            aria-hidden="true"
            className="absolute top-3.5 -left-[4.5px] size-2 rounded-full bg-brand ring-4 ring-white"
          />
          <div className="flex min-h-6 items-center gap-1.5">
            <strong className="min-w-0 grow truncate font-mono text-xs" title={name}>
              {name}
            </strong>
            <ActivityStatus job={job} scope={scope} />
            {job.updatedAt && <ActivityTime value={job.updatedAt} now={now} />}
          </div>
          {(progress || detail) && (
            <div className="h-4 text-xs leading-4 text-muted">
              {progress ? (
                <JobProgress detail={progress} updatedAt={job.updatedAt} />
              ) : (
                <p className="truncate" title={detail ?? undefined}>
                  {detail}
                </p>
              )}
            </div>
          )}
          {branches && (
            <p className="truncate text-xs leading-4 text-muted" title={branches}>
              {branches}
            </p>
          )}
          <ActivityEntryActions job={job} model={model} onPreview={onPreview} onCancel={onCancel} />
          {cancel.error && <Alert>{cancel.error.message}</Alert>}
        </div>
      </div>
    </li>
  );
}

function ActivityEntryActions({
  job,
  model,
  onPreview,
  onCancel,
}: Pick<ActivityActions, 'onPreview' | 'onCancel'> & { job: Job; model: ActivityEntryModel }) {
  const { evidence, pullUrl, showPreview, cancel, failure } = model;
  if (!evidence && !pullUrl && !showPreview && !cancel.button && !failure && !job.hasDetail)
    return null;
  return (
    <div className="flex min-h-6 flex-wrap items-start gap-x-2 text-xs leading-6">
      {evidence && (
        <span className="min-w-0 flex-1 truncate text-muted" title={evidence}>
          {evidence}
        </span>
      )}
      {pullUrl && <PullRequestLink href={pullUrl} className="shrink-0" />}
      {showPreview && (
        <Button variant="link" density="compact" onClick={() => onPreview(job.id)}>
          View test preview
        </Button>
      )}
      {cancel.button && <CancelJobButton job={job} button={cancel.button} onCancel={onCancel} />}
      {failure && (
        <details className="min-w-0 open:basis-full">
          <summary className="cursor-pointer whitespace-nowrap text-brand">Failure details</summary>
          <p className="wrap-anywhere leading-4 text-muted">{failure}</p>
        </details>
      )}
      {job.hasDetail && <JobOutput id={job.id} updatedAt={job.updatedAt} />}
    </div>
  );
}

function CancelJobButton({
  job,
  button,
  onCancel,
}: {
  job: Job;
  button: NonNullable<ActivityEntryModel['cancel']['button']>;
  onCancel: ActivityActions['onCancel'];
}) {
  return (
    <Button
      variant="link"
      density="compact"
      disabled={button.disabled}
      aria-label={'Cancel job for ' + (job.target ?? 'repository scan')}
      onClick={() => onCancel(job.id)}
    >
      {button.label}
    </Button>
  );
}
