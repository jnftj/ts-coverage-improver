import type { DashboardStatus, SyncRecord } from '@tscoverage/contract';
import { CircleCheck, CloudOff, RefreshCw } from 'lucide-react';
import { relativeTime, useNow } from '@/lib/time';

function describeCheckTime(value: SyncRecord['checkedAt'], now: number) {
  if (!value) return null;
  const time = relativeTime(value, now);
  return time && { ...time, value };
}

function describeSyncMode(settings: DashboardStatus['syncSettings']) {
  const seconds = settings?.checkIntervalSeconds;
  const frequency = seconds && (seconds % 60 === 0 ? seconds / 60 + ' min' : seconds + ' s');
  return settings?.webhooksConfigured
    ? { kind: 'live' as const }
    : frequency
      ? { kind: 'scheduled' as const, frequency }
      : null;
}

function describeSync(
  sync: SyncRecord | null | undefined,
  settings: DashboardStatus['syncSettings'],
  now: number,
) {
  if (!sync) return null;
  const overdue =
    sync.phase === 'current' && sync.nextCheckAt && now > Date.parse(sync.nextCheckAt) + 15000;
  const labels = {
    checking: 'Checking GitHub',
    current: 'Up to date with GitHub',
    pending: 'Catching up with GitHub',
    retrying: 'GitHub check delayed',
    'scan-failed': 'Coverage scan failed',
  };
  const normal = sync.phase === 'current' && !overdue;
  const active = sync.phase === 'checking' || sync.phase === 'pending';
  const checked = describeCheckTime(sync.checkedAt, now);
  const detail =
    sync.phase === 'pending'
      ? 'Waiting for coverage' + (sync.headSha ? ' at ' + sync.headSha.slice(0, 9) : '')
      : (sync.phase === 'retrying' || sync.phase === 'scan-failed') && sync.reason;
  return {
    label: overdue ? 'GitHub check overdue' : labels[sync.phase],
    tone: normal ? 'normal' : active ? 'active' : 'warning',
    icon: normal ? CircleCheck : active ? RefreshCw : CloudOff,
    detail,
    checked,
    mode: describeSyncMode(settings),
  };
}

export function SyncStatus({
  sync,
  settings,
  hideCurrent,
}: {
  sync?: SyncRecord | null;
  settings?: DashboardStatus['syncSettings'];
  hideCurrent?: boolean;
}) {
  const now = useNow();
  const model = describeSync(sync, settings, now);
  if (!model || (model.tone === 'normal' && hideCurrent)) return null;
  const { label, tone, icon: Icon, detail, checked, mode } = model;
  const normal = tone === 'normal';
  const active = tone === 'active';
  return (
    <div
      className={
        'flex min-w-0 items-start gap-1.5 text-xs ' +
        (normal ? 'text-muted' : active ? 'text-brand' : 'text-amber-800')
      }
    >
      <Icon
        aria-hidden="true"
        size={14}
        className={'mt-px shrink-0 ' + (active ? 'motion-safe:animate-spin' : '')}
      />
      <span>
        <span role="status">
          <strong className={normal ? 'font-medium' : 'font-semibold'}>{label}</strong>
        </span>
        {detail && ' · ' + detail}
        {checked && (
          <>
            {' '}
            · checked{' '}
            <time dateTime={checked.value} title={checked.absolute}>
              {checked.relative}
            </time>
          </>
        )}
        {mode?.kind === 'live' ? (
          <>
            {' '}
            ·{' '}
            <span title="GitHub webhooks can trigger an earlier check. Scheduled checks continue automatically.">
              Live updates configured
            </span>
          </>
        ) : mode ? (
          ' · Checks every ' + mode.frequency
        ) : null}
      </span>
    </div>
  );
}
