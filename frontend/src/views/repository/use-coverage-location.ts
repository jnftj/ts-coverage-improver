import { useCallback } from 'react';
import type { DashboardLocation, NavigationOptions } from '@/lib/navigation';
import type { CoverageCutoff, FileSort } from '@/lib/query-keys';

function readCutoff(value: string | null): CoverageCutoff {
  if (value === 'all') return 100;
  if (value && /^\d{1,3}$/.test(value) && Number(value) <= 100) return Number(value);
  return 'target';
}

function readSort(value: string | null): FileSort {
  if (value === 'coverage-desc' || value === 'path-asc' || value === 'path-desc') return value;
  return 'coverage-asc';
}

export function useCoverageLocation(
  repository: string,
  location: DashboardLocation,
  onLocation: (params: URLSearchParams, options?: NavigationOptions) => void,
) {
  const { search: locationSearch, previousCursors } = location;
  const params = new URLSearchParams(locationSearch);
  const cutoff = readCutoff(params.get('cutoff'));
  const searchInput = (params.get('search') ?? '').slice(0, 200);
  const sort = readSort(params.get('sort'));
  // Old links can contain repeated cursors. The last one is the requested page.
  const urlCursors = params.getAll('after').filter(Boolean);
  const cursor = urlCursors.at(-1) ?? null;
  const earlierCursors = urlCursors.length > 1 ? urlCursors.slice(0, -1) : previousCursors;
  const pageNumber = cursor ? earlierCursors.length + 2 : 1;
  const applyFilters = useCallback(
    (name: string, value: string, replace: boolean) => {
      const next = new URLSearchParams(window.location.search);
      next.delete('after');
      if (value) next.set(name, value);
      else next.delete(name);
      onLocation(next, { replace });
    },
    [onLocation],
  );
  const applyCutoff = useCallback(
    (next: CoverageCutoff, replace = false) =>
      applyFilters('cutoff', next === 'target' ? '' : String(next), replace),
    [applyFilters],
  );
  const applySearch = useCallback(
    (next: string) => applyFilters('search', next, true),
    [applyFilters],
  );
  const applySort = (next: FileSort) =>
    applyFilters('sort', next === 'coverage-asc' ? '' : next, false);
  const changePage = (nextCursor: string | null, previous: readonly string[] = []) => {
    const next = new URLSearchParams(locationSearch);
    next.delete('after');
    if (nextCursor) next.set('after', nextCursor);
    onLocation(next, { previousCursors: previous });
  };
  const resetCursor = useCallback(() => {
    const next = new URLSearchParams(locationSearch);
    next.delete('after');
    onLocation(next, { replace: true });
  }, [locationSearch, onLocation]);
  const recoverFirstPage = () => {
    if (cursor) changePage(null);
    else onLocation(new URLSearchParams({ repo: repository }));
  };
  return {
    cursor,
    pageNumber,
    cutoff,
    searchInput,
    sort,
    resetCursor,
    recoverFirstPage,
    applyCutoff,
    applySearch,
    applySort,
    pages: {
      previous: () => changePage(earlierCursors.at(-1) ?? null, earlierCursors.slice(0, -1)),
      next: (next: string) => changePage(next, cursor ? [...earlierCursors, cursor] : []),
    },
  };
}
