import { useEffect, useState } from 'react';

const absoluteTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});
const localTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export function relativeTime(value: string, now = Date.now()) {
  const date = new Date(value);
  const elapsed = Math.max(0, Math.floor((now - date.getTime()) / 1000));
  if (!Number.isFinite(elapsed)) return;
  let relative;
  if (elapsed < 10) relative = 'just now';
  else if (elapsed < 60) relative = Math.floor(elapsed / 10) * 10 + ' s ago';
  else if (elapsed < 3600) relative = Math.floor(elapsed / 60) + ' min ago';
  else if (elapsed < 86400) relative = Math.floor(elapsed / 3600) + ' h ago';
  else relative = Math.floor(elapsed / 86400) + ' d ago';
  return { relative, absolute: absoluteTime.format(date), local: localTime.format(date) };
}

export function useNow(intervalMs = 10_000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setNow(Date.now());
    };
    const timer = window.setInterval(tick, intervalMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [intervalMs]);
  return now;
}
