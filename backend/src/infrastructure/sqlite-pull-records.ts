import type { SqliteConnection } from './sqlite-connection';
import type { PullRegistry } from '../application/ports';
import { dashboardPulls } from './sqlite-dashboard-pulls';
import { prepare } from './sqlite-statements';

export class PullRecords implements Pick<PullRegistry, 'filePulls' | 'pullRevision'> {
  constructor(private readonly storage: SqliteConnection) {}

  private get db() {
    return this.storage.db;
  }

  filePulls(repo: string, path?: string): ReturnType<typeof dashboardPulls> {
    return dashboardPulls(this.db, repo, path === undefined ? undefined : [path]);
  }
  pullRevision(repo: string) {
    return Number(
      prepare(
        this.db,
        'SELECT COALESCE(MAX(rowid),0) AS revision FROM webhook_deliveries WHERE repo=?',
      ).get(repo)!.revision,
    );
  }
}
