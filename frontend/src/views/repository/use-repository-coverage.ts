import { isCoverageStatus, isCoverageTarget } from '@/lib/dashboard-responses';
import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useDashboardPollInterval } from '@/features/dashboard-sync/dashboard-events';
import type { DashboardLocation, NavigationOptions } from '@/lib/navigation';
import { requestJson } from '@/lib/api';
import { isActiveStage } from '@/lib/coverage';
import { cursorPollInterval, cursorQueryOptions, useDisplayedPage } from '@/lib/pagination';
import { queryKeys } from '@/lib/query-keys';
import { useCoverageLocation } from './use-coverage-location';
import { useRepositoryActions } from './repository-actions';

export function useRepositoryCoverage(
  repository: string,
  location: DashboardLocation,
  onLocation: (params: URLSearchParams, options?: NavigationOptions) => void,
) {
  const client = useQueryClient();
  const endpoint = '/api/repositories/' + encodeURIComponent(repository);
  const browsing = useCoverageLocation(repository, location, onLocation);
  const { cursor, pageNumber, cutoff, sort, resetCursor } = browsing;
  const search = browsing.searchInput.trim();
  const repositoryKey = queryKeys.coverage(repository);
  const queryKey = queryKeys.coveragePage(repository, cutoff, search, sort, cursor);
  const interval = useDashboardPollInterval();
  const coverage = useQuery({
    queryKey,
    queryFn: ({ signal }) => {
      const query = new URLSearchParams();
      query.set('cutoff', String(cutoff));
      if (search) query.set('search', search);
      query.set('sort', sort);
      if (cursor) query.set('after', cursor);
      const suffix = query.size ? '?' + query : '';
      return requestJson(endpoint + '/coverage' + suffix, isCoverageStatus, undefined, signal);
    },
    ...cursorQueryOptions,
    refetchInterval: (query) =>
      interval ??
      cursorPollInterval(query.state.data?.jobs.some((job) => isActiveStage(job.stage)) ?? false),
  });
  const firstPage = cursor && coverage.data?.filePage.after === null ? coverage.data : undefined;
  const page = useDisplayedPage(coverage, firstPage ? 1 : pageNumber);

  useEffect(() => {
    if (!firstPage) return;
    client.setQueryData(queryKeys.coveragePage(repository, cutoff, search, sort, null), firstPage);
    resetCursor();
  }, [client, repository, cutoff, search, sort, firstPage, resetCursor]);
  const actions = useRepositoryActions(repository, endpoint, queryKey, {
    data: page.data,
    dataUpdatedAt: page.readAt,
  });
  const target = useMutation({
    mutationFn: (threshold: number) =>
      requestJson(endpoint + '/coverage-target', isCoverageTarget, { threshold }, undefined, 'PUT'),
    onSettled: () => client.invalidateQueries({ queryKey: repositoryKey }),
  });
  return {
    coverage,
    status: page.data,
    page: page.page,
    loadingFiles: page.loading,
    showingPreviousPage: page.showingPreviousPage,
    lastReadAt: page.readAt,
    ...actions,
    target,
    browsing,
  };
}
