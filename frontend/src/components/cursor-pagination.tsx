import { Button } from './button';

export function CursorPagination({
  label,
  page,
  next,
  loading,
  reserveSpace = false,
  onPrevious,
  onNext,
}: {
  label: string;
  page: number;
  next?: string | null;
  loading: boolean;
  reserveSpace?: boolean;
  onPrevious: () => void;
  onNext: (cursor: string) => void;
}) {
  if (page === 1 && !next) return reserveSpace ? <div className="my-2 h-8" /> : null;
  const previousDisabled = loading || page === 1;
  const nextDisabled = loading || !next;
  return (
    <div
      role="group"
      aria-label={label + ' pagination'}
      className="my-2 flex min-h-8 items-center justify-end gap-2"
    >
      <Button
        type="button"
        variant="link"
        density="small"
        className="aria-disabled:opacity-55"
        aria-label={'Previous ' + label + ' page'}
        aria-disabled={previousDisabled}
        onClick={previousDisabled ? undefined : onPrevious}
      >
        Previous
      </Button>
      <span role="status" className="text-xs tabular-nums text-muted">
        Page {page}
      </span>
      <Button
        type="button"
        variant="link"
        density="small"
        className="aria-disabled:opacity-55"
        aria-label={'Next ' + label + ' page'}
        aria-disabled={nextDisabled}
        onClick={nextDisabled ? undefined : () => onNext(next)}
      >
        Next
      </Button>
    </div>
  );
}
