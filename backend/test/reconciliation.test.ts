import { recentJobs, latestSnapshot } from './storage-queries';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { TestContext } from 'node:test';
import { RepositoryReconciler } from '../src/application/reconciliation';
import { CoverageService } from '../src/application/service';
import { JobRecord as Job } from '../src/domain/job';
import { Problem } from '../src/domain/errors';
import { SqliteStore } from '../src/infrastructure/sqlite';

const repo = 'org/bookings';
const main = (sha: string) => ({ sha, branch: 'main' });

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'reconciliation-'));
  const store = new SqliteStore(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.register({ id: repo, mode: 'github' });
  saveBaseline(store, repo);
  return store;
}
function finish(store: SqliteStore, job: Job, sha: string) {
  store.update(job, 'measuring');
  store.finishScan(job, {
    id: randomUUID(),
    repo: job.repo,
    ...main(sha),
    measuredAt: new Date().toISOString(),
    files: [],
  });
}
function saveBaseline(store: SqliteStore, id: string) {
  store.enqueue(id, 'scan');
  finish(store, store.claim(id)!, 'initial');
}

test('startup skips unscanned and fixture targets, verifies a missed close on unchanged HEAD, and shares status', async (t) => {
  const store = setup(t);
  store.register({ id: 'org/new', mode: 'github' });
  store.register({ id: 'fixture/parcel', mode: 'fixture' });
  saveBaseline(store, 'fixture/parcel');
  store.register({ id: 'org/pricing', mode: 'github' });
  saveBaseline(store, 'org/pricing');
  const pull = {
    baseBranch: 'main',
    headSha: 'original',
    target: 'src/cancellation.ts',
    url: 'https://github.com/org/bookings/pull/1',
  };
  store.replaceOpenPulls(repo, [pull]);
  const visited: string[] = [];
  const checked: string[] = [];
  const reconciler = new RepositoryReconciler(store, (id) => ({
    async head() {
      visited.push(id);
      assert.equal(store.readSync(id)?.phase, 'checking');
      return main('initial');
    },
    openPulls: async () => [],
    async inspectPull(url) {
      checked.push(url);
      return { state: 'closed', baseBranch: 'main', headSha: 'changed' };
    },
  }));
  assert.equal(await reconciler.tick(), true);
  assert.equal(await reconciler.tick(), true);
  assert.equal(await reconciler.tick(), false);
  assert.deepEqual(visited, [repo, 'org/pricing']);
  assert.deepEqual(checked, [pull.url]);
  assert.equal(store.filePulls(repo)[0]?.state, 'closed');
  assert.equal(store.filePulls(repo)[0]?.headSha, 'changed');
  const status = store.readStatus(repo, 80);
  assert.equal(status.sync?.phase, 'current');
  assert.equal(status.jobs.length, 1);
  assert.deepEqual(store.repositories().find((r) => r.id === repo)?.sync, status.sync);
  assert.equal(store.readSync('org/new'), null);
});

test('an update to a tracked PR invalidates in-flight lists and polling can confirm a restored head on unchanged main', async (t) => {
  const store = setup(t);
  const pull = {
    url: 'https://github.com/org/bookings/pull/1',
    target: 'src/cancellation.ts',
    jobId: 'previous',
    baseBranch: 'main',
    headSha: 'tested',
  };
  store.replaceOpenPulls(repo, [pull]);
  let observed = 'tested';
  let targetBranch = 'main';
  let inFlight = false;
  let time = 1000;
  const reconciler = new RepositoryReconciler(
    store,
    () => ({
      head: async () => main('initial'),
      openPulls: async () => {
        const fetched = { ...pull, headSha: observed, baseBranch: targetBranch };
        if (inFlight) {
          assert.equal(store.invalidatePullRevision(repo, 'delivery', pull.url), true);
          observed = 'changed';
          inFlight = false;
        }
        return [fetched];
      },
    }),
    { now: () => time, intervalMs: 5000 },
  );
  await reconciler.tick();
  time += 5000;
  inFlight = true;
  await reconciler.tick();
  assert.equal(store.filePulls(repo)[0]?.headSha, null);
  assert.equal(await reconciler.tick(), true);
  assert.equal(store.filePulls(repo)[0]?.headSha, 'changed');
  // Replaying the old delivery cannot invalidate a newer authoritative observation.
  assert.equal(store.invalidatePullRevision(repo, 'delivery', pull.url), true);
  assert.equal(store.filePulls(repo)[0]?.headSha, 'changed');
  assert.equal(await reconciler.tick(), false);
  observed = 'tested';
  time += 5000;
  await reconciler.tick();
  assert.equal(store.filePulls(repo)[0]?.headSha, 'tested');
  for (targetBranch of ['release', 'main']) {
    time += 5000;
    await reconciler.tick();
    const [tracked] = store.filePulls(repo);
    assert.ok(tracked);
    assert.equal(tracked.headSha, 'tested');
    assert.equal(tracked.baseBranch, targetBranch);
    assert.equal(tracked.url, pull.url);
  }
  assert.equal(latestSnapshot(store, repo)?.sha, 'initial');
  assert.equal(recentJobs(store, repo).length, 1);
});

