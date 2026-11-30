import type { RefObject } from 'react';
import { X } from 'lucide-react';
import { type ActivityFilter, type Job, stageLabel } from '@/lib/coverage';
import { Badge } from '@/components/badge';
import { Button } from '@/components/button';
import { ActivityFeed } from './activity-feed';
import type { ActivityActions } from './activity-entry-model';
import type { ActivityFocus } from './use-activity-focus';

export function JobActivity({
  repository,
  filter,
  heading,
  scanStage,
  activeJobs,
  busy,
  focusJob,
  onFilter,
  ...actions
}: ActivityActions & {
  repository: string;
  filter: ActivityFilter;
  heading: RefObject<HTMLHeadingElement | null>;
  scanStage?: Job['stage'];
  activeJobs: Job[];
  busy: boolean;
  focusJob?: ActivityFocus;
  onFilter: (filter: ActivityFilter) => void;
}) {
  return (
    <section
      id="activity"
      className="flex min-w-0 scroll-mt-4 flex-col lg:sticky lg:top-4 lg:max-h-[max(16rem,calc(100dvh-17rem))] lg:self-start"
      aria-labelledby="activity-title"
    >
      <p className="sr-only" role="status" aria-atomic="true">
        {scanStage && 'Repository scan · ' + stageLabel(scanStage)}
      </p>
      <div className="mb-2 flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-2">
        <h2 id="activity-title" tabIndex={-1} ref={heading} className="scroll-mt-4">
          Job activity
        </h2>
        <div
          aria-label="Activity type"
          role="group"
          className="inline-flex items-center gap-0.5 rounded-md bg-tint p-0.5 text-brand"
        >
          {(['jobs', 'prs'] as const).map((scope) => (
            <button
              key={scope}
              type="button"
              aria-pressed={filter.scope === scope}
              onClick={() => {
                if (filter.scope !== scope) onFilter({ scope });
              }}
              className="min-h-7 cursor-pointer rounded px-2 text-xs font-medium hover:bg-white/65 aria-pressed:bg-white aria-pressed:shadow-sm [@media(pointer:coarse)]:min-h-8"
            >
              {scope === 'jobs' ? 'All jobs' : 'Pull requests'}
            </button>
          ))}
        </div>
      </div>
      {filter.file && (
        <div className="mb-2 flex min-w-0 shrink-0">
          <Badge tone="brand" className="max-w-full gap-2">
            <code className="truncate" title={filter.file}>
              {filter.file}
            </code>
            <Button
              type="button"
              variant="link"
              aria-label="Clear file filter"
              density="compact"
              className="shrink-0"
              onClick={() => {
                heading.current?.focus({ preventScroll: true });
                onFilter({ scope: filter.scope });
              }}
            >
              <X size={13} aria-hidden="true" />
            </Button>
          </Badge>
        </div>
      )}
      <ActivityFeed
        key={JSON.stringify([filter.scope, filter.file])}
        repository={repository}
        filter={filter}
        busy={busy}
        activeJobs={activeJobs}
        heading={heading}
        focusJob={focusJob}
        {...actions}
      />
    </section>
  );
}
