import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { unavailable } from '@/lib/api';
import type { ActivityFilter, Job } from '@/lib/coverage';
import { useNow } from '@/lib/time';
import { CursorPagination } from '@/components/cursor-pagination';
import { Button } from '@/components/button';
import { Alert } from '@/components/feedback';
import { useActivityPage } from './use-activity-page';
import { ActivityEntry } from './activity-entry';
import type { ActivityActions } from './activity-entry-model';
import { ScanGroup } from './scan-group';
import { useActivityFocus, type ActivityFocus } from './use-activity-focus';

function groupScans(jobs: Job[]) {
  const groups: [Job, ...Job[]][] = [];
  for (const job of jobs) {
    const previous = groups.at(-1);
    if (job.scanUnchanged === true && previous?.[0].scanUnchanged === true) previous.push(job);
    else groups.push([job]);
  }
  return groups;
}

export function ActivityFeed({
  repository,
  filter,
  busy,
  activeJobs,
  heading,
  focusJob,
  ...actions
}: ActivityActions & {
  repository: string;
  filter: ActivityFilter;
  busy: boolean;
  activeJobs: Job[];
  heading: RefObject<HTMLHeadingElement | null>;
  focusJob?: ActivityFocus;
}) {
  const {
    pages,
    page,
    error: requestError,
    activityError,
  } = useActivityPage(repository, filter, busy);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [page.page]);
  const jobs = page.data?.entries;
  useActivityFocus({ panel, heading, focusJob, jobs, resetPage: pages.reset });
  const [animateNewJobs, setAnimateNewJobs] = useState(false);
  useEffect(() => {
    if (jobs) setAnimateNewJobs(true);
  }, [jobs]);
  const now = useNow();
  const groups = groupScans(jobs ?? []);
  return (
    <>
      <div className="shrink-0">
        <CursorPagination
          label="activity"
          page={page.page}
          next={page.data?.next}
          loading={page.loading || page.showingPreviousPage}
          onPrevious={pages.previous}
          onNext={pages.next}
        />
        {activityError && <Alert>{activityError.message}</Alert>}
        {activityError && page.showingPreviousPage && (
          <Button className="mb-2" onClick={pages.reset}>
            Return to first activity page
          </Button>
        )}
        {unavailable(requestError) && page.data && (
          <p role="status" className="mb-2 text-xs text-muted">
            Showing the last activity page while retrying.
          </p>
        )}
      </div>
      <div
        ref={panel}
        role="region"
        aria-label="Activity entries"
        aria-busy={page.loading}
        tabIndex={0}
        className="panel min-h-16 py-1 lg:overflow-y-auto"
      >
        {!activityError && !jobs?.length && (
          <p className="grid min-h-14 content-center px-5 text-sm text-muted">
            {jobs
              ? filter.scope === 'prs'
                ? 'No pull requests recorded.'
                : 'Your scans and improvements will appear here.'
              : requestError
                ? 'Activity is temporarily unavailable.'
                : 'Loading activity…'}
          </p>
        )}
        <ol data-ready={animateNewJobs}>
          {groups.map(([job, ...earlier]) =>
            earlier.length ? (
              <ScanGroup key={earlier.at(-1)?.id} job={job} earlier={earlier} now={now} />
            ) : (
              <ActivityEntry
                key={job.id}
                job={job}
                scope={filter.scope}
                activeJobs={activeJobs}
                now={now}
                {...actions}
              />
            ),
          )}
        </ol>
      </div>
    </>
  );
}
