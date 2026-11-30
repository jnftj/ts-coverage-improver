import type { progressDetail } from '@/lib/coverage';
import { useNow } from '@/lib/time';

function Elapsed({ updatedAt }: { updatedAt: string }) {
  const now = useNow(1000);
  const seconds = Math.max(0, Math.floor((now - Date.parse(updatedAt)) / 1000));
  if (!Number.isFinite(seconds)) return null;
  return <>{seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`}</>;
}

export function JobProgress({
  detail,
  updatedAt,
  compact = false,
}: {
  detail: NonNullable<ReturnType<typeof progressDetail>>;
  updatedAt?: string | null;
  compact?: boolean;
}) {
  const status = detail.step
    ? `Step ${detail.step} of ${detail.total}`
    : detail.position !== undefined
      ? `Queue position ${detail.position}`
      : detail.description;
  return (
    <small
      className="block truncate text-xs leading-tight text-muted tabular-nums"
      title={detail.description}
    >
      {status}
      {detail.step && updatedAt && (
        <>
          {' '}
          · <Elapsed updatedAt={updatedAt} />
        </>
      )}
      {!compact && status !== detail.description && <> · {detail.description}</>}
    </small>
  );
}