test('a missed merge at restart and a later push during a running scan converge in queue order', async (t) => {
  const store = setup(t);
  const pull = {
    baseBranch: 'main',
    headSha: 'original',
    target: 'src/cancellation.ts',
    url: 'https://github.com/org/bookings/pull/1',
  };
  let time = 1000,
    sha = 'initial';
  const options = { now: () => time, intervalMs: 5000 };
  const remote = () => ({
    head: async () => main(sha),
    openPulls: async () => [],
    inspectPull: async () => ({ state: 'merged' as const, baseBranch: 'main', headSha: 'changed' }),
  });
  await new RepositoryReconciler(store, remote, options).tick();
  store.replaceOpenPulls(repo, [pull]);
  // The process was stopped while GitHub merged the PR. Check before the previous timer is due.
  time++;
  sha = 'merged';
  const restarted = new RepositoryReconciler(store, remote, options);
  await restarted.tick();
  assert.equal(store.readSync(repo)?.phase, 'pending');
  assert.equal(store.filePulls(repo)[0]?.state, 'merging');
  const service = new CoverageService(repo, 80, 'github', store);
  assert.throws(
    () => service.improve(latestSnapshot(store, repo)!.id, 'src/another.ts'),
    (error) =>
      error instanceof Problem &&
      error.code === 'conflict' &&
      /current revision/.test(error.message),
  );
  const first = store.claim(repo)!;
  assert.equal(first.id, store.readSync(repo)?.jobId);
  time += 5000;
  await restarted.tick();
  assert.equal(recentJobs(store, repo).length, 2);
  sha = 'next-push';
  time += 5000;
  await restarted.tick();
  assert.equal(recentJobs(store, repo).length, 3);
  assert.equal(store.claim(repo), undefined);
  finish(store, first, 'merged');
  assert.equal(store.filePulls(repo)[0]?.state, 'merged');
  assert.equal(store.readSync(repo)?.phase, 'pending');
  const latest = store.claim(repo)!;
  assert.equal(latest.id, store.readSync(repo)?.jobId);
  finish(store, latest, sha);
  assert.equal(store.readSync(repo)?.phase, 'current');
  assert.equal(latestSnapshot(store, repo)?.sha, sha);
  assert.equal(await restarted.tick(), false);
});

test('GitHub outage keeps its last good snapshot and retry deadline across restart, then catches up', async (t) => {
  const store = setup(t);
  let time = 1000,
    calls = 0,
    unavailable = false,
    sha = 'initial';
  const options = { now: () => time, intervalMs: 5000 };
  const remote = () => ({
    async head() {
      calls++;
      if (unavailable) throw new Problem('transient', 'GitHub request failed (HTTP 429)', 90000);
      return main(sha);
    },
  });
  const reconciler = new RepositoryReconciler(store, remote, options);
  await reconciler.tick();
  const healthy = store.readSync(repo)!;
  unavailable = true;
  time += 5000;
  await reconciler.tick();
  const stale = store.readSync(repo)!;
  assert.equal(stale.phase, 'retrying');
  assert.equal(stale.checkedAt, healthy.checkedAt);
  assert.equal(stale.nextCheckAt, new Date(90000).toISOString());
  assert.match(stale.reason!, /429/);
  assert.equal(latestSnapshot(store, repo)?.sha, 'initial');
  time++;
  unavailable = false;
  sha = 'changed-while-down';
  const restarted = new RepositoryReconciler(store, remote, options);
  assert.equal(await restarted.tick(), false);
  assert.equal(calls, 2);
  time = 90000;
  await restarted.tick();
  assert.equal(store.readSync(repo)?.phase, 'pending');
  finish(store, store.claim(repo)!, sha);
  assert.equal(store.readSync(repo)?.failures, 0);
  assert.equal(latestSnapshot(store, repo)?.sha, sha);
});

test('retries transient catch-up measurement failures and stops rerunning a broken suite on the same revision', async (t) => {
  const store = setup(t);
  let time = 1000,
    sha = 'broken';
  const reconciler = new RepositoryReconciler(store, () => ({ head: async () => main(sha) }), {
    now: () => time,
    intervalMs: 5000,
  });
  await reconciler.tick();
  store.update(store.claim(repo)!, 'failed', { reason: 'GitHub unavailable', retrySync: true });
  assert.equal(store.readSync(repo)?.phase, 'retrying');
  assert.equal(await reconciler.tick(), false);
  time += 5000;
  await reconciler.tick();
  const broken = store.claim(repo)!;
  store.update(broken, 'failed', { reason: 'Broken test suite' });
  time += 5000;
  await reconciler.tick();
  assert.equal(store.readSync(repo)?.phase, 'scan-failed');
  assert.equal(store.readSync(repo)?.jobId, broken.id);
  assert.equal(store.claim(repo), undefined);
  time += 5000;
  sha = 'fixed';
  await reconciler.tick();
  finish(store, store.claim(repo)!, sha);
  assert.equal(store.readSync(repo)?.phase, 'current');
});
