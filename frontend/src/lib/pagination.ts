import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { unavailable } from './api';

export const cursorQueryOptions = {
  refetchIntervalInBackground: false,
};

export function useDisplayedPage<T>(
  {
    data,
    dataUpdatedAt,
    isPending,
    error,
  }: Pick<UseQueryResult<T>, 'data' | 'dataUpdatedAt' | 'isPending' | 'error'>,
  page: number,
) {
  const lastPage = useRef<{ data: T; page: number; readAt: number }>(undefined);
  useLayoutEffect(() => {
    if (data !== undefined) lastPage.current = { data, page, readAt: dataUpdatedAt };
  }, [data, dataUpdatedAt, page]);

  // A failed request for a different cursor still leaves the last page visible.
  const waiting = data === undefined && (isPending || unavailable(error));
  const previousPage = data === undefined ? lastPage.current : undefined;
  return {
    data: data ?? previousPage?.data,
    page: previousPage?.page ?? page,
    readAt: dataUpdatedAt || previousPage?.readAt || 0,
    loading: waiting,
    showingPreviousPage: Boolean(previousPage),
  };
}

export function cursorPollInterval(busy: boolean) {
  return busy ? 800 : 1800;
}

export function useCursorPages() {
  const [cursors, setCursors] = useState<string[]>([]);
  const reset = useCallback(() => setCursors((current) => (current.length ? [] : current)), []);
  return {
    cursor: cursors.at(-1) ?? null,
    page: cursors.length + 1,
    reset,
    previous: () => setCursors((current) => current.slice(0, -1)),
    next: (cursor: string) => setCursors((current) => [...current, cursor]),
  };
}
