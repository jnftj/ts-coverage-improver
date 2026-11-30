import { useEffect, useState, useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { unavailable } from '@/lib/api';

const subscribe = (notify: () => void) => onlineManager.subscribe(notify);
const isOnline = () => onlineManager.isOnline() && navigator.onLine !== false;
type Cause = 'offline' | 'storage' | 'service';
type ReadState = {
  error: Error | null;
  failureReason: Error | null;
  dataUpdatedAt: number;
};

export function useConnection(
  read: ReadState,
  write?: { error: Error | null; submittedAt: number },
) {
  const online = useSyncExternalStore(subscribe, isOnline);
  const latestError =
    read.failureReason ??
    read.error ??
    (write && write.submittedAt >= read.dataUpdatedAt ? write.error : null);
  const problem: Cause | null = !online
    ? 'offline'
    : unavailable(latestError)
      ? latestError.code === 'storage_unavailable'
        ? 'storage'
        : 'service'
      : null;
  const [lastFailure, setLastFailure] = useState<{ cause: Cause; lastRead: number } | null>(null);
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    if (problem) {
      setLastFailure({ cause: problem, lastRead: read.dataUpdatedAt });
      setRestored(false);
    }
  }, [problem, read.dataUpdatedAt]);
  useEffect(() => {
    if (!problem && lastFailure && read.dataUpdatedAt > lastFailure.lastRead) {
      setLastFailure(null);
      setRestored(true);
    }
  }, [problem, read.dataUpdatedAt, lastFailure]);
  useEffect(() => {
    if (!restored) return;
    const timer = window.setTimeout(() => setRestored(false), 6000);
    return () => window.clearTimeout(timer);
  }, [restored]);
  // The browser can reconnect before the first successful response arrives.
  const cause =
    problem ??
    (lastFailure && read.dataUpdatedAt <= lastFailure.lastRead
      ? online && lastFailure.cause === 'offline'
        ? 'service'
        : lastFailure.cause
      : null);
  return { cause, restored, lastRead: read.dataUpdatedAt };
}
