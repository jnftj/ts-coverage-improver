import { useMemo, useRef, type ComponentProps } from 'react';
import { CursorPagination } from '@/components/cursor-pagination';
import type { Status } from '@/lib/coverage';
import type { CoverageCutoff } from '@/lib/query-keys';
import { CoverageToolbar } from './coverage-toolbar';
import { CoverageTableHead } from './coverage-table-head';
import type { CoverageTarget } from './coverage-target';
import { describeCoverageRow } from './coverage-row';
import { FileResults, FileStatus } from './file-results';
import { CoverageFileRow } from './coverage-file-row';
import { useRowFlip } from './use-row-flip';
import type { useCoverageLocation } from '../use-coverage-location';
import type { QueueFeedback } from '../repository-actions';
import type { RowCommands } from '../use-row-commands';

export function CoverageTable({
  status,
  browsing,
  target,
  cutoffRevision,
  page,
  loadingPage,
  showingPreviousPage,
  pending,
  feedback,
  improvePaused,
  actions,
}: {
  status?: Status;
  target?: ComponentProps<typeof CoverageTarget>;
  browsing: Pick<
    ReturnType<typeof useCoverageLocation>,
    'cutoff' | 'searchInput' | 'sort' | 'applyCutoff' | 'applySearch' | 'applySort' | 'pages'
  >;
  cutoffRevision: number;
  page: number;
  loadingPage: boolean;
  showingPreviousPage: boolean;
  pending: ReadonlySet<string>;
  feedback: ReadonlyMap<string, QueueFeedback>;
  improvePaused?: string;
  actions: RowCommands;
}) {
  const {
    cutoff,
    searchInput: search,
    sort,
    applyCutoff: onCutoff,
    applySearch,
    applySort,
    pages,
  } = browsing;
  const scan = status?.scan;
  const threshold = status?.threshold;
  const effectiveCutoff = cutoff === 'target' ? threshold : cutoff;
  const files = scan?.files;
  const jobs = status?.jobs;
  const rows = useMemo(() => {
    if (!scan || threshold === undefined) return [];
    return scan.files.map((file) =>
      describeCoverageRow(file, scan, jobs ?? [], {
        threshold,
        loadingPage,
        submitting: pending.has(file.path),
        feedback: feedback.get(file.path),
        pausedReason: improvePaused,
      }),
    );
  }, [scan, jobs, loadingPage, pending, feedback, improvePaused, threshold]);
  const body = useRef<HTMLTableSectionElement>(null);
  const captureRows = useRowFlip(body, files, loadingPage);
  const applyCutoff = (next: CoverageCutoff, replace?: boolean) => {
    captureRows();
    onCutoff(next, replace);
  };
  return (
    <section id="files" className="min-w-0 scroll-mt-4" aria-busy={loadingPage}>
      <CoverageToolbar
        cutoff={cutoff}
        cutoffRevision={cutoffRevision}
        threshold={status?.threshold}
        disabled={!scan}
        target={target}
        search={search}
        applyCutoff={applyCutoff}
        applySearch={applySearch}
      />
      <FileStatus
        identity={
          !showingPreviousPage && scan
            ? JSON.stringify([scan.id, status.filePage.after, effectiveCutoff, search.trim(), sort])
            : null
        }
        rows={rows}
      />
      <FileResults>
        <table
          role="table"
          className="file-table w-full table-fixed border-collapse text-left text-sm"
        >
          <CoverageTableHead sort={sort} onSort={applySort} disabled={!scan} />
          <tbody role="rowgroup" ref={body} className="divide-y divide-rule border-t border-rule">
            {scan &&
              rows.map((row) => (
                <CoverageFileRow
                  key={row.file.path}
                  row={row}
                  threshold={status.threshold}
                  scanId={scan.id}
                  actions={actions}
                />
              ))}
          </tbody>
        </table>
        {!status?.scan ? (
          <div
            className="grid min-h-24 place-items-center px-5 text-center text-sm text-muted"
            aria-live="polite"
          >
            <p>
              {status
                ? 'File coverage appears after the first successful scan.'
                : 'Loading repository…'}
            </p>
          </div>
        ) : (
          files?.length === 0 &&
          !loadingPage && (
            <p className="p-5 text-sm text-muted">
              {effectiveCutoff === 100 || search.trim()
                ? 'No matching source files.'
                : `No files measured below ${effectiveCutoff}%.`}
            </p>
          )
        )}
      </FileResults>
      <CursorPagination
        label="file"
        reserveSpace
        page={page}
        next={status?.filePage.next}
        loading={loadingPage || showingPreviousPage}
        onPrevious={pages.previous}
        onNext={pages.next}
      />
    </section>
  );
}
