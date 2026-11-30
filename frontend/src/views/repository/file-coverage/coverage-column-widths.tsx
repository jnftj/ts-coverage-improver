import { useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Columns3 } from 'lucide-react';
import { Button } from '@/components/button';

type Divider = 'source' | 'coverage' | 'meter';
type Positions = Record<Divider, number>;
type ResizeControl = {
  label: string;
  position: number;
  min: number;
  max: number;
  move: (position: number) => void;
};

// Positions are measured from the start of the table, as percentages of its width.
const defaults: Positions = { source: 37, coverage: 60, meter: 72 };
const minimumWidth = { source: 21, coverage: 17, meter: 9, improvement: 21 };
const limits = {
  source: ({ coverage }: Positions) => ({
    min: minimumWidth.source,
    max: coverage - minimumWidth.coverage,
  }),
  coverage: ({ source, meter }: Positions) => ({
    min: source + minimumWidth.coverage,
    max: meter - minimumWidth.meter,
  }),
  meter: ({ coverage }: Positions) => ({
    min: coverage + minimumWidth.meter,
    max: 100 - minimumWidth.improvement,
  }),
};

export function useCoverageColumnWidths() {
  const [positions, setPositions] = useState(defaults);

  function control(divider: Divider, label: string): ResizeControl {
    return {
      ...limits[divider](positions),
      label,
      position: positions[divider],
      move(position) {
        setPositions((current) => {
          const { min, max } = limits[divider](current);
          const next = Math.min(max, Math.max(min, position));
          return next === current[divider] ? current : { ...current, [divider]: next };
        });
      },
    };
  }

  return {
    source: control('source', 'Source file divider'),
    coverage: control('coverage', 'Coverage divider'),
    meter: control('meter', 'Line coverage bar divider'),
    reset: () => setPositions(defaults),
  };
}

export function ColumnResizeHandle({
  control: { label, position, move, min, max },
  columnId,
}: {
  control: ResizeControl;
  columnId: string;
}) {
  const drag = useRef<{ startX: number; position: number; tableWidth: number }>(null);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    const handle = event.currentTarget;
    const tableWidth = handle.closest('table')?.getBoundingClientRect().width;
    if (!tableWidth) return;
    drag.current = { startX: event.clientX, position, tableWidth };
    handle.setPointerCapture(event.pointerId);
  }

  function dragTo(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    move(Math.round(start.position + ((event.clientX - start.startX) / start.tableWidth) * 100));
  }

  function resizeWithKey(event: KeyboardEvent<HTMLDivElement>) {
    const positions: Record<string, number> = {
      ArrowLeft: position - 2,
      ArrowRight: position + 2,
      Home: min,
      End: max,
    };
    const next = positions[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    move(next);
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={'Resize ' + label.toLowerCase()}
      aria-controls={columnId}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={position}
      aria-valuetext={position + '% across the table'}
      title="Drag to resize. Use the arrow keys when focused."
      className="group absolute inset-y-0 end-0 z-10 hidden w-6 translate-x-1/2 cursor-col-resize touch-none items-center justify-center rounded-sm select-none focus-visible:outline-offset-[-3px] sm:flex"
      onPointerDown={startDrag}
      onPointerMove={dragTo}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={resizeWithKey}
    >
      <span
        aria-hidden="true"
        className="h-4 w-0.5 rounded-full bg-muted/75 group-hover:bg-brand group-active:bg-brand group-focus-visible:bg-brand"
      />
    </div>
  );
}

export function ColumnWidthOptions({
  source,
  coverage,
  meter,
  reset,
}: ReturnType<typeof useCoverageColumnWidths>) {
  const id = useId();
  return (
    <>
      <Button
        type="button"
        density="compact"
        className="size-6 justify-center text-muted max-sm:hidden"
        popoverTarget={id}
        aria-label="Column widths"
        title="Column widths"
      >
        <Columns3 size={14} aria-hidden="true" />
      </Button>
      <div
        id={id}
        popover="auto"
        className="panel m-auto w-60 p-3 text-left text-xs text-ink shadow-lg max-sm:hidden supports-[position-area:block-end]:m-0 supports-[position-area:block-end]:[position-area:block-end_span-inline-start]"
      >
        <p className="mb-2 font-semibold">Column widths</p>
        {[source, coverage, meter].map(({ label, position, min, max, move }) => (
          <label key={label} className="mb-2 grid gap-1">
            {label}
            <input
              type="range"
              min={min}
              max={max}
              value={position}
              onChange={(event) => move(event.currentTarget.valueAsNumber)}
              className="h-6 w-full cursor-pointer accent-brand"
            />
          </label>
        ))}
        <Button type="button" variant="link" density="compact" onClick={reset}>
          Reset widths
        </Button>
      </div>
    </>
  );
}
