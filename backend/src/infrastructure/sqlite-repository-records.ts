import type { SqliteConnection } from './sqlite-connection';
import type { GitHubConnection, SavedRepository } from '@tscoverage/contract';
import type { RepositoryCatalog } from '../application/ports';
import { decodeRepository } from './sqlite-rows';
import { prepare } from './sqlite-statements';

export class RepositoryRecords implements Pick<
  RepositoryCatalog,
  'repository' | 'setGitHubConnection'
> {
  constructor(private readonly storage: SqliteConnection) {}

  private get db() {
    return this.storage.db;
  }

  repository(id: string): SavedRepository | undefined {
    return decodeRepository(
      prepare(
        this.db,
        `
      SELECT id,mode FROM repositories WHERE id=? COLLATE NOCASE AND removing=0 ORDER BY (id=?) DESC, rowid LIMIT 1
    `,
      ).get(id, id),
    );
  }
  setGitHubConnection(state: GitHubConnection) {
    prepare(
      this.db,
      `
      INSERT INTO github_connection(id,state) VALUES(1,?)
      ON CONFLICT(id) DO UPDATE SET state=excluded.state WHERE state<>excluded.state
    `,
    ).run(state);
  }
}
