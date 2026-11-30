import type { ScanBaseline } from '../domain/coverage';
import { CoveragePull } from '../domain/pull-lifecycle';
import { RepositorySync } from '../domain/repository-sync';
import { rowNullableText, rowText } from './sqlite-rows';
import { prepare } from './sqlite-statements';
import { decodeFile, latestScanHeader } from './sqlite-dashboard-files';
import type { JobRecord as Job } from '../domain/job';
import type { Snapshot } from '../domain/coverage';
import type { SqliteConnection } from './sqlite-connection';
import type { JobQueue, SyncStore, SnapshotStore } from '../application/ports';

export class SnapshotRecords implements Pick<SnapshotStore, 'latestScan'> {
  constructor(private readonly storage: SqliteConnection) {}

  private get db() {
    return this.storage.db;
  }

  latestScan(repo: string): Omit<Snapshot, 'files'> | undefined {
    const row = latestScanHeader(this.db, repo);
    return row && scanIdentity(row);
  }
}

export class SqliteSnapshots implements Omit<SnapshotStore, 'latestScan'> {
  constructor(
    private readonly storage: SqliteConnection,
    private readonly records: Pick<SnapshotStore, 'latestScan'>,
    private readonly jobs: Pick<JobQueue, 'update'>,
    private readonly sync: Pick<SyncStore, 'readSync' | 'writeSync'>,
  ) {}

  private get db() {
    return this.storage.db;
  }

  scanBaseline(scanId: string): ScanBaseline | undefined {
    const row = prepare(this.db, 'SELECT baseline FROM scans WHERE id=?').get(scanId);
    return row?.baseline ? JSON.parse(rowText(row.baseline)) : undefined;
  }
  scanFile(scanId: string, path: string): ReturnType<typeof decodeFile> | undefined {
    const row = prepare(
      this.db,
      `
      SELECT files.* FROM files JOIN scans ON scans.id=files.scanId
      JOIN repositories ON repositories.id=scans.repo
      WHERE files.scanId=? AND files.path=? AND repositories.removing=0
    `,
    ).get(scanId, path);
    return row && decodeFile(row);
  }
  finishScan(job: Job, snapshot?: Snapshot, reason?: string) {
    const completed = { ...job };
    this.storage.tx(() => {
      const measured = snapshot ?? this.records.latestScan(job.repo);
      if (!measured) throw new Error('Scan completed without a coverage snapshot');
      if (snapshot) this.insertSnapshot(snapshot);
      this.jobs.update(
        completed,
        'scanned',
        snapshot ? undefined : { reason: reason ?? 'Coverage already current.' },
      );
      if (!snapshot && reason === undefined)
        prepare(this.db, 'UPDATE jobs SET scanUnchanged=1 WHERE id=?').run(job.id);
      this.advanceSync(job, measured);
      this.settleMergedPulls(job);
    });
    Object.assign(job, completed);
  }

  private insertSnapshot(snapshot: Snapshot) {
    const baseline = snapshot.baseline && JSON.stringify(snapshot.baseline);
    prepare(
      this.db,
      'INSERT INTO scans(id,repo,sha,branch,measuredAt,branchMeasured,baseline) VALUES(?,?,?,?,?,?,?)',
    ).run(
      snapshot.id,
      snapshot.repo,
      snapshot.sha,
      snapshot.branch,
      snapshot.measuredAt,
      snapshot.hasBranchCoverage ? 1 : 0,
      // This is a cache. An unusually large suite can still be measured on demand.
      baseline && Buffer.byteLength(baseline) <= 1_048_576 ? baseline : null,
    );
    const insert = prepare(
      this.db,
      `INSERT INTO files(scanId,path,covered,total,uncovered,excludedBy,branchCovered,branchTotal)
       VALUES(?,?,?,?,?,?,?,?)`,
    );
    for (const f of snapshot.files)
      insert.run(
        snapshot.id,
        f.path,
        f.lines?.covered ?? null,
        f.lines?.total ?? null,
        JSON.stringify(f.uncovered),
        f.excludedBy ?? null,
        f.branches?.covered ?? null,
        f.branches?.total ?? null,
      );
    prepare(
      this.db,
      `
      UPDATE scans SET (inScopeFiles,lineCovered,lineTotal,branchCovered,branchTotal) = (
        SELECT COUNT(*),COALESCE(SUM(covered),0),COALESCE(SUM(total),0),SUM(branchCovered),SUM(branchTotal)
        FROM files WHERE scanId=? AND excludedBy IS NULL
      ) WHERE id=?
    `,
    ).run(snapshot.id, snapshot.id);
  }

  private advanceSync(job: Job, measured: Omit<Snapshot, 'files'>) {
    const sync = this.sync.readSync(job.repo);
    const settled = sync && new RepositorySync(sync).completedScan(job, measured);
    if (settled) this.sync.writeSync(job.repo, settled);
  }

  private settleMergedPulls(job: Job) {
    const merging = prepare(
      this.db,
      `
      SELECT p.url,p.refreshJob,j.stage FROM coverage_pulls p
      LEFT JOIN jobs j ON j.id=p.refreshJob AND j.repo=p.repo WHERE p.repo=? AND p.state='merging'
    `,
    ).all(job.repo);
    const merge = prepare(
      this.db,
      "UPDATE coverage_pulls SET state='merged' WHERE repo=? AND url=?",
    );
    for (const pull of merging) {
      if (
        CoveragePull.settleMerge(
          rowNullableText(pull.refreshJob),
          job.id,
          rowNullableText(pull.stage) ?? undefined,
        )
      )
        merge.run(job.repo, rowText(pull.url));
    }
  }
}

export function scanIdentity({
  id,
  repo,
  sha,
  branch,
  measuredAt,
  hasBranchCoverage,
}: Omit<Snapshot, 'files'>) {
  return {
    id,
    repo,
    sha,
    branch,
    measuredAt,
    ...(hasBranchCoverage ? { hasBranchCoverage } : {}),
  };
}
