import { useCallback, useRef, useState } from 'react';
import type { ActivityFilter, Job } from '@/lib/coverage';
import { allowsMotion } from '@/lib/motion';

export function useActivityPanel(jobs: Job[] | undefined) {
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>({ scope: 'jobs' });
  const [focusedJob, setFocusedJob] = useState<{ id: string }>();
  const activityHeading = useRef<HTMLHeadingElement>(null);
  const showPullHistory = useCallback((path: string) => {
    setFocusedJob(undefined);
    setActivityFilter({ scope: 'prs', file: path });
    activityHeading.current?.focus({ preventScroll: true });
    activityHeading.current?.scrollIntoView?.({
      behavior: allowsMotion() ? 'smooth' : 'auto',
      block: 'start',
    });
  }, []);
  const showJobDetails = useCallback(
    (id: string) => {
      const file = jobs?.find((job) => job.id === id)?.target ?? undefined;
      setActivityFilter({ scope: 'jobs', file });
      setFocusedJob({ id });
    },
    [jobs],
  );
  const changeFilter = useCallback((filter: ActivityFilter) => {
    setFocusedJob(undefined);
    setActivityFilter(filter);
  }, []);
  return {
    activityFilter,
    focusedJob,
    activityHeading,
    showPullHistory,
    showJobDetails,
    changeFilter,
  };
}
