import { RepositoryDirectory } from '../src/application/repositories';
import { recentJobs, latestSnapshot } from './storage-queries';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { CoverageService } from '../src/application/service';
import { Snapshot } from '../src/domain/coverage';
import { isActiveStage, jobStages } from '../src/domain/job-stages';
import { SqliteStore } from '../src/infrastructure/sqlite';
import { schemaVersion } from '../src/infrastructure/sqlite-migrations';
import { RepositoryWorkers } from '../src/infrastructure/repository-workers';

test('a claimed retry clears the prior attempt output', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-retry-output-'));
  const store = new SqliteStore(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const queued = store.enqueue('org/retry', 'scan');
  const first = store.claim(queued.repo)!;
  store.retry(first, 'Jest failed', 0, 'Expected: { token: null }');
  assert.equal(store.get(queued.id)?.detail, 'Expected: { token: null }');
  store.db.prepare('UPDATE jobs SET available=0 WHERE id=?').run(queued.id);
  const second = store.claim(queued.repo)!;
  assert.equal(second.attempts, 2);
  assert.equal(store.get(queued.id)?.detail, undefined);
  assert.equal(second.detail, undefined);
});

test('two SQLite connections serialize distinct queued jobs for one repository', () => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-'));
  const first = new SqliteStore(dir),
    second = new SqliteStore(dir);
  try {
    const scan = first.enqueue('parcel', 'scan');
    const claimed = first.claim(scan.repo)!;
    const secondJob = second.enqueue(scan.repo, 'improvement', { target: 'src/zone.ts' });
    assert.notEqual(secondJob.id, claimed.id);
    assert.equal(second.claim(scan.repo), undefined);
    first.update(claimed, 'failed', { reason: 'test complete' });
    assert.equal(second.claim(scan.repo)!.id, secondJob.id);
  } finally {
    second.db.close();
    first.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('SQLite job indexes enforce the domain file and repository claims for every stage', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stage-indexes-'));
  const store = new SqliteStore(dir);
  try {
    store.register({ id: 'org/parcel', mode: 'github' });
    const insert = store.db.prepare(`
      INSERT INTO jobs(id,repo,kind,target,stage,createdAt,updatedAt)
      VALUES(?,'org/parcel',?,?,?,'now','now')
    `);
    for (const stage of jobStages) {
      insert.run('first', 'improvement', 'a.ts', stage);
      for (const kind of ['improvement', 'resolution']) {
        const queueSameFile = () => insert.run('second', kind, 'a.ts', 'queued');
        if (isActiveStage(stage)) assert.throws(queueSameFile, /UNIQUE constraint failed/, stage);
        else {
          assert.doesNotThrow(queueSameFile, stage);
          store.db.exec("DELETE FROM jobs WHERE id='second'");
        }
      }

      const runOtherFile = () => insert.run('third', 'resolution', 'b.ts', 'preparing');
      if (stage !== 'queued' && isActiveStage(stage))
        assert.throws(runOtherFile, /UNIQUE constraint failed/, stage);
      else assert.doesNotThrow(runOtherFile, stage);
      store.db.exec('DELETE FROM jobs');
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('snapshot and completion roll back together and distinct line values survive reopening', () => {
  const dir = mkdtempSync(join(tmpdir(), 'snapshots-'));
  let store = new SqliteStore(dir);
  try {
    const queued = store.enqueue('parcel', 'scan'),
      job = store.claim(queued.repo)!;
    store.update(job, 'measuring');
    const snapshot: Snapshot = {
      id: 'scan',
      repo: job.repo,
      sha: 'base',
      branch: 'main',
      measuredAt: job.updatedAt,
      files: [
        { path: 'a.ts', lines: null, uncovered: [] },
        { path: 'b.ts', lines: { covered: 0, total: 0 }, uncovered: [] },
        { path: 'c.ts', lines: null, uncovered: [], excludedBy: 'Jest coverage rules' },
        { path: 'd.ts', lines: null, uncovered: [], excludedBy: 'istanbul ignore file' },
        { path: 'e.ts', lines: { covered: 1, total: 2 }, uncovered: [2] },
      ],
    };
    const [firstFile] = snapshot.files;
    assert.ok(firstFile);
    assert.throws(
      () => store.finishScan(job, { ...snapshot, files: [firstFile, firstFile] }),
      /UNIQUE/,
    );
    assert.equal(latestSnapshot(store, job.repo), undefined);
    assert.equal(store.repositories()[0]?.snapshot, null);
    assert.equal(store.get(job.id)?.stage, 'measuring');
    store.finishScan(job, snapshot);
    store.db.close();
    store = new SqliteStore(dir);
    assert.deepEqual(latestSnapshot(store, job.repo), snapshot);
    assert.deepEqual(store.repositories()[0]?.snapshot, {
      files: 3,
      covered: 1,
      total: 2,
      belowTarget: 1,
    });
    const service = new CoverageService(job.repo, 80, 'fixture', store);
    assert.equal(store.repositories(50)[0]?.snapshot?.belowTarget, 0);
    assert.equal(store.repositories(51)[0]?.snapshot?.belowTarget, 1);
    service.setCoverageTarget(50);
    assert.equal(
      store.repositories(80)[0]?.snapshot?.belowTarget,
      service.status().summary?.belowTarget,
    );
    assert.equal(store.repositories(80)[0]?.snapshot?.belowTarget, 0);
    service.setCoverageTarget(80);
    const files = service.status().scan!.files;
    assert.deepEqual(
      files.filter((f) => f.eligible).map((f) => f.path),
      ['e.ts'],
    );
    assert.equal(files.find((f) => f.path === 'd.ts')?.excludedBy, 'istanbul ignore file');
    assert.throws(() => service.improve(snapshot.id, 'c.ts'), /measured file/);
    assert.equal(store.get(job.id)?.stage, 'scanned');
    assert.equal(service.activity({ scope: 'jobs' }).entries[0]?.scanUnchanged, undefined);
    for (const reason of ['Branch coverage is unavailable.', undefined]) {
      const queued = store.enqueue(job.repo, 'scan');
      const check = store.claim(job.repo)!;
      assert.equal(check.id, queued.id);
      store.update(check, 'measuring');
      store.finishScan(check, undefined, reason);
      assert.equal(
        service.activity({ scope: 'jobs' }).entries[0]?.scanUnchanged,
        reason ? undefined : true,
      );
    }
    assert.equal(store.db.prepare('PRAGMA foreign_keys').get()!.foreign_keys, 1);
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('repository registrations and queue order survive reopening, including case variants', () => {
  const dir = mkdtempSync(join(tmpdir(), 'repo-directory-'));
  let store = new SqliteStore(dir);
  try {
    const first = store.register({ id: 'Org/first', mode: 'github' });
    const second = store.register({ id: 'Org/second', mode: 'github' });
    assert.equal(store.register({ id: 'ORG/FIRST', mode: 'github' }).id, first.id);
    const a = store.enqueue(first.id, 'scan'),
      b = store.enqueue(second.id, 'scan');
    store.db.close();
    store = new SqliteStore(dir);
    assert.deepEqual(
      store.repositories().map((r) => r.id),
      [first.id, second.id],
    );
    assert.equal(store.nextRepository()?.id, first.id);
    const running = store.claim(first.id)!;
    store.retry(running, 'Try again', Date.now() + 60000);
    assert.equal(store.nextRepository()?.id, second.id);
    assert.equal(store.claim(second.id)?.id, b.id);
    assert.deepEqual(
      recentJobs(store, first.id).map((j) => j.id),
      [a.id],
    );
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('test guidance is stored per repository and its contents follow the fingerprint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-guidance-'));
  let store = new SqliteStore(dir);
  try {
    const first = store.register({ id: 'org/first', mode: 'github' });
    const second = store.register({ id: 'org/second', mode: 'github' });
    const guidance = { path: 'AGENTS.md', text: 'Use focused Jest assertions.' };
    const populated = { fingerprint: 'initial', documents: [guidance] };
    const empty = { fingerprint: 'empty', documents: [] };
    assert.equal(store.testGuidance(first.id), undefined);
    store.saveTestGuidance(first.id, 'sha-1', populated);
    store.saveTestGuidance(second.id, 'sha-2', empty);
    const { changes } = store.db.prepare('SELECT total_changes() AS changes').get()!;
    store.saveTestGuidance(first.id, 'sha-1', populated);
    assert.equal(store.db.prepare('SELECT total_changes() AS changes').get()!.changes, changes);
    const stored = store.db.prepare('SELECT documents FROM repository_test_guidance WHERE repo=?');
    const { documents } = stored.get(first.id)!;
    store.saveTestGuidance(first.id, 'sha-3', {
      fingerprint: populated.fingerprint,
      documents: [{ text: guidance.text, path: guidance.path }],
    });
    assert.equal(stored.get(first.id)!.documents, documents);

    store.close();
    store = new SqliteStore(dir);
    assert.deepEqual(store.testGuidance(first.id), { sha: 'sha-3', ...populated });
    assert.deepEqual(store.testGuidance(second.id), { sha: 'sha-2', ...empty });
    store.saveTestGuidance(first.id, 'sha-4', empty);
    assert.deepEqual(store.testGuidance(first.id), { sha: 'sha-4', ...empty });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// These migration fixtures start with the current schema and remove later additions.
const dropDryRun = `
  ALTER TABLE jobs DROP COLUMN scanUnchanged;
  DROP TABLE repository_seeds;
  ALTER TABLE repositories DROP COLUMN removing;
  ALTER TABLE scans DROP COLUMN baseline;
  ALTER TABLE jobs DROP COLUMN cancelRequested;
  DROP TABLE active_reconciliation;
  ALTER TABLE jobs DROP COLUMN dryRun;
  ALTER TABLE jobs ADD COLUMN requestedBy TEXT;
  CREATE TABLE dashboard_sessions (
    tokenHash TEXT PRIMARY KEY, username TEXT NOT NULL, accountVersion TEXT NOT NULL, expires INTEGER NOT NULL
  );
  CREATE INDEX dashboard_sessions_expiry ON dashboard_sessions(expires);
`;
const dropJobControlsAndRetention = `
  ${dropDryRun}
  DROP INDEX files_measured_path;
  DROP INDEX files_unmeasured;
  DROP INDEX jobs_by_scan;
  DROP INDEX webhook_delivery_age;
  ALTER TABLE jobs DROP COLUMN force;
  ALTER TABLE jobs DROP COLUMN detail;
  ALTER TABLE jobs DROP COLUMN repairRounds;
  ALTER TABLE webhook_deliveries DROP COLUMN receivedAt;
`;

test('guidance migration queues one refresh for existing GitHub snapshots without a queued scan', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guidance-migration-'));
  let store = new SqliteStore(dir);
  try {
    store.db.exec(`
      DROP TABLE repository_test_guidance;
      ${dropJobControlsAndRetention}
      PRAGMA user_version=15;
      INSERT INTO repositories(id,mode) VALUES
        ('org/demo','github'),('org/queued','github'),('org/running','github'),
        ('org/unscanned','github'),('fixture/other','fixture');
      INSERT INTO scans(id,repo,sha,branch,measuredAt)
        SELECT id,id,'sha','main','2026-11-01' FROM repositories WHERE id<>'org/unscanned';
      INSERT INTO jobs(id,repo,kind,stage,createdAt,updatedAt) VALUES
        ('scan-old','org/demo','scan','scanned','2026-11-01','2026-11-01'),
        ('scan-queued','org/queued','scan','queued','2026-11-01','2026-11-01'),
        ('scan-running','org/running','scan','measuring','2026-11-01','2026-11-01');
    `);
    for (let reopen = 0; reopen < 2; reopen++) {
      store.close();
      store = new SqliteStore(dir);
      const queuedScans = recentJobs(store, 'org/demo').filter(
        (job) => job.kind === 'scan' && job.stage === 'queued',
      );
      assert.equal(queuedScans.length, 1);
      assert.deepEqual(
        recentJobs(store, 'org/queued').map(({ id }) => id),
        ['scan-queued'],
      );
      assert.deepEqual(
        recentJobs(store, 'org/running').map(({ stage }) => stage),
        ['queued', 'measuring'],
      );
      assert.equal(recentJobs(store, 'org/unscanned').length, 0);
      assert.equal(recentJobs(store, 'fixture/other').length, 0);
      assert.equal(store.testGuidance('org/demo'), undefined);
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Markdown discovery upgrade refreshes an already cached revision once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'markdown-guidance-upgrade-'));
  let store = new SqliteStore(dir);
  try {
    const repo = 'org/demo';
    store.db.exec(`
      ${dropJobControlsAndRetention}
      PRAGMA user_version=16;
      INSERT INTO repositories(id,mode) VALUES ('org/demo','github');
      INSERT INTO scans(id,repo,sha,branch,measuredAt,branchMeasured)
        VALUES ('snapshot','org/demo','same-head','main','2026-11-01',1);
    `);
    store.saveTestGuidance(repo, 'same-head', { fingerprint: 'old', documents: [] });
    for (let reopen = 0; reopen < 2; reopen++) {
      store.close();
      store = new SqliteStore(dir);
      assert.equal(store.latestScan(repo)?.sha, 'same-head');
      assert.equal(store.testGuidance(repo)?.sha, '');
      assert.deepEqual(
        recentJobs(store, repo).map(({ kind, stage }) => [kind, stage]),
        [['scan', 'queued']],
      );
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('opening a populated v4 database preserves its snapshot and job and migrates once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-v4-'));
  let store = new SqliteStore(dir);
  try {
    // Version 4 had the same files table without the exclusion column.
    store.db.exec(`
      DROP TABLE repository_test_guidance;
      ${dropJobControlsAndRetention}
      DROP INDEX files_coverage;
      DROP INDEX scans_latest;
      DROP INDEX jobs_history;
      DROP INDEX jobs_file_history;
      DROP INDEX jobs_scan_history;
      DROP INDEX jobs_active_scans;
      DROP INDEX jobs_queue;
      DROP INDEX jobs_completed_history;
      ALTER TABLE scans DROP COLUMN inScopeFiles;
      ALTER TABLE scans DROP COLUMN lineCovered;
      ALTER TABLE scans DROP COLUMN lineTotal;
      ALTER TABLE scans DROP COLUMN branchMeasured;
      ALTER TABLE scans DROP COLUMN branchCovered;
      ALTER TABLE scans DROP COLUMN branchTotal;
      ALTER TABLE files DROP COLUMN branchCovered;
      ALTER TABLE files DROP COLUMN branchTotal;
      DROP TABLE webhook_deliveries;
      CREATE TABLE webhook_deliveries(delivery TEXT PRIMARY KEY,job TEXT NOT NULL REFERENCES jobs);
      ALTER TABLE jobs DROP COLUMN verifiedHeadSha;
      DROP TABLE repository_sync;
      DROP TABLE dashboard_sessions;
      DROP TABLE github_connection;
      DROP TABLE coverage_pulls;
      ALTER TABLE repositories DROP COLUMN coverageTarget;
      CREATE TABLE open_coverage_pulls(repo TEXT NOT NULL REFERENCES repositories,target TEXT NOT NULL,
        url TEXT NOT NULL,PRIMARY KEY(repo,url));
      ALTER TABLE files DROP COLUMN excludedBy;
      ALTER TABLE jobs DROP COLUMN requestedBy;
      DROP INDEX active_request;
      CREATE UNIQUE INDEX active_request ON jobs(repo,kind,ifnull(scanId,''),ifnull(target,''))
        WHERE kind='improvement' AND stage IN ('queued','preparing','measuring','generating','verifying','publishing');
      PRAGMA user_version=4;
      INSERT INTO repositories(id,mode) VALUES
        ('org/demo','github'),('org/unscanned','github'),('org/active','github'),('fixture/other','fixture');
      INSERT INTO scans VALUES
        ('scan-old','org/demo','sha-old','main','2026-11-01'),
        ('scan-active','org/active','sha-active','main','2026-11-01'),
        ('scan-fixture','fixture/other','sha-fixture','main','2026-11-01');
      INSERT INTO files VALUES('scan-old','a.ts',1,2,'[2]'),('scan-old','b.ts',NULL,NULL,'[]');
      INSERT INTO jobs(id,repo,kind,stage,scanId,createdAt,updatedAt)
      VALUES('job-old','org/demo','scan','scanned','scan-old','2026-11-01','2026-11-01'),
            ('job-active','org/active','scan','queued',NULL,'2026-11-01','2026-11-01');
      INSERT INTO jobs(id,repo,kind,stage,scanId,target,createdAt,updatedAt,url,artifact)
      VALUES('old-pr','org/demo','improvement','PR opened','scan-old','a.ts','2026-11-01','2026-11-01',
             'https://github.com/org/demo/pull/2',
             '{"sha":"sha-old","before":{"lines":{"covered":1,"total":2}},"after":{"lines":{"covered":2,"total":2}}}');
      INSERT INTO jobs(id,repo,kind,stage,scanId,target,createdAt,updatedAt)
      VALUES('older-queue','org/demo','improvement','queued',NULL,'b.ts','2026-11-01','2026-11-01'),
            ('running','org/demo','improvement','measuring','scan-old','b.ts','2026-11-01','2026-11-01');
      INSERT INTO webhook_deliveries VALUES('delivery-old', 'job-old');
      INSERT INTO open_coverage_pulls VALUES('org/demo','a.ts','https://github.com/Org/Demo/pull/2');
    `);
    for (let reopen = 0; reopen < 2; reopen++) {
      store.db.close();
      store = new SqliteStore(dir);
      assert.equal(store.db.prepare('PRAGMA user_version').get()!.user_version, schemaVersion);
      assert.deepEqual(
        recentJobs(store, 'org/unscanned').map(({ stage }) => stage),
        ['queued'],
      );
      assert.equal(recentJobs(store, 'fixture/other').length, 0);
      assert.deepEqual(
        recentJobs(store, 'org/active').map(({ id }) => id),
        ['job-active'],
      );
      assert.equal(
        recentJobs(store, 'org/demo').filter((job) => job.kind === 'scan' && job.stage === 'queued')
          .length,
        1,
      );
      const service = new CoverageService('org/demo', 80, 'github', store);
      assert.equal(service.status().threshold, reopen === 0 ? 80 : 95);
      assert.throws(() => store.setCoverageTarget(service.repo, 95.5), /CHECK constraint failed/);
      service.setCoverageTarget(95);
      assert.equal(store.githubConnection(), reopen === 0 ? null : 'connected');
      store.setGitHubConnection('connected');
      assert.deepEqual(latestSnapshot(store, 'org/demo')?.files, [
        { path: 'a.ts', lines: { covered: 1, total: 2 }, uncovered: [2] },
        { path: 'b.ts', lines: null, uncovered: [] },
      ]);
      assert.equal(store.get('job-old')?.scanId, 'scan-old');
      assert.equal(store.pullRevision('org/demo'), 1);
      assert.equal(
        store.receivePullClosure('org/demo', 'delivery-old', 'old-url', true),
        'job-old',
      );
      assert.equal(store.get('running')?.stage, 'measuring');
      assert.equal(store.get('older-queue')?.stage, 'failed');
      assert.match(store.get('older-queue')!.reason!, /Superseded/);
      assert.throws(
        () => store.enqueue('org/demo', 'improvement', { target: 'b.ts' }),
        /An improvement is already in progress for b.ts/,
      );
      assert.deepEqual(store.filePulls('org/demo')[0], {
        target: 'a.ts',
        url: 'https://github.com/Org/Demo/pull/2',
        state: 'open',
        baseSha: 'sha-old',
        baseBranch: null,
        verifiedBaseBranch: null,
        verifiedHeadSha: null,
        headSha: null,
        before: { covered: 1, total: 2 },
        after: { covered: 2, total: 2 },
      });
      assert.deepEqual(store.repositories().find(({ id }) => id === 'org/demo')?.snapshot, {
        files: 2,
        covered: 1,
        total: 2,
        belowTarget: 1,
      });
    }
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('simultaneous improvement requests create one job and return its ID on conflict', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shared-queue-'));
  const store = new SqliteStore(dir);
  const clients: Worker[] = [];
  try {
    const service = new CoverageService('demo/parcel', 80, 'fixture', store);
    const target = 'src/zone.ts';
    const scan = service.scan();
    assert.equal(service.scan().id, scan.id);
    const first = store.claim(scan.repo)!;
    store.update(first, 'measuring');
    const snapshot = {
      id: 'before',
      repo: scan.repo,
      sha: 'base',
      branch: 'main',
      measuredAt: first.updatedAt,
      files: [{ path: target, lines: { covered: 0, total: 2 }, uncovered: [1, 2] }],
    };
    store.finishScan(first, snapshot);
    // Keep a newer scan in flight so we can check both snapshot IDs against the same active file.
    service.scan();
    const rescan = store.claim(scan.repo)!;
    store.update(rescan, 'measuring');
    const ready = [];
    for (let i = 0; i < 2; i++) {
      const client = new Worker(
        `
        const {parentPort, workerData} = require('node:worker_threads');
        const {SqliteStore} = require(workerData.sqlite);
        const {CoverageService} = require(workerData.application);
        const store = new SqliteStore(workerData.dir);
        const service = new CoverageService(workerData.repo, 80, 'fixture', store);
        parentPort.once('message', () => {
          try {
            const job = service.improve('before', workerData.target);
            parentPort.postMessage({ accepted: true, id: job.id });
          } catch (error) {
            parentPort.postMessage({ accepted: false, code: error.code, message: error.message, jobId: error.jobId });
          } finally { store.db.close(); }
        });
        parentPort.postMessage('ready');
      `,
        {
          eval: true,
          workerData: {
            sqlite: require.resolve('../src/infrastructure/sqlite'),
            application: require.resolve('../src/application/service'),
            dir,
            repo: scan.repo,
            target,
          },
        },
      );
      clients.push(client);
      ready.push(once(client, 'message'));
    }
    await Promise.all(ready);
    const responses = clients.map((client) => once(client, 'message'));
    clients.forEach((client) => client.postMessage('submit'));
    const results = (await Promise.all(responses)).map(([result]) => result);
    const winner = results.find((r) => r.accepted);
    assert.ok(winner);
    assert.deepEqual(
      results.find((r) => !r.accepted),
      {
        accepted: false,
        code: 'conflict',
        message: `An improvement is already in progress for ${target}.`,
        jobId: winner.id,
      },
    );
    store.finishScan(rescan, { ...snapshot, id: 'after' });
    assert.throws(() => service.improve('after', target), { jobId: winner.id });
    const improvements = service.status().jobs.filter((job) => job.kind === 'improvement');
    assert.equal(improvements.length, 1);
    const active = store.claim(scan.repo)!;
    store.update(active, 'failed', { reason: 'Completed test attempt' });
    assert.notEqual(service.improve('after', target).id, winner.id);
  } finally {
    await Promise.all(clients.map((client) => client.terminate()));
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('worker lanes overlap independent repositories and preserve a single claim in each', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'overlapping-repository-workers-'));
  const store = new SqliteStore(dir);
  const workers = new RepositoryWorkers((busy) => store.nextRepository('github', busy));
  try {
    const first = store.enqueue('org/first', 'scan');
    const next = store.enqueue('org/first', 'improvement', { target: 'target.ts' });
    const other = store.enqueue('org/second', 'scan');
    let release!: () => void;
    const finished = new Promise<void>((resolve) => {
      release = resolve;
    });
    const start = (expected: string) =>
      workers.tick(async ({ id }) => {
        const job = store.claim(id)!;
        assert.equal(job.id, expected);
        await finished;
        store.update(job, 'failed', { reason: 'complete' });
      });
    const firstRun = start(first.id);
    const otherRun = start(other.id);
    try {
      assert.equal(store.get(first.id)?.stage, 'preparing');
      assert.equal(store.get(other.id)?.stage, 'preparing');
      assert.equal(store.get(next.id)?.stage, 'queued');
      assert.equal(
        await workers.tick(async () => assert.fail('Both repositories are busy')),
        false,
      );
    } finally {
      release();
      await Promise.all([firstRun, otherRun]);
    }
    assert.equal(await start(next.id), true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('retention releases old files and receipts but preserves active evidence and the receipt revision', () => {
  const dir = mkdtempSync(join(tmpdir(), 'storage-retention-'));
  const store = new SqliteStore(dir);
  const repo = 'org/retention';
  try {
    store.register({ id: repo, mode: 'github' });
    const scan = store.db.prepare(
      'INSERT INTO scans(id,repo,sha,branch,measuredAt) VALUES(?,?,?,?,?)',
    );
    const file = store.db.prepare(
      'INSERT INTO files(scanId,path,covered,total,uncovered) VALUES(?,?,?,?,?)',
    );
    for (let i = 1; i <= 14; i++) {
      scan.run('scan-' + i, repo, 'sha-' + i, 'main', '2026-10-01');
      file.run('scan-' + i, 'target.ts', 1, 2, '[2]');
    }
    const waiting = store.enqueue(repo, 'improvement', { scanId: 'scan-1', target: 'waiting.ts' });
    const proposal = store.db.prepare(`
      INSERT INTO jobs(id,repo,kind,stage,scanId,target,createdAt,updatedAt,url,verifiedHeadSha,artifact)
      VALUES('proposal',?,'improvement','PR opened','scan-2','target.ts','now','now','url','head',?)
    `);
    const proof = {
      path: 'target.test.ts',
      content: 'test()',
      sha: 'sha-14',
      branch: 'main',
      threshold: 80,
      before: { path: 'target.ts', lines: { covered: 1, total: 2 }, uncovered: [2] },
      after: { path: 'target.ts', lines: { covered: 2, total: 2 }, uncovered: [] },
    };
    proposal.run(repo, JSON.stringify(proof));
    store.db
      .prepare(
        `
      INSERT INTO coverage_pulls(repo,url,target,jobId,state,headSha,baseBranch)
      VALUES(?,'url','target.ts','proposal','open','head','main')
    `,
      )
      .run(repo);
    const receipt = store.db.prepare(
      'INSERT INTO webhook_deliveries(repo,delivery,receivedAt) VALUES(?,?,?)',
    );
    receipt.run(repo, 'older', 1);
    receipt.run(repo, 'anchor', 2);
    const revision = store.pullRevision(repo);
    const before = store.activity(repo, { scope: 'jobs' });
    const now = Date.UTC(2026, 10, 29);
    assert.throws(() => store.maintainStorage(now), /requires the worker lock/);
    const unlock = store.lockWorker();
    try {
      store.maintainStorage(now);
      assert.equal(store.scanFile('scan-3', 'target.ts'), undefined);
      assert.equal(store.scanFile('scan-4', 'target.ts'), undefined);
      for (const number of [1, 2, 5, 14]) assert.ok(store.scanFile('scan-' + number, 'target.ts'));
      assert.equal(store.get(waiting.id)?.scanId, 'scan-1');
      assert.equal(store.readStatus(repo, 80).summary?.pending, 1);
      assert.deepEqual(store.activity(repo, { scope: 'jobs' }), before);
      assert.equal(store.pullRevision(repo), revision);
      assert.deepEqual(
        store.db
          .prepare('SELECT delivery FROM webhook_deliveries')
          .all()
          .map((row) => row.delivery),
        ['anchor'],
      );
      receipt.run(repo, 'new', now);
      assert.ok(store.pullRevision(repo) > revision);
    } finally {
      unlock();
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a one-second WAL write lock allows API-side enqueue to succeed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-wait-for-writer-'));
  const store = new SqliteStore(dir);
  const writer = new Worker(
    `
    const { workerData, parentPort } = require('node:worker_threads');
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(workerData);
    db.exec('BEGIN IMMEDIATE');
    parentPort.postMessage('locked');
    setTimeout(() => { db.exec('ROLLBACK'); db.close(); }, 1000);
  `,
    { eval: true, workerData: join(dir, 'coverage.sqlite') },
  );
  try {
    await once(writer, 'message');
    assert.equal(store.enqueue('org/demo', 'scan').stage, 'queued');
  } finally {
    await writer.terminate();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('a one-second WAL write lock does not interrupt a running worker claim', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-wait-for-writer-'));
  const store = new SqliteStore(dir, undefined, false, { worker: true });
  const queued = store.enqueue('org/demo', 'scan');
  const runningJob = store.claim(queued.repo)!;
  const writer = new Worker(
    `
    const { workerData, parentPort } = require('node:worker_threads');
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(workerData);
    db.exec('BEGIN IMMEDIATE');
    parentPort.postMessage('locked');
    setTimeout(() => { db.exec('ROLLBACK'); db.close(); }, 1000);
  `,
    { eval: true, workerData: join(dir, 'coverage.sqlite') },
  );
  try {
    await once(writer, 'message');
    store.update(runningJob, 'measuring');
    assert.equal(store.get(queued.id)?.stage, 'measuring');
    assert.equal(store.get(queued.id)?.attempts, 1);
  } finally {
    await writer.terminate();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GitHub dry-run approval preserves the exact artifact and refuses conflicts or a stale base', () => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-publication-'));
  const store = new SqliteStore(dir);
  const repo = 'org/preview';
  const target = 'src/target.ts';
  const branch = 'main';
  const before = { path: target, lines: { covered: 1, total: 2 }, uncovered: [2] };
  const saveScan = (id: string, sha: string) => {
    store.enqueue(repo, 'scan');
    const scan = store.claim(repo)!;
    store.update(scan, 'measuring');
    store.finishScan(scan, { id, repo, sha, branch, files: [before], measuredAt: scan.updatedAt });
  };
  const artifact = {
    path: 'src/target.test.ts',
    content: 'test()',
    sha: 'sha',
    branch,
    threshold: 80,
    before,
    after: { path: target, lines: { covered: 2, total: 2 }, uncovered: [] },
  };
  try {
    saveScan('base', 'sha');
    const request = store.enqueue(repo, 'improvement', { scanId: 'base', target, dryRun: true });
    const job = store.claim(repo)!;
    assert.equal(job.id, request.id);
    store.update(job, 'measuring');
    store.update(job, 'generating');
    store.update(job, 'verifying');
    assert.throws(() => store.update(job, 'preview ready'), /verified test/i);
    store.update(job, 'preview ready', { artifact });
    const conflicting = store.enqueue(repo, 'improvement', { scanId: 'base', target });
    assert.throws(() => store.publishPreview(job.id), /already in progress/);
    assert.equal(store.cancelQueued(conflicting.id), true);
    assert.equal(store.publishPreview(job.id), true);
    assert.equal(store.publishPreview(job.id), false);
    const approved = store.claim(repo)!;
    assert.equal(approved.id, job.id);
    assert.equal(approved.dryRun, true);
    assert.deepEqual(approved.artifact, artifact);
    store.update(approved, 'failed', { reason: 'test' });

    const draft = store.enqueue(repo, 'improvement', { scanId: 'base', target, dryRun: true });
    const draftJob = store.claim(repo)!;
    store.update(draftJob, 'measuring');
    store.update(draftJob, 'generating');
    store.update(draftJob, 'verifying');
    store.update(draftJob, 'preview ready', { artifact });
    saveScan('new-base', 'new-sha');
    assert.throws(() => store.publishPreview(draft.id), /preview base is stale/);
    assert.equal(store.get(draft.id)?.stage, 'preview ready');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('repository removal refuses running work and removes dependent data atomically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'remove-repository-'));
  const store = new SqliteStore(dir);
  const repo = 'org/remove';
  try {
    const request = store.enqueue(repo, 'scan', { force: true });
    assert.equal(request.force, true);
    const running = store.claim(repo)!;
    assert.equal(store.cancelQueued(running.id), false);
    assert.throws(() => store.removeRepository(repo), /active job/);
    store.update(running, 'measuring');
    store.finishScan(running, {
      id: 'scan',
      repo,
      sha: 'sha',
      branch: 'main',
      measuredAt: running.updatedAt,
      files: [{ path: 'target.ts', lines: { covered: 0, total: 1 }, uncovered: [1] }],
    });
    store.requestBranchCheck(repo, 'seed');
    assert.equal(store.reserveReconciliation(repo), true);
    assert.throws(() => store.removeRepository(repo), /GitHub check/);
    store.releaseReconciliation(repo);
    store.enqueue(repo, 'improvement', { scanId: 'scan', target: 'target.ts' });
    assert.equal(store.removeRepository(repo), true);
    assert.equal(store.removeRepository(repo), false);
    assert.equal(store.repository(repo), undefined);
    assert.equal(store.get(running.id), undefined);
    assert.equal(store.scanFile('scan', 'target.ts'), undefined);
    assert.equal(store.requestBranchCheck(repo, 'late'), false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('running cancellation blocks further stages and survives an interrupted worker', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cancel-running-job-'));
  const store = new SqliteStore(dir);
  const api = new SqliteStore(dir);
  try {
    const requested = store.enqueue('org/first', 'improvement', { target: 'one.ts' });
    const claimed = store.claim(requested.repo)!;
    store.update(claimed, 'measuring');
    assert.equal(api.requestCancellation(claimed.id), true);
    assert.equal(store.cancellationRequested(claimed), true);
    assert.throws(() => store.update(claimed, 'generating'), /Job claim lost/);
    assert.throws(() => store.retry(claimed, 'retry'), /Job claim lost/);
    store.finishCancellation(claimed);
    assert.equal(claimed.stage, 'cancelled');
    assert.equal(api.get(claimed.id)?.stage, 'cancelled');
    assert.equal(store.cancellationRequested(claimed), false);

    store.enqueue('org/second', 'scan');
    const interrupted = store.claim('org/second')!;
    assert.equal(api.requestCancellation(interrupted.id), true);
    const unlock = store.lockWorker();
    try {
      assert.equal(api.get(interrupted.id)?.stage, 'cancelled');
    } finally {
      unlock();
    }
  } finally {
    api.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a configured seed removed from the dashboard stays removed after reopening', () => {
  const dir = mkdtempSync(join(tmpdir(), 'removed-seed-'));
  let store = new SqliteStore(dir);
  const initial = { id: 'Org/Seed', mode: 'github' } as const;
  try {
    new RepositoryDirectory(store, 80, initial).remove(initial.id);
    store.close();
    store = new SqliteStore(dir);
    const reopened = new RepositoryDirectory(store, 80, { ...initial, id: 'org/seed' });
    assert.deepEqual(reopened.list(), []);
    assert.equal(store.nextRepository('github'), undefined);
    assert.equal(reopened.add('org/seed').id, 'org/seed');
    assert.equal(recentJobs(store, 'org/seed').length, 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a force request during an unforced running scan queues exactly one follow-up', () => {
  const dir = mkdtempSync(join(tmpdir(), 'force-followup-'));
  const store = new SqliteStore(dir);
  try {
    const repo = 'org/scan';
    const first = store.enqueue(repo, 'scan');
    const claim = store.claim(repo)!;
    const forced = store.enqueue(repo, 'scan', { force: true });
    assert.notEqual(forced.id, first.id);
    assert.equal(forced.force, true);
    assert.equal(store.get(first.id)?.force, undefined);
    assert.equal(store.enqueue(repo, 'scan', { force: true }).id, forced.id);
    assert.equal(store.enqueue(repo, 'scan').id, forced.id);
    assert.equal(store.claim(repo), undefined);
    store.update(claim, 'failed', { reason: 'Test scan completed.' });
    assert.equal(store.claim(repo)?.id, forced.id);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('repository cleanup resumes in bounded batches after reopening the database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'interrupted-removal-'));
  let store = new SqliteStore(dir);
  try {
    const repo = 'org/removing';
    store.enqueue(repo, 'scan');
    const job = store.claim(repo)!;
    store.update(job, 'measuring');
    store.finishScan(job, {
      id: 'coverage',
      repo,
      sha: 'sha',
      branch: 'main',
      measuredAt: job.updatedAt,
      files: Array.from({ length: 251 }, (_, i) => ({
        path: 'src/file-' + i + '.ts',
        lines: { covered: 0, total: 1 },
        uncovered: [1],
      })),
    });
    store.db.prepare('UPDATE repositories SET removing=1 WHERE id=?').run(repo);
    store.close();
    store = new SqliteStore(dir);
    assert.equal(store.repository(repo), undefined);
    assert.equal(store.get(job.id), undefined);
    assert.equal(store.scanFile('coverage', 'src/file-0.ts'), undefined);
    assert.equal(store.reserveReconciliation(repo), false);
    assert.throws(() => store.setCoverageTarget(repo, 95), { code: 'missing' });
    assert.throws(
      () => store.register({ id: repo, mode: 'github' }),
      /removal is still in progress/,
    );
    const rows = () => store.db.prepare('SELECT count(*) AS size FROM files').get()!.size;
    assert.equal(rows(), 251);
    assert.equal(store.cleanRemovedRepository(), true); // Completed scan job.
    assert.equal(store.cleanRemovedRepository(), true); // First file batch.
    assert.equal(rows(), 151);
    while (store.cleanRemovedRepository()) {
      /* Finish all batches. */
    }
    assert.equal(rows(), 0);
    assert.equal(store.db.prepare('SELECT count(*) AS size FROM repositories').get()!.size, 0);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('measured baseline data survives reopening without entering the public scan view', () => {
  const dir = mkdtempSync(join(tmpdir(), 'measured-baseline-'));
  let store = new SqliteStore(dir);
  const baseline = {
    runnerKey: 'test-runner',
    passed: ['test/example.test.ts'],
    coverageBudget: 'met' as const,
  };
  try {
    const { repo } = store.enqueue('org/project', 'scan');
    const job = store.claim(repo)!;
    store.update(job, 'measuring');
    store.finishScan(job, {
      id: 'scan',
      repo,
      sha: 'sha',
      branch: 'main',
      measuredAt: job.updatedAt,
      files: [],
      baseline,
    });
    store.close();
    store = new SqliteStore(dir);
    assert.deepEqual(store.scanBaseline('scan'), baseline);
    assert.equal('baseline' in store.latestScan(repo)!, false);
    assert.equal('baseline' in store.readStatus(repo, 80).scan!, false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
