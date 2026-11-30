import { PercentStepper } from '@/components/percent-stepper';
import { useDebouncedInput } from '@/lib/use-debounced-input';
import type { CoverageCutoff } from '@/lib/query-keys';

export function CoverageFilter({
  cutoff,
  revision,
  threshold,
  disabled,
  onApply,
}: {
  cutoff: CoverageCutoff;
  revision: number;
  threshold?: number;
  disabled: boolean;
  onApply: (cutoff: CoverageCutoff, replace?: boolean) => void;
}) {
  const input = useDebouncedInput(cutoff, revision);
  const followsTarget = input.value === 'target';
  const value = input.value === 'target' ? (threshold ?? 5) : input.value;
  const all = value === 100;

  return (
    <div
      className="flex items-center gap-1.5"
      title="Show files below this percentage. At 100%, show every file."
    >
      <PercentStepper
        label="Coverage filter"
        value={value}
        valueText={all ? '100%, all files' : `Below ${value}%`}
        disabled={disabled}
        onChange={(next) => input.set(next, (value) => onApply(value, true))}
      />
      <span
        className="min-w-11 whitespace-nowrap text-xs text-muted"
        title={followsTarget ? 'Follows the target' : 'Independent filter'}
      >
        {all ? 'All files' : value === threshold && '= target'}
      </span>
    </div>
  );
}
