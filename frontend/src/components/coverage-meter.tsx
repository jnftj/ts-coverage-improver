import type { Lines } from '@/lib/coverage';

export function CoverageMeter({
  scanned,
  proposed,
  threshold,
  className = '',
}: {
  scanned?: Lines | null;
  proposed?: Lines;
  threshold?: number;
  className?: string;
}) {
  const width = (lines?: Lines | null) =>
    lines?.total ? (100 * lines.covered) / lines.total + '%' : '0%';
  return (
    <div aria-hidden="true" className={'coverage-meter ' + className}>
      {/* Keep the combined fill in place as measured coverage grows over the pending segment. */}
      <span
        data-layer="projected"
        className="bg-gain"
        style={{ width: width(proposed ?? scanned) }}
      />
      <span
        data-layer="measured"
        className="bg-[var(--meter-fill,var(--color-brand))]"
        style={{ width: width(scanned) }}
      />
      {threshold !== undefined && threshold < 100 && (
        <i
          className="absolute inset-y-0 z-10 w-px -translate-x-px bg-ink"
          style={{ left: threshold + '%' }}
        />
      )}
    </div>
  );
}
