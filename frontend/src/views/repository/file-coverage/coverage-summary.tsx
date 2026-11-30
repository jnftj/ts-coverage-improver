import { coverageMetric, type Lines, type Status } from '@/lib/coverage';
import { CoverageMeter } from '@/components/coverage-meter';

function MetricTile({
  metric,
  counts,
  pending = 0,
}: {
  metric: Parameters<typeof coverageMetric>[0];
  counts?: Lines;
  pending?: number;
}) {
  const { label, value, count } = coverageMetric(metric, counts);
  const primary = metric === 'lines';
  const proposed =
    primary && counts ? { covered: counts.covered + pending, total: counts.total } : undefined;
  return (
    <div
      className={
        'grid min-w-0 content-start gap-0.5 px-3 py-2 sm:px-4 ' +
        (primary
          ? 'relative col-span-2 bg-deep text-white [--meter-fill:#c7b7f4] sm:col-span-1'
          : 'text-ink sm:border-l sm:border-rule')
      }
    >
      <dt
        className={
          primary ? 'max-w-[45%] text-xs text-violet-100 xl:max-w-[35%]' : 'text-xs text-muted'
        }
      >
        {primary ? 'Measured line coverage' : 'Measured branch coverage'}
      </dt>
      <dd className="min-w-0">
        <strong className="font-display text-xl leading-tight font-semibold">{value}</strong>{' '}
        <small
          className={
            'block min-h-4 text-xs ' +
            (primary ? 'max-w-[45%] text-violet-100 xl:max-w-[35%]' : 'text-muted')
          }
        >
          {count && label + ' ' + count}
        </small>
        <CoverageMeter
          scanned={counts}
          proposed={proposed}
          className={'mt-0.5 h-1.5 ' + (primary ? 'bg-white/15' : '')}
        />
        {primary && <CoverageLegend pending={pending} />}
      </dd>
    </div>
  );
}

function CoverageLegend({ pending }: { pending: number }) {
  return (
    <div
      role="group"
      aria-label="Line coverage legend"
      className="absolute top-2 right-3 left-[46%] flex flex-wrap justify-end gap-x-2.5 pl-1 text-xs text-violet-100 sm:right-4 xl:left-[36%]"
    >
      <span className="whitespace-nowrap">
        <i
          aria-hidden="true"
          className="mr-1 inline-block size-2 rounded-full bg-[var(--meter-fill)]"
        />
        Measured
      </span>
      <span className="whitespace-nowrap">
        <i aria-hidden="true" className="mr-1 inline-block size-2 rounded-full bg-gain" />
        {pending
          ? '+' + pending + (pending === 1 ? ' line proposed' : ' lines proposed')
          : 'Proposed'}
      </span>
      <span className="whitespace-nowrap">
        <i
          aria-hidden="true"
          className="mr-1 inline-block size-2 rounded-full bg-white/15 ring-1 ring-white/40"
        />
        Uncovered
      </span>
    </div>
  );
}

export function CoverageSummary({
  summary,
  threshold,
  targetApplied,
  onFilterTarget,
}: {
  summary?: Status['summary'];
  threshold?: number;
  targetApplied: boolean;
  onFilterTarget: () => void;
}) {
  const lines = summary?.lines;
  const pending = summary?.pending ?? 0;
  return (
    <div className="overflow-hidden rounded-xl border border-rule bg-white text-sm tabular-nums">
      <dl className="grid grid-cols-2 sm:grid-cols-[1.5fr_1fr_1fr]">
        <MetricTile metric="lines" counts={lines} pending={pending} />
        <MetricTile metric="branches" counts={summary?.branches} />
        <div className="grid content-center border-l border-rule px-3 py-2 sm:px-4">
          <dt className="text-xs text-muted">
            <button
              type="button"
              disabled={!summary}
              aria-pressed={targetApplied}
              className="text-left enabled:cursor-pointer enabled:text-brand enabled:underline enabled:underline-offset-2"
              onClick={onFilterTarget}
            >
              {threshold ? 'Files below ' + threshold + '% target' : 'Files below target'}
            </button>
          </dt>
          <dd className="font-display text-xl leading-tight font-semibold">
            {summary?.belowTarget ?? '—'}{' '}
            {summary && (
              <small className="text-sm font-medium text-muted">of {summary.files} files</small>
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}
