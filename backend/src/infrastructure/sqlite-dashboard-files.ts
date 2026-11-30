import type { DatabaseSync } from 'node:sqlite';
import type { FileCursor, FilePageRequest } from '../application/dashboard';
import { coverageCounts, type FileCoverage, type Snapshot } from '../domain/coverage';
import { rowChoice, rowInteger, rowJson, rowText, type Row } from './sqlite-rows';
import { prepare } from './sqlite-statements';

export type ScanHeader = Omit<Snapshot, 'files'> & {
  inScopeFiles: number;
  lineCovered: number;
  lineTotal: number;
  branchCovered: number | null;
  branchTotal: number | null;
};
const fileLimit = 50;
// The indexed expression is shared by the filter, order, cursor and threshold count.
const coverageRatio = 'covered*100.0/total';
const measuredFile = 'excludedBy IS NULL AND total>0';
export const belowTargetCondition = `${measuredFile} AND ${coverageRatio}<`;
export function decodeBranchCounts(covered: unknown, total: unknown) {
  if (typeof covered === 'number' && typeof total === 'number')
    return coverageCounts(covered, total);
}

export function decodeFile(row: Row): FileCoverage {
  const branches = decodeBranchCounts(row.branchCovered, row.branchTotal);
  const uncovered = row.uncovered === undefined ? [] : rowJson(row.uncovered);
  if (!Array.isArray(uncovered)) throw new Error('Invalid uncovered lines in database');
  return {
    path: rowText(row.path),
    ...(row.excludedBy
      ? {
          excludedBy: rowChoice(row.excludedBy, [
            'Jest coverage rules',
            'istanbul ignore file',
          ] as const),
        }
      : {}),
    lines:
      row.total === null ? null : coverageCounts(rowInteger(row.covered), rowInteger(row.total)),
    ...(branches ? { branches } : {}),
    uncovered: uncovered.map(rowInteger),
  };
}

export function latestScanHeader(db: DatabaseSync, repo: string): ScanHeader | undefined {
  const row = prepare(
    db,
    `
    SELECT id,repo,sha,branch,measuredAt,inScopeFiles,lineCovered,lineTotal,
           branchMeasured,branchCovered,branchTotal
    FROM scans WHERE repo=? ORDER BY rowid DESC LIMIT 1
  `,
  ).get(repo);
  if (!row) return;
  return {
    id: rowText(row.id),
    repo: rowText(row.repo),
    sha: rowText(row.sha),
    branch: rowText(row.branch),
    measuredAt: rowText(row.measuredAt),
    inScopeFiles: rowInteger(row.inScopeFiles),
    lineCovered: rowInteger(row.lineCovered),
    lineTotal: rowInteger(row.lineTotal),
    branchCovered: row.branchCovered === null ? null : rowInteger(row.branchCovered),
    branchTotal: row.branchTotal === null ? null : rowInteger(row.branchTotal),
    ...(row.branchMeasured === 1 ? { hasBranchCoverage: true } : {}),
  };
}

type FileQuery = FilePageRequest & { cutoff: number | null };
type PageOrder = { direction: 'ASC' | 'DESC'; seek: '<' | '>' };
const pageSize = fileLimit + 1;

function matchingCursor({ after, cutoff, search, sort }: FileQuery, scanId: string) {
  return after?.scanId === scanId &&
    after.cutoff === cutoff &&
    after.search === search &&
    after.sort === sort
    ? after
    : undefined;
}

function fileRows(db: DatabaseSync, scanId: string, request: FileQuery, byCoverage: boolean) {
  const { cutoff, search } = request;
  const belowCutoff = cutoff === null ? '' : ` AND ${coverageRatio}<?`;
  const searchClause = search ? ' AND instr(lower(path),lower(?))>0' : '';
  const args = [...(search ? [search] : []), ...(cutoff === null ? [] : [cutoff])];
  const pathIndex = !byCoverage && cutoff !== null ? ' INDEXED BY files_measured_path' : '';
  return (
    measured: boolean,
    where: string,
    values: (number | string)[],
    limit: number,
    order: string,
  ) => {
    const measurementFilter = measured ? ` AND ${measuredFile}` : '';
    return prepare(
      db,
      `
      SELECT path,covered,total,excludedBy,branchCovered,branchTotal,
             ${byCoverage && measured ? coverageRatio : '0'} AS ratio
      FROM files${pathIndex} WHERE scanId=?${measurementFilter}${searchClause}${belowCutoff}${where}
      ORDER BY ${order} LIMIT ?
    `,
    ).all(scanId, ...args, ...values, limit);
  };
}

