import { useId, type ComponentProps } from 'react';
import { CircleAlert, Clock3, History, LoaderCircle } from 'lucide-react';
import { Badge } from '@/components/badge';
import { Button } from '@/components/button';
import { PullRequestLink } from '@/components/external-link';
import { JobProgress } from '../activity/job-progress';
import type { RowCommands } from '../use-row-commands';
import type { CoverageRowModel } from './coverage-row';

export type RowProps = {
  row: CoverageRowModel;
  threshold: number;
  scanId: string;
  actions: RowCommands;
};

type ActionProps = Omit<RowProps, 'threshold'> & { statusId?: string };
const actionSize = 'min-h-9 min-w-16 max-w-full justify-center text-center leading-tight';
const improveDescription = 'Generate a test and open a pull request';

function RowAction({
  path,
  label,
  descriptionId,
  disabled,
  onClick,
  ...props
}: Omit<
  ComponentProps<typeof Button>,
  'aria-label' | 'aria-disabled' | 'aria-describedby' | 'density' | 'onClick'
> & {
  path: string;
  label: string;
  descriptionId?: string;
  disabled: boolean;
  onClick?: () => void;
}) {
  return (
    <Button
      {...props}
      density="small"
      aria-disabled={disabled}
      aria-describedby={descriptionId}
      aria-label={label + ' ' + path}
      onClick={disabled ? undefined : onClick}
    />
  );
}

function BusyIcon({ busy }: { busy: CoverageRowModel['improvement']['busy'] }) {
  if (busy === 'queued') return <Clock3 size={14} aria-hidden="true" />;
  if (busy)
    return <LoaderCircle size={14} aria-hidden="true" className="motion-safe:animate-spin" />;
  return null;
}

function ImproveAction({
  row,
  actions,
  scanId,
  statusId,
  secondary,
}: ActionProps & { secondary?: boolean }) {
  const {
    file,
    improvement: { disabled, improveLabel, busy },
  } = row;
  return (
    <RowAction
      variant={secondary ? 'secondary' : 'primary'}
      className={actionSize}
      path={file.path}
      label={improveLabel}
      descriptionId={statusId}
      disabled={disabled}
      title={busy ? undefined : improveDescription}
      onClick={() => actions.improve(scanId, file.path)}
    >
      <BusyIcon busy={busy} />
      {improveLabel}
    </RowAction>
  );
}

function PrimaryAction(props: ActionProps) {
  const { row, actions, statusId } = props;
  const {
    file,
    improvement: { primary, resolveLabel, busy },
  } = row;
  switch (primary.kind) {
    case 'resolving':
      return (
        <RowAction
          className={actionSize}
          path={file.path}
          label={resolveLabel}
          descriptionId={statusId}
          disabled
        >
          <BusyIcon busy={busy} />
          {resolveLabel}
        </RowAction>
      );
    case 'pull':
      return (
        <Badge tone={primary.merging ? 'brand' : 'success'} className={actionSize}>
          <PullRequestLink href={primary.url} className="text-inherit" />
        </Badge>
      );
    case 'preview':
      return (
        <Button
          variant="primary"
          className={actionSize}
          density="small"
          data-preview-job={primary.id}
          onClick={() => actions.preview(primary.id)}
        >
          View test preview
        </Button>
      );
    case 'improve':
      return <ImproveAction {...props} />;
    case 'none':
      return null;
  }
}

function SecondaryAction(props: ActionProps) {
  const { row, actions, scanId, statusId } = props;
  const {
    file: { path },
    improvement: { secondary, disabled, resolveUrl, resolveLabel },
  } = row;
  if (secondary === 'improve') return <ImproveAction {...props} secondary />;
  if (secondary === 'resolve' && resolveUrl) {
    return (
      <RowAction
        variant="link"
        path={path}
        label={resolveLabel}
        descriptionId={statusId}
        disabled={disabled}
        onClick={() => actions.resolve(scanId, path, resolveUrl)}
      >
        {resolveLabel}
      </RowAction>
    );
  }
  if (secondary === 'dry-run') {
    return (
      <RowAction
        variant="secondary"
        className={actionSize}
        path={path}
        label="Preview for"
        descriptionId={statusId}
        disabled={disabled}
        title="Generate and verify a test for review"
        onClick={() => actions.improve(scanId, path, true)}
      >
        Preview
      </RowAction>
    );
  }
  return null;
}

function SecondaryActions(props: ActionProps) {
  const { row, actions } = props;
  const {
    file: { path },
    improvement: { cancelJobId, cancelRequested, showHistory },
  } = row;
  return (
    <>
      <SecondaryAction {...props} />
      {cancelJobId && (
        <Button
          variant="link"
          density="small"
          aria-label={'Cancel job for ' + path}
          disabled={cancelRequested}
          onClick={() => actions.cancel(cancelJobId)}
        >
          Cancel
        </Button>
      )}
      {showHistory && (
        <Button
          type="button"
          variant="link"
          density="compact"
          emphasis="medium"
          aria-label={'History for ' + path}
          onClick={() => actions.history(path)}
        >
          <History size={13} aria-hidden="true" />
          History
        </Button>
      )}
    </>
  );
}

function RowStatusLine({ row, statusId, actions }: ActionProps) {
  const {
    file,
    improvement: { progressDetail, stageUpdatedAt, status, detailsJobId },
  } = row;
  if (!statusId) return null;
  if (status?.alert) {
    return (
      <div
        id={statusId}
        role="alert"
        className="flex min-w-0 items-start gap-1.5 rounded-md border border-danger/25 bg-red-50 px-2 py-1.5 text-left text-xs leading-snug font-medium text-danger"
      >
        <CircleAlert size={14} aria-hidden="true" className="mt-px shrink-0" />
        <span className="wrap-anywhere">{status.text}</span>
      </div>
    );
  }
  return (
    <div
      id={statusId}
      className="flex h-4 min-w-0 items-center gap-2 text-xs text-muted sm:justify-end"
    >
      {progressDetail ? (
        <JobProgress detail={progressDetail} updatedAt={stageUpdatedAt} compact />
      ) : (
        <span
          className={'truncate ' + (status?.tone === 'danger' ? 'text-danger' : '')}
          title={status?.text}
        >
          {status?.text}
        </span>
      )}
      {detailsJobId && (
        <Button
          variant="link"
          density="compact"
          className="shrink-0"
          aria-label={'Failure details for ' + file.path}
          onClick={() => actions.details(detailsJobId)}
        >
          Details
        </Button>
      )}
    </div>
  );
}

export function FileImprovement(props: RowProps) {
  const id = useId();
  const { status, progressDetail } = props.row.improvement;
  const statusId = status || progressDetail ? id : undefined;
  return (
    <div className="grid min-h-14 min-w-0 content-center gap-1 sm:text-right">
      <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:justify-end">
        <PrimaryAction {...props} statusId={statusId} />
        <SecondaryActions {...props} statusId={statusId} />
      </div>
      <RowStatusLine {...props} statusId={statusId} />
    </div>
  );
}
