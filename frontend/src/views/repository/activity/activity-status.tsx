import { useId } from 'react';
import {
  Check,
  GitMerge,
  GitPullRequest,
  GitPullRequestArrow,
  GitPullRequestClosed,
  type LucideIcon,
} from 'lucide-react';
import { Badge } from '@/components/badge';
import {
  isActiveStage,
  pullStageLabel,
  stageLabel,
  type ActivityFilter,
  type Job,
} from '@/lib/coverage';

const jobIcons: Partial<Record<Job['stage'], LucideIcon>> = {
  scanned: Check,
  'PR already open': GitPullRequest,
  'PR opened': GitPullRequest,
  'PR updated': GitPullRequestArrow,
};

const pullIcons: Partial<Record<NonNullable<Job['pullState']>, LucideIcon>> = {
  open: GitPullRequest,
  merged: GitMerge,
  closed: GitPullRequestClosed,
};

export function ActivityStatus({ job, scope }: { job: Job; scope: ActivityFilter['scope'] }) {
  const labelId = useId();
  const pullState = job.pullState !== 'open' || scope === 'prs' ? job.pullState : undefined;
  const label = pullStageLabel(pullState) ?? stageLabel(job.stage);
  const tone =
    job.stage === 'failed'
      ? 'danger'
      : job.pullState === 'closed' || job.stage === 'cancelled'
        ? 'neutral'
        : pullState || isActiveStage(job.stage)
          ? 'brand'
          : 'success';
  const Icon = pullState ? pullIcons[pullState] : jobIcons[job.stage];

  return Icon ? (
    <Badge
      tone={pullState === 'merged' ? 'merged' : tone}
      role="img"
      aria-labelledby={labelId}
      title={label}
      className="h-5 justify-center"
    >
      <Icon aria-hidden="true" size={14} strokeWidth={2.25} />
      <span id={labelId} className="sr-only">
        {label}
      </span>
    </Badge>
  ) : (
    <Badge tone={tone}>{label}</Badge>
  );
}
