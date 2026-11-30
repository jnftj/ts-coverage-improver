import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { Job } from '@/lib/coverage';

export type ActivityFocus = { id: string };

export function useActivityFocus({
  panel,
  heading,
  focusJob,
  jobs,
  resetPage,
}: {
  panel: RefObject<HTMLDivElement | null>;
  heading: RefObject<HTMLHeadingElement | null>;
  focusJob?: ActivityFocus;
  jobs?: Job[];
  resetPage: () => void;
}) {
  const focusedJob = useRef<ActivityFocus>(undefined);
  const waitingForJob = useRef<ActivityFocus>(undefined);
  useLayoutEffect(() => {
    if (!focusJob || focusedJob.current === focusJob) return;
    const entry = Array.from(
      panel.current?.querySelectorAll<HTMLElement>('[data-activity-id]') ?? [],
    ).find((element) => element.dataset.activityId === focusJob.id);
    if (entry) {
      focusedJob.current = focusJob;
      entry.focus();
      entry.scrollIntoView?.({ block: 'nearest' });
    } else if (waitingForJob.current !== focusJob) {
      waitingForJob.current = focusJob;
      heading.current?.focus();
      resetPage();
    }
  }, [panel, focusJob, heading, jobs, resetPage]);
}
