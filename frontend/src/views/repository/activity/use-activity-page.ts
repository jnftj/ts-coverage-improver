import { isActivityPage } from '@/lib/dashboard-responses';
import { useQuery } from '@tanstack/react-query';
import { useDashboardPollInterval } from '@/features/dashboard-sync/dashboard-events';
import { requestJson, unavailable } from '@/lib/api';
import type { ActivityFilter } from '@/lib/coverage';
import {
  cursorPollInterval,
  cursorQueryOptions,
  useCursorPages,
  useDisplayedPage,
} from '@/lib/pagination';
import { queryKeys } from '@/lib/query-keys';

export function useActivityPage(repository: string, filter: ActivityFilter, busy: boolean) {
  const pages = useCursorPages();
  const interval = useDashboardPollInterval();
  const activity = useQuery({
    queryKey: queryKeys.activityPage(repository, filter, pages.cursor),
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({ scope: filter.scope });
      if (filter.file) query.set('file', filter.file);
      if (pages.cursor) query.set('before', pages.cursor);
      return requestJson(
        '/api/repositories/' + encodeURIComponent(repository) + '/activity?' + query,
        isActivityPage,
        undefined,
        signal,
      );
    },
    ...cursorQueryOptions,
    refetchInterval: interval ?? cursorPollInterval(busy),
  });
  const page = useDisplayedPage(activity, pages.page);
  const activityError = activity.error && !unavailable(activity.error) ? activity.error : null;
  return { pages, page, error: activity.error, activityError };
}