type FileRows = ReturnType<typeof fileRows>;

function pathPage(
  fetched: FileRows,
  cutoff: number | null,
  after: FileCursor | undefined,
  { direction, seek }: PageOrder,
) {
  const pathOrder = `path ${direction}`;
  return fetched(
    cutoff !== null,
    after ? ` AND path${seek}?` : '',
    after ? [after.path] : [],
    pageSize,
    pathOrder,
  );
}

function coveragePage(
  fetched: FileRows,
  cutoff: number | null,
  after: FileCursor | undefined,
  { direction, seek }: PageOrder,
) {
  const pathOrder = `path ${direction}`;
  // Seek within the tie group separately to use both keys of the ratio index.
  const afterUnmeasured = after?.unmeasured === true;
  const rows =
    after && !afterUnmeasured
      ? fetched(
          true,
          ` AND ${coverageRatio}=? AND path${seek}?`,
          [after.ratio, after.path],
          pageSize,
          pathOrder,
        )
      : [];
  if (!afterUnmeasured && rows.length < pageSize) {
    rows.push(
      ...fetched(
        true,
        after ? ` AND ${coverageRatio}${seek}?` : '',
        after ? [after.ratio] : [],
        pageSize - rows.length,
        `${coverageRatio} ${direction},${pathOrder}`,
      ),
    );
  }
  if (cutoff === null && rows.length < pageSize) {
    rows.push(
      ...fetched(
        false,
        ` AND (excludedBy IS NOT NULL OR total IS NULL OR total=0)${afterUnmeasured ? ` AND path${seek}?` : ''}`,
        afterUnmeasured ? [after.path] : [],
        pageSize - rows.length,
        pathOrder,
      ),
    );
  }
  return rows;
}

function nextCursor(
  rows: Row[],
  scanId: string,
  request: FileQuery,
  byCoverage: boolean,
): FileCursor | undefined {
  const { cutoff, search } = request;
  const last = rows.length > fileLimit ? rows[fileLimit - 1] : undefined;
  const unmeasured =
    byCoverage && last && (last.total === null || last.total === 0 || !!last.excludedBy);
  return last
    ? {
        scanId,
        cutoff,
        path: String(last.path),
        ratio: Number(last.ratio),
        ...(search ? { search } : {}),
        ...(request.sort ? { sort: request.sort } : {}),
        ...(unmeasured ? { unmeasured: true as const } : {}),
      }
    : undefined;
}

export function filePage(db: DatabaseSync, header: ScanHeader, request: FileQuery) {
  const { cutoff } = request;
  const sort = request.sort ?? (cutoff === null ? 'path-asc' : 'coverage-asc');
  const after = matchingCursor(request, header.id);
  const direction = sort.endsWith('-desc') ? 'DESC' : 'ASC';
  const order: PageOrder = { direction, seek: direction === 'DESC' ? '<' : '>' };
  const byCoverage = sort.startsWith('coverage');
  const fetch = fileRows(db, header.id, request, byCoverage);
  const rows = byCoverage
    ? coveragePage(fetch, cutoff, after, order)
    : pathPage(fetch, cutoff, after, order);
  return {
    files: rows.slice(0, fileLimit).map(decodeFile),
    filePage: { after, next: nextCursor(rows, header.id, request, byCoverage) },
  };
}

export function coverageSummary(
  db: DatabaseSync,
  scan: ScanHeader,
  threshold: number,
  pending: number,
) {
  const belowTarget = Number(
    prepare(
      db,
      `
    SELECT count(*) AS count FROM files WHERE scanId=? AND ${belowTargetCondition}?
  `,
    ).get(scan.id, threshold)!.count,
  );
  const branches = decodeBranchCounts(scan.branchCovered, scan.branchTotal);
  return {
    files: scan.inScopeFiles,
    belowTarget,
    pending,
    lines: { covered: scan.lineCovered, total: scan.lineTotal },
    ...(branches ? { branches } : {}),
  };
}
