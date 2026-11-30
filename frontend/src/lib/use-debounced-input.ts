import { useEffect, useRef, useState } from 'react';

export function useDebouncedInput<T>(applied: T, resetKey?: string | number | null, delay = 220) {
  const [value, setValue] = useState(applied);
  const timer = useRef<number>(undefined);
  const cancel = () => window.clearTimeout(timer.current);

  useEffect(() => {
    setValue(applied);
    const restore = () => {
      window.clearTimeout(timer.current);
      setValue(applied);
    };
    window.addEventListener('popstate', restore);
    return () => {
      window.removeEventListener('popstate', restore);
      window.clearTimeout(timer.current);
    };
  }, [applied, resetKey]);

  return {
    value,
    set(value: T, apply: (next: T) => void) {
      cancel();
      setValue(value);
      timer.current = window.setTimeout(() => apply(value), delay);
    },
  };
}
