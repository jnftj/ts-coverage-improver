import { useEffect, useLayoutEffect, useRef, useState, type PropsWithChildren } from 'react';
import type { CoverageRowModel } from './coverage-row';

export function FileResults({ children }: PropsWithChildren) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const outer = viewport.current!;
    const inner = content.current!;
    if (typeof ResizeObserver === 'undefined') return;
    const resize = () => {
      outer.style.height = inner.getBoundingClientRect().height + 'px';
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="panel overflow-hidden">
      <div
        ref={viewport}
        className="overflow-hidden motion-safe:transition-[height] motion-safe:duration-300 motion-safe:ease-out"
      >
        <div ref={content} className="overflow-x-auto">
          {children}
        </div>
      </div>
    </div>
  );
}

export function FileStatus({
  identity,
  rows,
}: {
  identity: string | null;
  rows: CoverageRowModel[];
}) {
  const previous = useRef<{ identity: string; statuses: Map<string, string> }>(undefined);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (!identity) return;
    const baseline = previous.current?.identity === identity ? previous.current.statuses : null;
    const current = new Map<string, string>();
    const changes: string[] = [];
    for (const row of rows) {
      const { announced } = row.improvement;
      const { pendingNotice } = row.coverage;
      const status = [announced, pendingNotice].filter(Boolean).join(' · ');
      const path = row.file.path;
      current.set(path, status);
      if (status && baseline && baseline.get(path) !== status) changes.push(path + ' · ' + status);
    }
    previous.current = { identity, statuses: current };
    if (!baseline) {
      setAnnouncement('');
      return;
    }
    if (changes.length === 0) return;
    const remaining = changes.length - 3;
    setAnnouncement(
      changes.slice(0, 3).join('. ') + (remaining > 0 ? ` and ${remaining} other updates` : ''),
    );
  }, [identity, rows]);
  return (
    <p className="sr-only" role="status" aria-label="File updates">
      {announcement}
    </p>
  );
}
