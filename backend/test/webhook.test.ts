import { recentJobs, latestSnapshot } from './storage-queries';
import { temporaryDatabaseError } from '../src/infrastructure/sqlite-errors';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { SqliteStore } from '../src/infrastructure/sqlite';
import { RepositoryDirectory } from '../src/application/repositories';
import { Worker } from '../src/application/worker';
import { createWebhookReceiver } from '../src/presentation/webhook';

const webhookSecret = 'local-test-secret';

function sendWebhook(root: string) {
  return (
    payload: unknown,
    delivery: string = randomUUID(),
    key = webhookSecret,
    event = 'pull_request',
  ) => {
    const body = JSON.stringify(payload, null, 2);
    return fetch(root + '/webhooks/github', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': event,
        'X-GitHub-Delivery': delivery,
        'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', key).update(body).digest('hex'),
      },
      body,
    });
  };
}

function deferredSignal() {
  let signal!: () => void;
  const promise = new Promise<void>((resolve) => {
    signal = resolve;
  });
  return { promise, signal };
}

test('signed merge deliveries coalesce durably and schedule a follow-up to an in-flight scan', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-deliveries-'));
  const store = new SqliteStore(dir);
  const directory = new RepositoryDirectory(store, 80);
  directory.add('Demo/Parcel');
  const failures: unknown[] = [];
  const receiver = await createWebhookReceiver(
    directory,
    webhookSecret,
    { isTemporary: temporaryDatabaseError, unavailable() {} },
    {
      log(_level, event, _fields, error) {
        if (event === 'webhook.request_failed') failures.push(error);
      },
    },
  );
  try {
    await receiver.listen(0, '127.0.0.1');
    const root = await receiver.getUrl();
    const payload = {
      action: 'closed',
      number: 9,
      pull_request: { merged: true, base: { ref: 'main' } },
      repository: { full_name: 'demo/parcel', default_branch: 'main' },
    };
    const send = sendWebhook(root);
    assert.equal((await fetch(root + '/repositories')).status, 404);
    assert.equal((await send(payload, randomUUID(), 'wrong')).status, 403);
    // Fastify may close the wire connection while the client is still sending an oversized body.
    const oversized = await receiver.inject({
      method: 'POST',
      url: '/webhooks/github',
      payload: { padding: 'x'.repeat(2 * 1024 * 1024) },
    });
    assert.equal(oversized.statusCode, 413);
    assert.equal(oversized.json().code, 'http_413');
    assert.equal(
      (
        await fetch(root + '/webhooks/github', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
          body: '{}',
        })
      ).status,
      415,
    );
    assert.deepEqual(await (await send({}, randomUUID(), undefined, 'ping')).json(), {
      status: 'ready',
    });
    for (const ignored of [
      { ...payload, action: 'opened' },
      { ...payload, pull_request: { merged: false, base: { ref: 'main' } } },
      { ...payload, pull_request: { merged: true, base: { ref: 'other' } } },
      { ...payload, repository: { full_name: 'demo/other', default_branch: 'main' } },
    ])
      assert.deepEqual(await (await send(ignored)).json(), { status: 'ignored' });
    assert.equal(recentJobs(store, 'Demo/Parcel').length, 1);
    const running = directory.service('Demo/Parcel').scan();
    assert.equal(store.claim('Demo/Parcel')?.id, running.id);
    const delivery = randomUUID();
    const competingWriter = new DatabaseSync(join(dir, 'coverage.sqlite'));
    try {
      competingWriter.exec('BEGIN IMMEDIATE');
      const unavailable = await send(payload, delivery);
      assert.equal(unavailable.status, 503);
      assert.equal(unavailable.headers.get('Retry-After'), '2');
      assert.equal((await unavailable.json()).code, 'storage_unavailable');
      assert.ok(failures.some((error) => error instanceof Error && error.stack));
      assert.equal(recentJobs(store, 'Demo/Parcel').length, 1);
    } finally {
      competingWriter.close();
    }
    const result = await send(payload, delivery);
    assert.equal(result.status, 202);
    const { jobId } = await result.json();
    assert.ok(jobId);
    assert.notEqual(jobId, running.id);
    assert.equal((await (await send({ ...payload, number: 10 })).json()).jobId, jobId);
    assert.equal(store.claim('Demo/Parcel'), undefined);
    const peer = new SqliteStore(dir);
    try {
      assert.equal(
        peer.receivePullClosure(
          'Demo/Parcel',
          delivery,
          'https://github.com/demo/parcel/pull/9',
          true,
        ),
        jobId,
      );
    } finally {
      peer.db.close();
    }
    store.update(store.get(running.id)!, 'failed', { reason: 'test interruption' });
    assert.equal(store.claim('Demo/Parcel')?.id, jobId);
    assert.equal((await (await send(payload, delivery)).json()).jobId, jobId);
    assert.equal(recentJobs(store, 'Demo/Parcel').length, 2);
    const url = 'https://github.com/demo/parcel/pull/9';
    const synchronize = {
      ...payload,
      action: 'synchronize',
      pull_request: { merged: false, base: { ref: 'main' }, head: { sha: 'out-of-order' } },
    };
    store.replaceOpenPulls('Demo/Parcel', [
      { target: 'src/postage.ts', url, baseBranch: 'main', headSha: 'tested' },
    ]);
    assert.deepEqual(await (await send(synchronize)).json(), { status: 'checking' });
    assert.equal(store.openPulls('Demo/Parcel')[0]?.headSha, null);
    store.replaceOpenPulls('Demo/Parcel', [
      { target: 'src/postage.ts', url, baseBranch: 'main', headSha: 'tested' },
    ]);
    const edited = { ...synchronize, action: 'edited' };
    assert.deepEqual(await (await send(edited)).json(), { status: 'ignored' });
    assert.deepEqual(
      await (
        await send({
          ...edited,
          changes: { base: { ref: { from: 'main' } } },
        })
      ).json(),
      { status: 'checking' },
    );
    assert.equal(store.openPulls('Demo/Parcel')[0]?.baseBranch, null);
    assert.equal(recentJobs(store, 'Demo/Parcel').length, 2);
    const close = await send({
      ...payload,
      pull_request: { merged: false, base: { ref: 'main' }, head: { sha: 'closed-head' } },
    });
    assert.ok((await close.json()).jobId);
    assert.equal(store.filePulls('Demo/Parcel')[0]?.headSha, 'closed-head');
  } finally {
    await receiver.close();
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('one follow-up scan measures the latest HEAD after 100 merges during a pinned scan', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-merge-burst-'));
  const store = new SqliteStore(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const repo = 'demo/parcel';
  const path = 'src/postage.ts';
  const mergeCount = 100;
  const revision = (number: number) => number.toString(16).padStart(40, '0');
  const originalHead = revision(0);
  const checkedOut: string[] = [];
  const measured: string[] = [];
  let head = originalHead;
  const startedMeasurement = deferredSignal();
  const releaseMeasurement = deferredSignal();
  const directory = new RepositoryDirectory(store, 80);
  directory.add(repo);
  const service = directory.service(repo);
  const initialJob = service.scan();
  const worker = new Worker(
    { store: store, repo: service.repo, threshold: service.threshold },
    {
      head: async () => ({ sha: head, branch: 'main' }),
      async checkout(sha) {
        checkedOut.push(sha);
        return new Map([[path, Buffer.from(sha)]]);
      },
    },
    {
      async measure(tree) {
        const sha = tree.get(path)!.toString();
        measured.push(sha);
        if (measured.length === 1) {
          startedMeasurement.signal();
          await releaseMeasurement.promise;
        }
        const covered = Number.parseInt(sha, 16);
        return {
          files: [
            {
              path,
              lines: { covered, total: mergeCount },
              uncovered: Array.from(
                { length: mergeCount - covered },
                (_, index) => covered + index + 1,
              ),
            },
          ],
          passed: [],
        };
      },
    },
    {
      async generate() {
        assert.fail('A scan does not generate tests');
      },
    },
    {
      async publish() {
        assert.fail('A scan does not publish a PR');
      },
    },
  );
  const receiver = await createWebhookReceiver(directory, webhookSecret, {
    isTemporary: temporaryDatabaseError,
    unavailable() {},
  });
  let inFlight: Promise<boolean> | undefined;
  try {
    await receiver.listen(0, '127.0.0.1');
    const send = sendWebhook(await receiver.getUrl());
    inFlight = worker.tick();
    // Deliver the burst only after the worker reaches the runner with a pinned checkout.
    await Promise.race([
      startedMeasurement.promise,
      inFlight.then(() => assert.fail('The initial scan finished before reaching measurement')),
    ]);
    assert.equal(store.get(initialJob.id)?.stage, 'measuring');
    assert.deepEqual(checkedOut, [originalHead]);

    const refreshIds = new Set<string>();
    const deliverMerge = async (number: number) => {
      const response = await send(
        {
          action: 'closed',
          number,
          pull_request: { merged: true, merge_commit_sha: revision(number), base: { ref: 'main' } },
          repository: { full_name: repo, default_branch: 'main' },
        },
        'merge-' + number,
      );
      assert.equal(response.status, 202);
      const { jobId } = await response.json();
      assert.ok(typeof jobId === 'string' && jobId);
      refreshIds.add(jobId);
    };
    for (let number = 1; number <= mergeCount; number++) {
      head = revision(number);
      if (number !== mergeCount - 1) await deliverMerge(number);
    }
    // Deliver an older merge last so the follow-up must read current HEAD.
    await deliverMerge(mergeCount - 1);
    assert.equal(refreshIds.size, 1);
    const [refreshId] = refreshIds;
    assert.ok(refreshId);
    assert.notEqual(refreshId, initialJob.id);
    assert.equal(store.get(refreshId)?.stage, 'queued');
    assert.equal(recentJobs(store, repo).length, 2);

    releaseMeasurement.signal();
    assert.equal(await inFlight, true);
    assert.equal(store.latestScan(repo)?.sha, originalHead);
    assert.equal(await worker.tick(), true);
    assert.equal(store.get(refreshId)?.stage, 'scanned');
    assert.equal(store.latestScan(repo)?.sha, head);
    assert.deepEqual(latestSnapshot(store, repo)?.files[0]?.lines, {
      covered: mergeCount,
      total: mergeCount,
    });
    assert.deepEqual(checkedOut, [originalHead, head]);
    assert.deepEqual(measured, [originalHead, head]);
    assert.equal(await worker.tick(), false);
  } finally {
    releaseMeasurement.signal();
    await inFlight?.catch(() => {});
    await receiver.close();
  }
});

test('a tracked merge retains its verified proposal until the post-merge scan completes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-pull-state-'));
  let store = new SqliteStore(dir);
  const repo = 'demo/bookings';
  const target = 'src/cancellation.ts';
  const capacity = 'src/capacity.ts';
  const url = 'https://github.com/demo/bookings/pull/7';
  const branch = 'main';
  const before = { path: target, lines: { covered: 0, total: 4 }, uncovered: [1, 2, 3, 4] };
  const after = { ...before, lines: { covered: 3, total: 4 }, uncovered: [4] };
  const other = { path: capacity, lines: { covered: 4, total: 6 }, uncovered: [5, 6] };
  const metadata = (sha: string) => ({
    id: randomUUID(),
    repo,
    branch,
    sha,
    measuredAt: new Date().toISOString(),
  });
  const service = () => new RepositoryDirectory(store, 80).service(repo);
  try {
    store.register({ id: repo, mode: 'github' });
    service().scan();
    const initial = store.claim(repo)!;
    store.update(initial, 'measuring');
    store.finishScan(initial, { ...metadata('base'), files: [before, other] });
    const submitted = service().improve(service().status().scan!.id, target);
    const work = store.claim(repo)!;
    store.update(work, 'measuring');
    store.update(work, 'generating');
    store.update(work, 'verifying');
    store.update(work, 'publishing', {
      artifact: {
        before,
        after,
        branch,
        sha: 'base',
        path: 'src/cancellation.test.ts',
        content: 'test',
        threshold: 80,
      },
    });
    store.saveVerifiedHead(work, 'tested');
    store.finishPublication(
      work,
      { url, state: 'open', baseBranch: 'main', headSha: 'tested' },
      store.pullRevision(repo),
    );
    store.replaceOpenPulls(repo, [
      { target, url, jobId: work.id, baseBranch: 'main', headSha: 'tested' },
      {
        target: capacity,
        baseBranch: 'main',
        headSha: null,
        url: 'https://github.com/demo/bookings/pull/8',
      },
    ]);
    // Push the improvement off the activity page. The file must keep its evidence.
    for (let i = 0; i < 101; i++) {
      store.enqueue(repo, 'scan');
      store.update(store.claim(repo)!, 'failed', { reason: 'older scan' });
    }
    assert.ok(
      !service()
        .activity({ scope: 'jobs' })
        .entries.some((job) => job.id === submitted.id),
    );
    const file = () =>
      service()
        .status()
        .scan!.files.find((f) => f.path === target)!;
    assert.deepEqual(file().pull, {
      target,
      url,
      state: 'open',
      baseSha: 'base',
      baseBranch: 'main',
      headSha: 'tested',
      verifiedBaseBranch: 'main',
      verifiedHeadSha: 'tested',
      before: before.lines,
      after: after.lines,
    });

    // Another open PR can reuse this job's head. Preserve the URL tied to its publication.
    const owned = store.openPulls(repo);
    store.replaceOpenPulls(repo, [
      ...owned,
      { target, url: url + '0', jobId: work.id, baseBranch: 'release', headSha: 'tested' },
    ]);
    assert.equal(file().pull?.url, url);
    store.replaceOpenPulls(repo, owned);

    service().scan();
    const oldScan = store.claim(repo)!;
    store.update(oldScan, 'measuring');
    const revision = store.pullRevision(repo);
    const staleResponse = store.openPulls(repo);
    const scanId = store.receivePullClosure(
      repo,
      'delivery-7',
      url,
      true,
      undefined,
      'tested',
      'main',
    )!;
    store.replaceOpenPulls(repo, staleResponse, revision);
    assert.equal(file().pull?.state, 'merging');
    assert.equal(file().openPullUrl, null);
    assert.deepEqual(file().lines, before.lines);
    assert.deepEqual(file().pull?.after, after.lines);
    assert.throws(() => service().improve(service().status().scan!.id, target), /merged/);
    store.finishScan(oldScan, { ...metadata('base'), files: [before, other] });
    assert.equal(file().pull?.state, 'merging');
    store.db.close();
    store = new SqliteStore(dir);
    assert.equal(store.get(submitted.id)?.pullState, 'merging');
    assert.equal(store.receivePullClosure(repo, 'delivery-7', url, true), scanId);
    const scan = store.claim(repo)!;
    assert.equal(scan.id, scanId);
    store.update(scan, 'failed', { reason: 'temporary scan failure' });
    assert.equal(file().pull?.state, 'merging');
    service().scan();
    const retry = store.claim(repo)!;
    store.update(retry, 'measuring');
    // Actual coverage can differ from the proposal. The snapshot supplies final counts.
    const measured = { ...after, lines: { covered: 4, total: 4 }, uncovered: [] };
    store.finishScan(retry, { ...metadata('merged-head'), files: [measured, other] });
    assert.equal(file().pull?.state, 'merged');
    assert.deepEqual(file().lines, measured.lines);
    assert.equal(store.get(work.id)?.pullState, 'merged');
    assert.equal(
      service()
        .status()
        .scan!.files.find((f) => f.path === capacity)!.pull?.state,
      'open',
    );
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('closing while publication is in flight keeps the final state and never adds proposed coverage', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-publish-close-'));
  const store = new SqliteStore(dir);
  const repo = 'demo/bookings';
  const target = 'src/cancellation.ts';
  const url = 'https://github.com/demo/bookings/pull/3';
  try {
    store.register({ id: repo, mode: 'github' });
    store.enqueue(repo, 'improvement', { target });
    const job = store.claim(repo)!;
    const before = { path: target, lines: { covered: 1, total: 4 }, uncovered: [2, 3, 4] };
    store.update(job, 'measuring');
    store.update(job, 'generating');
    store.update(job, 'verifying');
    store.update(job, 'publishing', {
      artifact: {
        before,
        after: { ...before, lines: { covered: 3, total: 4 } },
        branch: 'main',
        sha: 'base',
        path: 'src/cancellation.test.ts',
        content: 'test',
        threshold: 80,
      },
    });
    store.saveVerifiedHead(job, 'tested');
    const revision = store.pullRevision(repo);
    const refresh = store.receivePullClosure(
      repo,
      'close-3',
      url,
      false,
      job.id,
      'changed-before-close',
    );
    assert.ok(refresh);
    store.finishPublication(
      job,
      { url, state: 'open', baseBranch: 'main', headSha: 'tested' },
      revision,
    );
    assert.equal(store.get(job.id)?.headSha, 'changed-before-close');
    assert.equal(store.get(job.id)?.stage, 'failed');
    assert.match(store.get(job.id)!.reason!, /head differs/);
    assert.equal(store.get(job.id)?.pullState, 'closed');
    assert.equal(store.openPulls(repo).length, 0);
    assert.equal(store.receivePullClosure(repo, 'close-3', url, false, job.id), refresh);
    // A later authoritative GitHub list confirms the operator reopened the PR.
    store.replaceOpenPulls(
      repo,
      [{ target, url, jobId: job.id, baseBranch: 'main', headSha: 'tested' }],
      store.pullRevision(repo),
    );
    assert.equal(store.get(job.id)?.pullState, 'open');
    // Discover a subsequent merge during an ordinary scan if the webhook was unavailable.
    const jobScanning = store.claim(repo)!;
    assert.equal(jobScanning.id, refresh);
    store.recordPullInspection(
      repo,
      url,
      { state: 'merged', baseBranch: 'main', headSha: 'different' },
      store.pullRevision(repo),
      jobScanning.id,
    );
    assert.equal(store.get(job.id)?.pullState, 'merging');
    store.update(jobScanning, 'measuring');
    store.finishScan(jobScanning, {
      id: randomUUID(),
      repo,
      branch: 'main',
      sha: 'new',
      measuredAt: new Date().toISOString(),
      files: [before],
    });
    assert.equal(store.get(job.id)?.pullState, 'merged');
    assert.equal(store.get(job.id)?.verifiedHeadSha, 'tested');
    assert.equal(store.get(job.id)?.headSha, 'different');
    assert.deepEqual(latestSnapshot(store, repo)!.files[0]?.lines, before.lines);
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
