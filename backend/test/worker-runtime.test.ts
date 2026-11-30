import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { Problem } from '../src/domain/errors';
import { config } from '../src/infrastructure/config';
import { SqliteStore } from '../src/infrastructure/sqlite';
import { WorkerRuntime } from '../src/infrastructure/worker-runtime';
import type {
  PublicationAdapter as Publisher,
  SourceHost as Repository,
  Tree,
} from '../src/application/ports';

const first = 'org/first';
const other = 'org/other';
const token = 'test-credential';
const head = { sha: '0123456789abcdef0123456789abcdef01234567', branch: 'main' };
const tree = (repo: string) => new Map([['repo', Buffer.from(repo)]]);
const repository = (repo: string, check = async () => head): Repository & Publisher => ({
  head: check,
  checkout: async () => tree(repo),
  openPulls: async () => [],
  publish: async () => assert.fail('Scan does not publish'),
});
const measure = { files: [], passed: [] };

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'worker-runtime-'));
  const store = new SqliteStore(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, settings: config({ DATA_DIR: dir, WORKER_CONCURRENCY: '2' }) };
}

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 6000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, 'Worker state did not arrive');
    await delay(20);
  }
}

const generate = async () => assert.fail('Scan does not generate');
const connected = async () => ({ state: 'connected' as const, token });
const owner = (files: Tree) => files.get('repo')!.toString();

test('worker lanes overlap different repositories and prioritize due reconciliation over a queued job', async (t) => {
  const { store, settings } = setup(t);
  store.enqueue(first, 'scan');
  store.enqueue(other, 'scan');
  const stop = new AbortController();
  const bothRunning = new Set<string>();
  const initialGate = gate();
  const reconcileGate = gate();
  const checks = new Map<string, number>();
  const measures = new Map<string, number>();
  let reconciling = false;

  const runtime = new WorkerRuntime(
    settings,
    { check: connected, reject: () => assert.fail() },
    { generate },
    {
      repository: (repo) =>
        repository(repo, async () => {
          const count = (checks.get(repo) ?? 0) + 1;
          checks.set(repo, count);
          if (repo === first && count === 2) {
            assert.equal(bothRunning.has(first), false);
            reconciling = true;
            await reconcileGate.promise;
            reconciling = false;
          }
          return head;
        }),
      runner: () => ({
        async measure(files) {
          const repo = owner(files);
          assert.equal(bothRunning.has(repo), false);
          if (repo === first) assert.equal(reconciling, false);
          bothRunning.add(repo);
          measures.set(repo, (measures.get(repo) ?? 0) + 1);
          await initialGate.promise;
          bothRunning.delete(repo);
          return measure;
        },
      }),
    },
  );
  const run = runtime.run(stop.signal, () => {});
  try {
    await waitFor(() => bothRunning.size === 2);
    const followup = store.enqueue(first, 'scan', { force: true });
    initialGate.resolve();
    await waitFor(() => reconciling);
    assert.ok(store.db.prepare('SELECT repo FROM active_reconciliation WHERE repo=?').get(first));
    assert.equal(store.get(followup.id)?.stage, 'queued');
    reconcileGate.resolve();
    await waitFor(() => store.get(followup.id)?.stage === 'scanned');
    assert.equal(measures.get(first), 2);
  } finally {
    stop.abort();
    initialGate.resolve();
    reconcileGate.resolve();
    await run;
  }
});

test('worker shutdown interrupts a measuring job and does not consume an attempt', async (t) => {
  const { store, settings } = setup(t);
  const queued = store.enqueue(first, 'scan');
  const started = gate();
  const stop = new AbortController();
  const runtime = new WorkerRuntime(
    settings,
    { check: connected, reject: () => assert.fail() },
    { generate },
    {
      repository: (repo) => repository(repo),
      runner: () => ({
        async measure(_tree, _placement, signal) {
          started.resolve();
          await delay(30_000, undefined, { signal });
          return measure;
        },
      }),
    },
  );
  const run = runtime.run(stop.signal, () => {});
  try {
    await Promise.race([
      started.promise,
      delay(6000, undefined, { ref: false }).then(() => assert.fail('Scan did not start')),
    ]);
    stop.abort();
    await Promise.race([
      run,
      delay(4000, undefined, { ref: false }).then(() => assert.fail('Worker did not stop')),
    ]);
    assert.equal(store.get(queued.id)?.stage, 'queued');
    assert.equal(store.get(queued.id)?.attempts, 0);
  } finally {
    stop.abort();
    await run;
  }
});

test('a GitHub auth error defers its job and pauses new claims while a sibling job finishes', async (t) => {
  const { store, settings } = setup(t);
  const success = store.enqueue(first, 'scan');
  const auth = store.enqueue(other, 'scan');
  const measureGate = gate();
  const stop = new AbortController();
  const rejected: string[] = [];
  const runtime = new WorkerRuntime(
    settings,
    {
      check: connected,
      reject: (credential) => rejected.push(credential!),
    },
    { generate },
    {
      repository: (repo) =>
        repository(repo, async () => {
          if (repo === other) throw new Problem('github-auth', 'Test connection expired.');
          return head;
        }),
      runner: () => ({
        measure: async () => {
          await measureGate.promise;
          return measure;
        },
      }),
    },
  );
  const run = runtime.run(stop.signal, () => {});
  try {
    await waitFor(() => store.githubConnection() === 'sign-in-required');
    assert.deepEqual(rejected, [token]);
    assert.equal(store.get(auth.id)?.stage, 'queued');
    assert.equal(store.get(auth.id)?.attempts, 0);
    const third = store.enqueue('org/third', 'scan');
    measureGate.resolve();
    await waitFor(() => store.get(success.id)?.stage === 'scanned');
    assert.equal(store.get(third.id)?.attempts, 0);
  } finally {
    stop.abort();
    measureGate.resolve();
    await run;
  }
});
