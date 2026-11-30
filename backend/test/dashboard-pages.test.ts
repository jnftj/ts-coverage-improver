import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RepositoryDirectory } from '../src/application/repositories';
import { createApi } from '../src/presentation/http';
import { SqliteStore } from '../src/infrastructure/sqlite';
import { Artifact } from '../src/domain/coverage';

test('dashboard pages preserve global totals and complete PR history across large result sets', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-dashboard-pages-'));
  const store = new SqliteStore(dir);
  const repo = 'demo/scaled';
  const target = 'src/z.ts';
  const stamp = '2026-11-28T15:00:00.000Z';
  const directory = new RepositoryDirectory(store, 80, { id: repo, mode: 'github' });
  const service = directory.service(repo);
  const api = await createApi(directory);
  t.after(async () => {
    await api.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const baseFile = {
    path: target,
    lines: { covered: 4, total: 5 },
    branches: { covered: 1, total: 4 },
    uncovered: [5],
  };
  const files = [
    ...Array.from({ length: 116 }, (_, index) => ({
      path: `src/part-${index.toString().padStart(3, '0')}.ts`,
      lines: { covered: index < 60 ? 79999 : index === 115 ? 100000 : 80000, total: 100000 },
      branches: { covered: 1, total: 1 },
      uncovered: [],
    })),
    {
      path: 'src/ignored.ts',
      lines: null,
      uncovered: [],
      excludedBy: 'Jest coverage rules' as const,
    },
    { path: 'src/unmeasured.ts', lines: null, uncovered: [] },
    {
      path: 'src/zero.ts',
      lines: { covered: 0, total: 0 },
      branches: { covered: 0, total: 0 },
      uncovered: [],
    },
    baseFile,
  ];
  const saveScan = (id: string) => {
    service.scan();
    const job = store.claim(repo)!;
    store.update(job, 'measuring');
    store.finishScan(job, {
      id,
      repo,
      sha: id,
      branch: 'main',
      measuredAt: stamp,
      files,
      hasBranchCoverage: true,
    });
  };
  saveScan('original');
  const insertJob = store.db.prepare(`
    INSERT INTO jobs(id,repo,kind,stage,scanId,target,createdAt,updatedAt,url,artifact,verifiedHeadSha)
    VALUES(?,?,? ,?,'original',?,?,?,?,?,'verified')
  `);
  const insertPull = store.db.prepare(`
    INSERT INTO coverage_pulls(repo,url,target,jobId,state,headSha,baseBranch)
    VALUES(?,?,?,?,?,'verified','main')
  `);
  const proof: Artifact = {
    sha: 'original',
    branch: 'main',
    path: 'src/z.generated.test.ts',
    threshold: 80,
    before: baseFile,
    after: { ...baseFile, lines: { covered: 5, total: 5 }, branches: { covered: 3, total: 4 } },
    content: 'proof must stay out of a paginated list',
  };
  const prUrl = (n: number) => `https://github.com/${repo}/pull/${n}`;
  for (let n = 1; n <= 36; n++) {
    const url = prUrl(n);
    const id = 'job-' + n;
    insertJob.run(
      id,
      repo,
      'improvement',
      'PR opened',
      target,
      stamp,
      stamp,
      url,
      JSON.stringify(proof),
    );
    insertPull.run(repo, url, target, id, n === 36 ? 'open' : 'merged');
  }
  insertJob.run(
    'resolve',
    repo,
    'resolution',
    'PR updated',
    target,
    stamp,
    stamp,
    prUrl(36),
    JSON.stringify(proof),
  );
  store.db
    .prepare('UPDATE coverage_pulls SET jobId=? WHERE repo=? AND url=?')
    .run('resolve', repo, prUrl(36));
  insertPull.run(repo, prUrl(37), 'src/elsewhere.ts', null, 'closed');
  await api.listen(0, '127.0.0.1');
  const base = (await api.getUrl()) + '/api/repositories/' + encodeURIComponent(repo);
  const get = async (path: string) => {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    return response.json();
  };

  const first = await get('/coverage');
  const second = await get('/coverage?after=' + first.filePage.next);
  const third = await get('/coverage?after=' + second.filePage.next);
  assert.deepEqual(
    [first, second, third].map((page) => page.scan.files.length),
    [50, 50, 20],
  );
  const allFiles = [first, second, third].flatMap((page) =>
    page.scan.files.map((file: { path: string }) => file.path),
  );
  assert.deepEqual(allFiles, files.map((file) => file.path).sort());
  assert.equal(third.filePage.next, null);
  assert.equal(first.summary.files, 119);
  assert.equal(first.summary.belowTarget, 60);
  assert.equal(first.summary.pending, 1); // The pending PR is on the third file page.
  assert.deepEqual(first.summary.lines, {
    covered: 115 * 80000 - 60 + 100000 + 4,
    total: 116 * 100000 + 5,
  });
  assert.deepEqual(first.summary.branches, { covered: 117, total: 120 });
  assert.deepEqual(directory.list()[0]?.snapshot?.branches, first.summary.branches);
  assert.deepEqual(third.summary, first.summary);
  assert.equal(
    third.scan.files.find((file: { path: string }) => file.path === target).pull.url,
    prUrl(36),
  );
  assert.equal(
    third.scan.files.find((file: { path: string }) => file.path === target).pull.hasPreviousPull,
    true,
  );

  const updateHead = 'UPDATE coverage_pulls SET headSha=? WHERE repo=? AND url=?';
  const otherConnection = new SqliteStore(dir);
  try {
    otherConnection.db.prepare(updateHead).run('different-head', repo, prUrl(36));
    assert.equal((await get('/coverage')).summary.pending, 0);
    store.db.prepare(updateHead).run('verified', repo, prUrl(36));
    assert.equal((await get('/coverage')).summary.pending, 1);
  } finally {
    otherConnection.close();
  }

  const filtered = await get('/coverage?cutoff=80');
  const filteredNext = await get('/coverage?cutoff=80&after=' + filtered.filePage.next);
  assert.deepEqual(
    [filtered, filteredNext].flatMap((page) =>
      page.scan.files.map((file: { path: string }) => file.path),
    ),
    files.slice(0, 60).map((file) => file.path),
  );
  assert.deepEqual(filteredNext.summary, first.summary);
  const unfiltered = await get('/coverage?cutoff=100');
  const unfilteredNext = await get('/coverage?cutoff=100&after=' + unfiltered.filePage.next);
  const unfilteredLast = await get('/coverage?cutoff=100&after=' + unfilteredNext.filePage.next);
  assert.deepEqual(unfiltered, first);
  assert.deepEqual(unfilteredNext, second);
  assert.deepEqual(unfilteredLast, third);
  assert.deepEqual(await get('/coverage?cutoff=all'), first);
  assert.equal((await get('/coverage?cutoff=0')).scan.files.length, 0);
  const targetPage = await get('/coverage?cutoff=target');
  assert.deepEqual(targetPage.scan.files, filtered.scan.files);
  service.setCoverageTarget(100);
  const atMaximum = await get('/coverage?cutoff=target');
  assert.deepEqual(atMaximum.scan.files, first.scan.files);
  const nextAtMaximum = await get('/coverage?cutoff=target&after=' + atMaximum.filePage.next);
  assert.deepEqual(
    nextAtMaximum.scan.files.map((file: { path: string }) => file.path),
    allFiles.slice(50, 100),
  );
  assert.equal(atMaximum.summary.belowTarget, 116);
  service.setCoverageTarget(80);
  const resetAfterTargetChange = await get(
    '/coverage?cutoff=target&after=' + atMaximum.filePage.next,
  );
  assert.equal(resetAfterTargetChange.filePage.after, null);
  assert.deepEqual(resetAfterTargetChange.scan.files, filtered.scan.files);
  const search = await get('/coverage?cutoff=all&search=ELSEWHERE&sort=path-desc');
  assert.deepEqual(search.scan.files, []);
  const searched = await get(
    '/coverage?cutoff=all&search=' + encodeURIComponent(target.toUpperCase()),
  );
  assert.deepEqual(
    searched.scan.files.map((file: { path: string }) => file.path),
    [target],
  );
  const descending = '/coverage?cutoff=all&sort=coverage-desc';
  const sortedPages = [];
  for (let after = '', pageNumber = 0; pageNumber < 3; pageNumber++) {
    const page = await get(descending + after);
    sortedPages.push(...page.scan.files);
    if (!page.filePage.next) break;
    after = '&after=' + page.filePage.next;
  }
  assert.equal(sortedPages.length, files.length);
  const firstMeasured = sortedPages.find((file) => file.lines?.total);
  assert.equal(firstMeasured.lines.covered / firstMeasured.lines.total, 1);
  assert.ok(sortedPages.slice(-3).every((file) => !file.lines?.total || file.excludedBy));
  assert.equal(
    (await fetch(base + '/coverage?cutoff=100&after=' + filtered.filePage.next)).status,
    400,
  );
  assert.equal((await fetch(base + '/coverage?after=garbage')).status, 400);
  assert.equal((await fetch(base + '/activity?scope=prs&file=../escape')).status, 400);

  const prs = await get('/activity?scope=prs&file=' + encodeURIComponent(target));
  const more = await get(
    '/activity?scope=prs&file=' + encodeURIComponent(target) + '&before=' + prs.next,
  );
  assert.deepEqual([prs.entries.length, more.entries.length], [30, 6]);
  assert.deepEqual(
    [...prs.entries, ...more.entries].map((entry) => entry.url),
    Array.from({ length: 36 }, (_, n) => prUrl(36 - n)),
  );
  assert.equal(prs.entries[0].id, 'resolve');
  assert.deepEqual(prs.entries[0].result.after, proof.after.lines);
  assert.deepEqual(prs.entries[0].result.beforeBranches, proof.before.branches);
  assert.deepEqual(prs.entries[0].result.afterBranches, proof.after.branches);
  assert.ok(!JSON.stringify(prs).includes(proof.content));
  const latestPr = (await get('/activity?scope=prs')).entries[0];
  assert.equal(latestPr.url, prUrl(37));
  assert.equal(latestPr.updatedAt, null);
  assert.equal(latestPr.pullState, 'closed');
  const latestJobs = await get('/activity');
  assert.equal(latestJobs.entries.length, 30);
  assert.ok(latestJobs.entries.some((entry: { id: string }) => entry.id === 'job-36'));
  assert.equal((await get('/activity?before=' + latestJobs.next)).entries.length, 8);

  saveScan('updated');
  const reset = await get('/coverage?after=' + first.filePage.next);
  assert.equal(reset.scan.id, 'updated');
  assert.equal(reset.filePage.after, null);
  assert.equal(reset.scan.files[0].path, first.scan.files[0].path);
  assert.equal(reset.summary.pending, 0);

  const fixture = 'fixture/preview-context';
  store.register({ id: fixture, mode: 'fixture' });
  const demo = directory.service(fixture);
  const fixtureFile = { ...baseFile, lines: { covered: 1, total: 5 }, uncovered: [2, 3, 4, 5] };
  demo.scan();
  const fixtureScan = store.claim(fixture)!;
  store.update(fixtureScan, 'measuring');
  store.finishScan(fixtureScan, {
    id: 'fixture-scan',
    sha: 'fixture-sha',
    branch: 'main',
    repo: fixture,
    measuredAt: stamp,
    files: [fixtureFile],
  });
  const preview = demo.improve('fixture-scan', target);
  const preparingPreview = store.claim(fixture)!;
  store.update(preparingPreview, 'publishing', {
    artifact: { ...proof, before: fixtureFile, after: baseFile, sha: 'fixture-sha' },
  });
  store.update(preparingPreview, 'preview ready');
  const retry = demo.improve('fixture-scan', target);
  store.update(store.claim(fixture)!, 'failed', { reason: 'Candidate failed' });
  for (let index = 0; index < 30; index++) {
    demo.scan();
    store.update(store.claim(fixture)!, 'failed', { reason: 'Unrelated later scan' });
  }
  const fixturePage = await (
    await fetch(
      (await api.getUrl()) + '/api/repositories/' + encodeURIComponent(fixture) + '/coverage',
    )
  ).json();
  assert.ok(
    fixturePage.jobs.some(
      (job: { id: string; stage: string }) => job.id === retry.id && job.stage === 'failed',
    ),
  );
  assert.ok(
    fixturePage.jobs.some(
      (job: { id: string; stage: string }) =>
        job.id === preview.id && job.stage === 'preview ready',
    ),
  );
});

test('queue positions include waiting jobs outside the visible activity page', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-dashboard-queue-'));
  const store = new SqliteStore(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const directory = new RepositoryDirectory(store, 80, { id: 'demo/queue', mode: 'fixture' });
  const service = directory.service('demo/queue');
  for (let index = 1; index <= 35; index++) {
    store.enqueue(service.repo, 'improvement', { target: `src/file-${index}.ts` });
  }
  const activity = service.activity({ scope: 'jobs' });
  assert.equal(activity.entries.length, 30);
  assert.equal(activity.entries[0]?.queuePosition, 35);
  assert.equal(activity.entries.at(-1)?.queuePosition, 6);
  const first = store.claim(service.repo);
  assert.ok(first);
  assert.equal(service.activity({ scope: 'jobs' }).entries[0]?.queuePosition, 34);
});
