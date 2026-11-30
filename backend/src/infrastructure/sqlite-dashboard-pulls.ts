import type { DatabaseSync } from 'node:sqlite';
import type { TrackedPull } from '../application/ports';
import { verifiedPending } from '../domain/coverage-projection';
import { coverageCounts } from '../domain/coverage';
import type { ScanHeader } from './sqlite-dashboard-files';
import {
  decodeCounts,
  pullState,
  rowJson,
  rowNullableText,
  rowText,
  type Row,
} from './sqlite-rows';
import { jobPull } from './sqlite-queries';
import { prepare } from './sqlite-statements';

export function pendingLineTotal(db: DatabaseSync, scan: ScanHeader) {
  return pullRows(db, scan.repo, undefined, scan.id).reduce((sum, row) => {
    const lines =
      row.total === null ? null : coverageCounts(Number(row.covered), Number(row.total));
    const projection = verifiedPending(lines, decodePull(row), scan);
    return sum + (projection && lines ? projection.covered - lines.covered : 0);
  }, 0);
}

// Both row actions and global pending coverage select one PR per file with the same precedence.
function pullRows(db: DatabaseSync, repo: string, paths?: string[], pendingScan?: string) {
  if (paths?.length === 0) return [];
  const activePull = "p.state IN ('open','merging')";
  const priority = `(p.state='open') DESC, (p.state='merging') DESC,
    EXISTS (SELECT 1 FROM jobs j WHERE j.id=p.jobId AND j.repo=p.repo AND j.url=p.url) DESC,
    p.rowid DESC`;
  const chosen = paths
    ? `
    SELECT COALESCE(
      (SELECT p.rowid FROM coverage_pulls p WHERE p.repo=:repo AND p.target=t.value
       AND ${activePull} ORDER BY ${priority} LIMIT 1),
      (SELECT p.rowid FROM coverage_pulls p WHERE p.repo=:repo AND p.target=t.value
       ORDER BY p.rowid DESC LIMIT 1)
    ) AS id FROM json_each(:paths) t
  `
    : `
    SELECT id FROM (
      SELECT p.rowid AS id,ROW_NUMBER() OVER (PARTITION BY p.target ORDER BY ${priority}) AS rank
      FROM coverage_pulls p WHERE p.repo=:repo ${pendingScan ? `AND ${activePull}` : ''}
    ) WHERE rank=1
  `;
  return prepare(
    db,
    `
    WITH chosen AS (${chosen})
    SELECT p.target,p.url,p.state,p.headSha,p.baseBranch,j.verifiedHeadSha,
           json_extract(j.artifact,'$.branch') AS verifiedBaseBranch,
           json_extract(j.artifact,'$.before.lines') AS before,
           json_extract(j.artifact,'$.after.lines') AS after,json_extract(j.artifact,'$.sha') AS baseSha
           ${pendingScan ? ', f.covered,f.total' : ''}
           ${
             paths
               ? `, CASE WHEN ${activePull} THEN EXISTS (
             SELECT 1 FROM coverage_pulls old
             WHERE old.repo=p.repo AND old.target=p.target AND old.state IN ('merged','closed')
           ) END AS hasPreviousPull`
               : ''
           }
    FROM chosen JOIN coverage_pulls p ON p.rowid=chosen.id
    LEFT JOIN jobs j ON j.id=p.jobId AND ${jobPull}
    ${pendingScan ? 'JOIN files f ON f.scanId=:scan AND f.path=p.target AND f.excludedBy IS NULL' : ''}
  `,
  ).all({
    repo,
    ...(paths ? { paths: JSON.stringify(paths) } : {}),
    ...(pendingScan ? { scan: pendingScan } : {}),
  });
}
function decodePull(row: Row): TrackedPull {
  return {
    target: rowText(row.target),
    url: rowText(row.url),
    state: pullState(row.state),
    ...(row.hasPreviousPull ? { hasPreviousPull: true } : {}),
    headSha: rowNullableText(row.headSha),
    verifiedHeadSha: rowNullableText(row.verifiedHeadSha),
    verifiedBaseBranch: rowNullableText(row.verifiedBaseBranch),
    baseBranch: rowNullableText(row.baseBranch),
    before: row.before === null ? null : decodeCounts(rowJson(row.before)),
    after: row.after === null ? null : decodeCounts(rowJson(row.after)),
    baseSha: rowNullableText(row.baseSha),
  };
}
export function dashboardPulls(db: DatabaseSync, repo: string, paths?: string[]) {
  return pullRows(db, repo, paths).map(decodePull);
}
