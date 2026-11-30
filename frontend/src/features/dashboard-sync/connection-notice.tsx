import { CircleCheck, CloudOff } from 'lucide-react';
import { relativeTime } from '@/lib/time';
import type { useConnection } from './use-connection';

export function ConnectionNotice({ connection }: { connection: ReturnType<typeof useConnection> }) {
  const { cause, restored, lastRead } = connection;
  if (!cause && !restored) return null;
  const label =
    cause === 'offline'
      ? 'Browser offline'
      : cause === 'storage'
        ? 'Database unavailable'
        : cause
          ? 'Reconnecting to dashboard'
          : 'Connection restored';
  const Icon = cause ? CloudOff : CircleCheck;
  return (
    <div
      role="status"
      aria-atomic="true"
      className={
        'mb-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ' +
        (cause
          ? 'border-amber-300 bg-amber-50 text-amber-950'
          : 'border-verified/20 bg-verified-tint text-verified')
      }
    >
      <Icon size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div>
        <strong>{label}</strong>
        {cause && (
          <p className="text-xs">
            {lastRead > 0 &&
              'Showing the last response from ' +
                relativeTime(new Date(lastRead).toISOString())?.local +
                '. '}
            {cause === 'offline' ? 'Updates resume when you reconnect.' : 'Retrying automatically.'}
          </p>
        )}
      </div>
    </div>
  );
}
