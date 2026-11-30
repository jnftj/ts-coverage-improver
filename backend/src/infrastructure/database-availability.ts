import { setTimeout as delay } from 'node:timers/promises';
import { operationalLog } from './operational-log';
import { SqliteStore } from './sqlite';
import { sqliteCode, temporaryDatabaseError } from './sqlite-errors';

/** Keep the original file identity across connection failures for this process. */
export class DatabaseConnection {
  private store?: SqliteStore;
  private identity?: string;
  constructor(
    private readonly dir: string,
    private readonly requireExisting = false,
    private readonly worker = false,
  ) {}

  open() {
    if (!this.store) {
      this.store = new SqliteStore(this.dir, this.identity, this.requireExisting, {
        worker: this.worker,
      });
      this.identity = this.store.identity;
    } else if (!this.worker) this.store.checkIdentity();
    return this.store;
  }
  unavailable(error: unknown) {
    const primary = (sqliteCode(error) ?? 0) & 255;
    // WAL readers can still use this connection while another client holds the write lock.
    if (primary !== 5 && primary !== 6) this.close();
  }
  close() {
    this.store?.close();
    this.store = undefined;
  }
}

export async function withWorkerDatabase(
  dir: string,
  signal: AbortSignal,
  run: (store: SqliteStore) => Promise<void>,
  requireExisting = false,
) {
  const storage = new DatabaseConnection(dir, requireExisting, true);
  let recovering = false;
  let retryDelay = 500;
  let reported = false;
  while (!signal.aborted) {
    let unlock: (() => void) | undefined;
    try {
      const store = storage.open();
      unlock = store.lockWorker(recovering);
      if (reported) operationalLog.log('info', 'worker.database_available');
      reported = false;
      retryDelay = 500;
      await run(store);
      return;
    } catch (error) {
      if (!temporaryDatabaseError(error)) throw error;
      recovering ||= !!unlock;
      if (!reported) operationalLog.log('warn', 'worker.database_unavailable', undefined, error);
      reported = true;
    } finally {
      unlock?.();
      storage.close();
    }
    await delay(retryDelay, undefined, { signal }).catch((error) => {
      if (!signal.aborted) throw error;
    });
    retryDelay = Math.min(10_000, retryDelay * 2);
  }
}
