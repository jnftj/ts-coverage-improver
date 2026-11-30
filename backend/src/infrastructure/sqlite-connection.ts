import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { mkdirSync, statSync } from 'node:fs';
import { prepare, retryBusy, retryBusyStatements } from './sqlite-statements';
import { applyMigrations, schemaVersion } from './sqlite-migrations';
import { databaseFile, DatabaseUnavailable, sqliteCode } from './sqlite-errors';

export class SqliteConnection {
  private readonly connection: DatabaseSync;
  private readonly filename: string;
  private transactionOpen = false;
  private nextIdentityCheck = 0;
  readonly identity: string;

  constructor(
    readonly dir: string,
    expectedIdentity?: string,
    requireExisting = false,
    private readonly options: { worker?: boolean } = {},
  ) {
    this.filename = join(dir, 'coverage.sqlite');
    let identity = expectedIdentity;
    if (identity) {
      this.verifyIdentity(identity);
    } else if (requireExisting) {
      const stat = databaseFile(() => statSync(this.filename, { bigint: true }));
      if (!stat.isFile() || stat.size === 0n) throw new DatabaseUnavailable();
      identity = stat.dev + '/' + stat.ino;
    } else {
      databaseFile(() => mkdirSync(dir, { recursive: true, mode: 0o700 }));
    }
    this.connection = new DatabaseSync(this.filename);
    try {
      this.identity = identity ?? this.fileIdentity();
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
      if (options.worker) retryBusyStatements(this.connection);
      if (prepare(this.db, 'PRAGMA user_version').get()!.user_version === 0)
        this.db.exec('PRAGMA auto_vacuum=INCREMENTAL');
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      if (prepare(this.db, 'PRAGMA user_version').get()!.user_version !== schemaVersion)
        this.tx(() => applyMigrations(this.db, requireExisting));
    } catch (error) {
      this.connection.close();
      throw error;
    }
  }
  private fileIdentity(): string {
    const stat = databaseFile(() => statSync(this.filename, { bigint: true }));
    return stat.dev + '/' + stat.ino;
  }
  private verifyIdentity(identity: string) {
    if (this.fileIdentity() !== identity) throw new DatabaseUnavailable();
  }
  get db(): DatabaseSync {
    // A removed or dismounted database can still be readable via its stale open descriptor.
    if (!this.transactionOpen && Date.now() >= this.nextIdentityCheck) this.checkIdentity();
    return this.connection;
  }
  checkIdentity() {
    this.verifyIdentity(this.identity);
    this.nextIdentityCheck = Date.now() + 1000;
  }
  close() {
    this.connection.close();
  }
  isStorageError(error: unknown) {
    return error instanceof DatabaseUnavailable || sqliteCode(error) !== undefined;
  }
  tx<T>(fn: () => T, readOnly = false): T {
    const db = this.db;
    const begin = () => db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
    if (this.options.worker) retryBusy(begin);
    else begin();
    this.transactionOpen = true;
    try {
      const result = fn();
      this.checkIdentity();
      const commit = () => this.connection.exec('COMMIT');
      if (this.options.worker) retryBusy(commit);
      else commit();
      return result;
    } catch (error) {
      // An I/O error can roll back SQLite's transaction before control returns here.
      try {
        this.connection.exec('ROLLBACK');
      } catch {
        /* Preserve the original storage error. */
      }
      throw error;
    } finally {
      this.transactionOpen = false;
    }
  }
}
