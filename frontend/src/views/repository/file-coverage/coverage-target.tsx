import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { PercentStepper } from '@/components/percent-stepper';
import { useDebouncedInput } from '@/lib/use-debounced-input';

export function CoverageTarget({
  threshold,
  saving,
  disabled,
  saved,
  error,
  onSave,
  onEdit,
}: {
  threshold: number;
  saving: boolean;
  disabled: boolean;
  saved: boolean;
  error: Error | null;
  onSave: (value: number) => void;
  onEdit: () => void;
}) {
  const input = useDebouncedInput(threshold, disabled ? 'disabled' : null, 400);
  const [savedExpired, setSavedExpired] = useState(false);
  const showSaved = saved && !savedExpired && input.value === threshold;
  useEffect(() => {
    if (!showSaved) return;
    const timer = window.setTimeout(() => setSavedExpired(true), 3000);
    return () => window.clearTimeout(timer);
  }, [showSaved]);

  return (
    <div className="flex items-center gap-1.5">
      <PercentStepper
        label="Target"
        value={error ? threshold : input.value}
        disabled={disabled || saving}
        onChange={(value) => {
          setSavedExpired(false);
          onEdit();
          input.set(value, (next) => {
            if (next !== threshold) onSave(next);
          });
        }}
      />
      <span
        role="status"
        className="inline-flex w-12 shrink-0 items-center gap-0.5 text-xs text-verified"
      >
        {showSaved && (
          <>
            <Check size={13} aria-hidden="true" />
            Saved
          </>
        )}
      </span>
    </div>
  );
}
