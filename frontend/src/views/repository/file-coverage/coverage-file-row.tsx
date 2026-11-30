import { memo } from 'react';
import { CoverageMeter } from '@/components/coverage-meter';
import { coverageMetric, formatCoverage, percent } from '@/lib/coverage';
import { FileImprovement, type RowProps } from './row-actions';
import type { CoverageRowModel } from './coverage-row';

function FileCoverage({ row }: { row: CoverageRowModel }) {
  const { file, coverage } = row;
  const { lines, preview, after, gain, previewBranches, verification, pendingNotice } = coverage;
  const metrics = [coverageMetric('lines', lines), coverageMetric('branches', file.branches)];
  const proposal =
    gain > 0 && after
      ? `+${gain} ${gain === 1 ? 'line' : 'lines'} proposed → ${percent(after)}`
      : undefined;
  const proposalDetail = after ? formatCoverage('lines', after, lines) : undefined;
  const previewBranchDetail =
    preview && previewBranches
      ? formatCoverage('branches', previewBranches, file.branches ?? null)
      : undefined;
  const status = pendingNotice ?? proposal ?? verification;
  const statusDescription = [status, verification, proposalDetail, previewBranchDetail]
    .filter((item, index, all) => item && all.indexOf(item) === index)
    .join(' · ');
  return (
    <div className="grid min-h-14 min-w-0 content-center gap-1 text-xs leading-4 tabular-nums">
      {file.excludedBy ? (
        <div className="grid gap-0.5">
          <strong>Ignored</strong>
          <p className="truncate text-muted" title={file.excludedBy}>
            {file.excludedBy}
          </p>
        </div>
      ) : (
        <div className="grid min-w-0 gap-0.5 text-muted">
          {metrics.map(({ label, value, count }) => (
            <p
              key={label}
              className="wrap-anywhere"
              title={[label, value, count].filter(Boolean).join(' ')}
            >
              {label} <strong className="font-semibold text-ink">{value}</strong>
              {count && ' ' + count}
            </p>
          ))}
        </div>
      )}
      {status && (
        <p
          className={
            'truncate ' + (status === proposal ? 'font-semibold text-verified' : 'text-muted')
          }
          title={statusDescription}
        >
          {status}
        </p>
      )}
    </div>
  );
}

export const CoverageFileRow = memo(function CoverageFileRow(props: RowProps) {
  const { row, threshold } = props;
  const { file, improvement } = row;
  const filenameStart = file.path.lastIndexOf('/') + 1;
  return (
    <tr
      role="row"
      tabIndex={-1}
      data-preview-focus
      data-preview-job={improvement.focusJobId}
      data-path={file.path}
      className="motion-safe:animate-arrive"
    >
      <th role="rowheader" scope="row" className="font-medium max-sm:col-span-2 max-sm:pb-0">
        <code className="block wrap-anywhere" title={file.path}>
          <span className="text-muted">{file.path.slice(0, filenameStart)}</span>
          {file.path.slice(filenameStart)}
        </code>
      </th>
      <td role="cell" className="min-w-0 max-sm:pb-0 sm:pe-1">
        <FileCoverage row={row} />
      </td>
      <td role="cell" className="min-w-0 max-sm:w-28 max-sm:py-0 sm:px-2">
        {!file.excludedBy && (
          <CoverageMeter
            scanned={row.coverage.lines}
            proposed={row.coverage.after}
            threshold={threshold}
            className="h-2 w-full max-w-32"
          />
        )}
      </td>
      <td role="cell" className="min-w-0 max-sm:col-span-2 sm:px-3">
        <FileImprovement {...props} />
      </td>
    </tr>
  );
});
