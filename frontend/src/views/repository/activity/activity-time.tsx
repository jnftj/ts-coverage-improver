import { relativeTime } from '@/lib/time';

export function ActivityTime({
  value,
  now,
  local = false,
}: {
  value: string;
  now: number;
  local?: boolean;
}) {
  const time = relativeTime(value, now);
  if (!time) return null;
  return (
    <time
      className="shrink-0 text-xs tabular-nums text-muted"
      dateTime={value}
      title={time.absolute}
    >
      {local ? time.local : time.relative}
    </time>
  );
}
