import type { SqliteConnection } from './sqlite-connection';
import type { SyncRecord, SyncStore } from '../application/ports';
import { decodeSync, syncColumns } from './sqlite-rows';
import { prepare } from './sqlite-statements';

export class SyncRecords implements Pick<SyncStore, 'readSync' | 'writeSync'> {
  constructor(private readonly storage: SqliteConnection) {}

  private get db() {
    return this.storage.db;
  }

  readSync(repo: string): SyncRecord | null {
    return decodeSync(
      prepare(this.db, `SELECT ${syncColumns} FROM repository_sync WHERE repo=?`).get(repo),
    );
  }
  writeSync(repo: string, record: SyncRecord) {
    prepare(
      this.db,
      `
      INSERT INTO repository_sync(repo,${syncColumns})
      SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM repositories WHERE id=? AND removing=0)
      ON CONFLICT(repo) DO UPDATE SET phase=excluded.phase,checkedAt=excluded.checkedAt,
        nextCheckAt=excluded.nextCheckAt,reason=excluded.reason,headSha=excluded.headSha,
        headBranch=excluded.headBranch,jobId=excluded.jobId,failures=excluded.failures
    `,
    ).run(
      repo,
      record.phase,
      record.checkedAt,
      record.nextCheckAt,
      record.reason,
      record.headSha,
      record.headBranch,
      record.jobId,
      record.failures,
      repo,
    );
  }
}
