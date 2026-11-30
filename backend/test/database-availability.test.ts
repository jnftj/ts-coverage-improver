import { recentJobs } from './storage-queries';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net, { AddressInfo } from 'node:net';
import { RepositoryDirectory } from '../src/application/repositories';
import {
  DatabaseConnection,
  withWorkerDatabase,
} from '../src/infrastructure/database-availability';
import { createApi } from '../src/presentation/http';
import { temporaryDatabaseError } from '../src/infrastructure/sqlite-errors';

test('dashboard serves 503 during a missing volume, retains data and refuses an empty replacement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'volume-recovery-'));
  const data = join(root, 'mounted');
  const storage = new DatabaseConnection(data);
  const app = await createApi(() => new RepositoryDirectory(storage.open(), 80), undefined, {
    isTemporary: temporaryDatabaseError,
    unavailable: (error) => storage.unavailable(error),
  });
  try {
    const store = storage.open();
    store.register({ id: 'org/demo', mode: 'github' });
    const job = store.enqueue('org/demo', 'scan');
    await app.listen(0, '127.0.0.1');
    const url = (await app.getUrl()) + '/api/jobs/' + job.id;
    assert.equal((await fetch(url)).status, 200);
    renameSync(data, join(root, 'offline'));
    const unavailable = await fetch(url);
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get('Retry-After'), '2');
    assert.equal((await unavailable.json()).code, 'storage_unavailable');
    assert.equal(existsSync(data), false);
    mkdirSync(data);
    assert.equal((await fetch(url)).status, 503);
    assert.equal(existsSync(join(data, 'coverage.sqlite')), false);
    // A different, valid SQLite file must not serve this process as the lost database.
    const replacement = new DatabaseConnection(data);
    replacement.open();
    replacement.close();
    assert.equal((await fetch(url)).status, 503);
    rmSync(data, { recursive: true });
    renameSync(join(root, 'offline'), data);
    const recovered = await fetch(url);
    assert.equal(recovered.status, 200);
    assert.equal((await recovered.json()).id, job.id);
  } finally {
    await app.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('API retries an unavailable initial database, then returns bounded write contention without acknowledging a command', async () => {
  const root = mkdtempSync(join(tmpdir(), 'busy-recovery-'));
  const filename = join(root, 'coverage.sqlite');
  mkdirSync(filename);
  const storage = new DatabaseConnection(root);
  const app = await createApi(() => new RepositoryDirectory(storage.open(), 80), undefined, {
    isTemporary: temporaryDatabaseError,
    unavailable: (error) => storage.unavailable(error),
  });
  let writer: DatabaseSync | undefined;
  try {
    await app.listen(0, '127.0.0.1');
    const url = (await app.getUrl()) + '/api/repositories';
    assert.equal((await fetch(url)).status, 503);
    rmSync(filename, { recursive: true });
    assert.deepEqual(await (await fetch(url)).json(), []);
    storage.open().register({ id: 'org/demo', mode: 'github' });
    writer = new DatabaseSync(filename);
    writer.exec('BEGIN IMMEDIATE');
    const enqueue = () => fetch(url + '/org%2Fdemo/scans', { method: 'POST' });
    assert.equal((await enqueue()).status, 503);
    assert.equal(recentJobs(storage.open(), 'org/demo').length, 0);
    assert.equal((await fetch(url)).status, 200);
    writer.exec('ROLLBACK');
    assert.equal((await enqueue()).status, 202);
    assert.equal(recentJobs(storage.open(), 'org/demo').length, 1);
  } finally {
    writer?.close();
    await app.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('worker resumes the same interrupted claim without consuming its retry budget', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-storage-recovery-'));
  const initial = new DatabaseConnection(root);
  const job = initial.open().enqueue('org/demo', 'scan');
  initial.open().db.prepare('UPDATE jobs SET attempts=2 WHERE id=?').run(job.id);
  initial.close();
  const writer = new DatabaseSync(join(root, 'coverage.sqlite'));
  let runs = 0;
  try {
    await withWorkerDatabase(root, AbortSignal.timeout(5000), async (store) => {
      runs++;
      const claim = store.claim(job.repo);
      assert.equal(claim?.id, job.id);
      assert.equal(claim.attempts, 3);
      if (runs === 1) {
        store.db.exec('PRAGMA busy_timeout=20');
        writer.exec('BEGIN IMMEDIATE');
        setTimeout(() => writer.exec('ROLLBACK'), 20);
        store.update(claim, 'measuring');
        assert.fail('Expected the competing writer to block the update');
      }
      store.update(claim, 'measuring');
      store.update(claim, 'failed', { reason: 'Completed test' });
    });
    assert.equal(runs, 2);
  } finally {
    writer.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('corruption and unsupported schema fail immediately and leave the original file intact', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fatal-database-'));
  const filename = join(root, 'coverage.sqlite');
  try {
    writeFileSync(filename, 'This file is not an SQLite database');
    await assert.rejects(
      withWorkerDatabase(root, new AbortController().signal, async () => {}),
      (error) => !temporaryDatabaseError(error) && /not a database/.test(String(error)),
    );
    rmSync(filename);
    const storage = new DatabaseConnection(root);
    storage.open().db.exec('PRAGMA user_version=27');
    storage.close();
    assert.throws(() => storage.open(), /Unsupported SQLite schema/);
    const db = new DatabaseSync(filename);
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 27);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('strict cold startup keeps static UI available and restores both services when the data volume returns', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cold-volume-'));
  const offline = join(root, 'offline');
  const mounted = join(root, 'mounted');
  const seeded = new DatabaseConnection(offline);
  seeded.open().register({ id: 'org/demo', mode: 'github' });
  seeded.close();
  mkdirSync(join(root, 'frontend', 'dist'), { recursive: true });
  writeFileSync(join(root, 'frontend', 'dist', 'index.html'), 'Dashboard shell');
  const portReservation = net.createServer();
  portReservation.listen(0, '127.0.0.1');
  await once(portReservation, 'listening');
  const { port } = portReservation.address() as AddressInfo;
  await new Promise<void>((resolve) => portReservation.close(() => resolve()));
  const api = spawn(process.execPath, [join(__dirname, '../src/server.js')], {
    cwd: root,
    env: {
      MODE: 'github',
      DATA_DIR: mounted,
      PORT: String(port),
      REQUIRE_EXISTING_DATABASE: 'true',
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exit = once(api, 'exit');
  const stopWorker = new AbortController();
  let workerRecovered = false;
  const worker = withWorkerDatabase(
    mounted,
    stopWorker.signal,
    async (store) => {
      workerRecovered = true;
      assert.equal(store.repository('org/demo')?.id, 'org/demo');
    },
    true,
  );
  try {
    await once(api.stdout, 'data', { signal: AbortSignal.timeout(5000) });
    const base = 'http://127.0.0.1:' + port;
    assert.equal(await (await fetch(base)).text(), 'Dashboard shell');
    assert.equal((await fetch(base + '/api/repositories')).status, 503);
    assert.equal(existsSync(mounted), false);
    assert.equal(workerRecovered, false);
    renameSync(offline, mounted);
    assert.deepEqual(
      (await (await fetch(base + '/api/repositories')).json()).map(({ id }: { id: string }) => id),
      ['org/demo'],
    );
    await worker;
    assert.equal(workerRecovered, true);
  } finally {
    stopWorker.abort();
    api.kill('SIGTERM');
    await Promise.all([exit, worker]);
    rmSync(root, { recursive: true, force: true });
  }
});
