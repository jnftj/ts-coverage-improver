import { RepositorySync } from '../domain/repository-sync';
import { rowText } from './sqlite-rows';
import { prepare } from './sqlite-statements';
import { SyncRecord } from '../application/ports';
import type { SqliteConnection } from './sqlite-connection';
import { dueReconciliation } from './sqlite-queries';
import type { PullRegistry, SyncStore } from '../application/ports';
import type { JobRecordStore } from './sqlite-job-records';

export class SqliteSync implements Omit<SyncStore, 'readSync' | 'writeSync'> {
  constructor(
    private readonly storage: SqliteConnection,
    private readonly records: Pick<SyncStore, 'readSync' | 'writeSync'>,
    private readonly pulls: Pick<PullRegistry, 'pullRevision'>,
    private readonly jobs: Pick<JobRecordStore, 'get' | 'queuedRefresh'>,
  ) {}

  private get db() {
    return this.storage.db;
  }

  reserveReconciliation(repo: string) {
    return (
      prepare(
        this.db,
        `
      INSERT OR IGNORE INTO active_reconciliation(repo)
      SELECT id FROM repositories WHERE id=? AND removing=0
    `,
      ).run(repo).changes > 0
    );
  }
  releaseReconciliation(repo: string) {
    prepare(this.db, 'DELETE FROM active_reconciliation WHERE repo=?').run(repo);
  }
  nextSyncRepository(now: number, startedAt: number, busyRepositories: readonly string[] = []) {
    const row = prepare(
      this.db,
      `
      SELECT r.id FROM repositories r LEFT JOIN repository_sync y ON y.repo=r.id
      WHERE r.mode='github' AND r.removing=0 AND ${dueReconciliation}
        AND r.id NOT IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM active_reconciliation a WHERE a.repo=r.id)
      ORDER BY COALESCE(y.nextCheckAt,''), r.id LIMIT 1
    `,
    ).get(
      { now: new Date(now).toISOString(), startedAt: new Date(startedAt).toISOString() },
      JSON.stringify(busyRepositories),
    );
    return row ? String(row.id) : undefined;
  }
  completeReconciliation(repo: string, record: SyncRecord, revision: number) {
    this.storage.tx(() => {
      if (revision !== this.pulls.pullRevision(repo)) return;
      const measured = prepare(
        this.db,
        'SELECT sha,branch FROM scans WHERE repo=? ORDER BY rowid DESC LIMIT 1',
      ).get(repo);
      if (!measured) return;
      const last = this.records.readSync(repo);
      const tracked =
        last?.headSha === record.headSha && last.headBranch === record.headBranch && last.jobId
          ? this.jobs.get(last.jobId)
          : undefined;
      const sync = new RepositorySync(record).observedHead(
        {
          sha: rowText(measured.sha),
          branch: rowText(measured.branch),
        },
        tracked,
      );
      if (sync.phase === 'pending' && !sync.jobId) sync.jobId = this.jobs.queuedRefresh(repo);
      this.records.writeSync(repo, sync);
    });
  }
}
