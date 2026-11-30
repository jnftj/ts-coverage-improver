import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { allowsMotion } from '@/lib/motion';
import type { Status } from '@/lib/coverage';

export function useRowFlip(
  body: RefObject<HTMLTableSectionElement | null>,
  files: NonNullable<Status['scan']>['files'] | undefined,
  loadingPage: boolean,
) {
  const previousTops = useRef(new Map<string, number>());
  const capture = useCallback(() => {
    const table = body.current;
    previousTops.current.clear();
    if (table && allowsMotion()) {
      const top = table.getBoundingClientRect().top;
      for (const row of Array.from(table.rows)) {
        previousTops.current.set(row.dataset.path!, row.getBoundingClientRect().top - top);
      }
    }
  }, [body]);
  useLayoutEffect(() => {
    const table = body.current;
    if (loadingPage || !table || !previousTops.current.size) return;
    const top = table.getBoundingClientRect().top;
    for (const row of Array.from(table.rows)) {
      const before = previousTops.current.get(row.dataset.path!);
      if (before === undefined) continue;
      const offset = before - (row.getBoundingClientRect().top - top);
      if (Math.abs(offset) > 1)
        row.animate([{ transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' }], {
          duration: 210,
          easing: 'ease-out',
        });
    }
    previousTops.current.clear();
  }, [body, files, loadingPage]);
  return capture;
}
