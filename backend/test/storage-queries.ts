import type { SqliteStore } from '../src/infrastructure/sqlite';
import { active } from '../src/infrastructure/sqlite-queries';
import { prepare } from '../src/infrastructure/sqlite-statements';
import { decodeJob } from '../src/infrastructure/sqlite-rows';
import { decodeFile } from '../src/infrastructure/sqlite-dashboard-files';

export function recentJobs(store: SqliteStore, repo: string) {
  return prepare(
    store.db,
    `
      SELECT j.*,p.state AS pullState,p.headSha,p.baseBranch,
        json_extract(j.artifact,'$.branch') AS verifiedBaseBranch FROM jobs j
      LEFT JOIN coverage_pulls p ON p.repo=j.repo AND p.url=j.url
      WHERE j.repo=? AND (j.stage IN (${active}) OR j.rowid IN (
        SELECT rowid FROM jobs WHERE repo=? AND stage NOT IN (${active}) ORDER BY rowid DESC LIMIT 100
      ))
      ORDER BY (j.stage IN (${active})) DESC,j.rowid DESC
    `,
  )
    .all(repo, repo)
    .map((row) => decodeJob(row)!);
}
export function latestSnapshot(store: SqliteStore, repo: string) {
  const scan = store.latestScan(repo);
  if (!scan) return;
  const rows = prepare(store.db, 'SELECT * FROM files WHERE scanId=? ORDER BY path').all(scan.id);
  return { ...scan, files: rows.map(decodeFile) };
}
