import { liveQueryRoots } from '@/lib/query-keys';
import { createContext, ReactNode, useContext, useEffect, useState } from 'react';
import { type QueryFilters, useQueryClient } from '@tanstack/react-query';

const Connected = createContext(false);
const activeDashboardQueries: QueryFilters = {
  type: 'active',
  predicate: (query) => liveQueryRoots.some(([root]) => query.queryKey[0] === root),
};

export function DashboardEventsProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const stream = new EventSource('/api/dashboard/events');
    let disposed = false;
    let pending = false;
    let refreshing = false;

    // If a commit arrives during a read, fetch once more after that read finishes.
    async function refresh() {
      pending = true;
      if (refreshing) return;
      refreshing = true;
      try {
        while (pending && !disposed) {
          pending = false;
          // A request already in flight may have read a snapshot from before this commit.
          await client.cancelQueries(activeDashboardQueries);
          if (!disposed) await client.invalidateQueries(activeDashboardQueries);
        }
      } finally {
        refreshing = false;
      }
    }

    stream.onopen = () => setConnected(true);
    stream.onmessage = () => {
      setConnected(true);
      void refresh();
    };
    stream.onerror = () => setConnected(false);
    return () => {
      disposed = true;
      stream.close();
    };
  }, [client]);
  return <Connected.Provider value={connected}>{children}</Connected.Provider>;
}

/** Keep a slow catch-up poll while server-sent events are available. */
export function useDashboardPollInterval() {
  return useContext(Connected) ? 15000 : undefined;
}
