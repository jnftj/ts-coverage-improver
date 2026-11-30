import { useId, type PropsWithChildren, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { Button } from '@/components/button';
import type { FileSort } from '@/lib/query-keys';
import {
  ColumnResizeHandle,
  ColumnWidthOptions,
  useCoverageColumnWidths,
} from './coverage-column-widths';

function SortHeader({
  column,
  sort,
  onSort,
  children,
  disabled,
  resizeHandle,
}: PropsWithChildren<{
  column: 'path' | 'coverage';
  sort: FileSort;
  onSort: (sort: FileSort) => void;
  disabled: boolean;
  resizeHandle: ReactNode;
}>) {
  const direction =
    sort === `${column}-asc` ? 'ascending' : sort === `${column}-desc` ? 'descending' : undefined;
  const Icon =
    direction === 'ascending' ? ArrowUp : direction === 'descending' ? ArrowDown : ChevronsUpDown;
  return (
    <th role="columnheader" scope="col" className="relative sm:pe-5" aria-sort={direction}>
      <Button
        type="button"
        variant="link"
        density="small"
        disabled={disabled}
        aria-label={column === 'coverage' ? 'Sort by line coverage' : undefined}
        title={direction ? 'Sorted ' + direction : undefined}
        onClick={() => onSort(direction === 'ascending' ? `${column}-desc` : `${column}-asc`)}
      >
        {children}
        <Icon size={13} aria-hidden="true" />
      </Button>
      {resizeHandle}
    </th>
  );
}

export function CoverageTableHead({
  sort,
  onSort,
  disabled,
}: {
  sort: FileSort;
  onSort: (sort: FileSort) => void;
  disabled: boolean;
}) {
  const widths = useCoverageColumnWidths();
  const sourceId = useId();
  const coverageId = useId();
  const meterId = useId();
  return (
    <>
      <colgroup className="max-sm:hidden">
        <col id={sourceId} style={{ width: widths.source.position + '%' }} />
        <col
          id={coverageId}
          style={{ width: widths.coverage.position - widths.source.position + '%' }}
        />
        <col
          id={meterId}
          style={{ width: widths.meter.position - widths.coverage.position + '%' }}
        />
        <col />
      </colgroup>
      <thead role="rowgroup" className="bg-paper text-xs font-medium text-muted">
        <tr role="row">
          <SortHeader
            column="path"
            sort={sort}
            onSort={onSort}
            disabled={disabled}
            resizeHandle={<ColumnResizeHandle columnId={sourceId} control={widths.source} />}
          >
            Source file
          </SortHeader>
          <SortHeader
            column="coverage"
            sort={sort}
            onSort={onSort}
            disabled={disabled}
            resizeHandle={<ColumnResizeHandle columnId={coverageId} control={widths.coverage} />}
          >
            Coverage
          </SortHeader>
          <th
            role="columnheader"
            scope="col"
            aria-label="Line coverage bar"
            className="relative max-sm:sr-only sm:px-2 sm:pe-4"
          >
            Line bar
            <ColumnResizeHandle columnId={meterId} control={widths.meter} />
          </th>
          <th role="columnheader" scope="col" className="text-right sm:px-3">
            <div className="flex items-center justify-end gap-1">
              Improvement
              <ColumnWidthOptions {...widths} />
            </div>
          </th>
        </tr>
      </thead>
    </>
  );
}
