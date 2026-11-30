import type { ComponentProps } from 'react';
import { useDebouncedInput } from '@/lib/use-debounced-input';
import { Alert } from '@/components/feedback';
import { unavailable } from '@/lib/api';
import type { CoverageCutoff } from '@/lib/query-keys';
import { CoverageFilter } from './coverage-filter';
import { CoverageTarget } from './coverage-target';

export function CoverageToolbar({
  cutoff,
  cutoffRevision,
  threshold,
  disabled,
  target,
  search,
  applyCutoff,
  applySearch,
}: {
  cutoff: CoverageCutoff;
  cutoffRevision: number;
  threshold?: number;
  disabled: boolean;
  target?: ComponentProps<typeof CoverageTarget>;
  search: string;
  applyCutoff: (next: CoverageCutoff, replace?: boolean) => void;
  applySearch: (next: string) => void;
}) {
  const searchInput = useDebouncedInput(search);
  return (
    <>
      <div className="mb-2 flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-2">
        <h2 className="text-lg whitespace-nowrap">File coverage</h2>
        {target && <CoverageTarget {...target} />}
        <CoverageFilter
          cutoff={cutoff}
          revision={cutoffRevision}
          threshold={threshold}
          disabled={disabled}
          onApply={applyCutoff}
        />
        <label className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-muted">
          Search paths
          <input
            type="search"
            className="min-h-8 w-24 min-w-0 rounded-lg border border-rule bg-white px-2 text-sm"
            value={searchInput.value}
            maxLength={200}
            disabled={disabled}
            onChange={(event) => searchInput.set(event.target.value, applySearch)}
          />
        </label>
      </div>
      {target?.error && (
        <Alert>
          {unavailable(target.error)
            ? 'Could not confirm the new target. Check the current target before retrying.'
            : target.error.message}
        </Alert>
      )}
    </>
  );
}
