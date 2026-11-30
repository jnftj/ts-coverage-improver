import { useId } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Button } from './button';

const minimum = 5;
const maximum = 100;
const step = 5;

export function PercentStepper({
  label,
  value,
  valueText = value + '%',
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  valueText?: string;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const labelId = useId();
  const next = Math.min(maximum, Math.floor(value / step) * step + step);
  const previous = Math.max(minimum, Math.ceil(value / step) * step - step);
  const buttonClass =
    'h-8 w-6.5 rounded-none border-0 bg-transparent p-0 hover:bg-tint [@media(pointer:coarse)]:w-8';

  return (
    <div className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted">
      <span id={labelId}>{label}</span>
      <div className="inline-flex items-center rounded-md border border-rule bg-white">
        <Button
          type="button"
          density="small"
          tabIndex={-1}
          aria-label={'Decrease ' + label.toLowerCase()}
          className={buttonClass}
          disabled={disabled || value <= minimum}
          onClick={() => onChange(previous)}
        >
          <Minus size={13} aria-hidden="true" />
        </Button>
        <span
          role="spinbutton"
          tabIndex={disabled ? -1 : 0}
          aria-labelledby={labelId}
          aria-disabled={disabled}
          aria-valuemin={Math.min(minimum, value)}
          aria-valuemax={maximum}
          aria-valuenow={value}
          aria-valuetext={valueText}
          className="inline-grid h-8 w-8.5 place-items-center font-semibold tabular-nums text-ink"
          onKeyDown={(event) => {
            if (disabled) return;
            const byKey: Record<string, number> = {
              ArrowUp: next,
              ArrowDown: value <= minimum ? value : previous,
              Home: minimum,
              End: maximum,
            };
            if (!Object.hasOwn(byKey, event.key)) return;
            event.preventDefault();
            const selected = byKey[event.key]!;
            if (selected !== value) onChange(selected);
          }}
        >
          {value}%
        </span>
        <Button
          type="button"
          density="small"
          tabIndex={-1}
          aria-label={'Increase ' + label.toLowerCase()}
          className={buttonClass}
          disabled={disabled || value >= maximum}
          onClick={() => onChange(next)}
        >
          <Plus size={13} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
