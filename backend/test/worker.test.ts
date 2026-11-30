import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { SqliteStore } from '../src/infrastructure/sqlite';
import { Fixture } from './fixture';
import { CoverageService } from '../src/application/service';
import { Worker } from '../src/application/worker';
import { DockerRunner } from '../src/infrastructure/docker';
import { generatedTestInspector } from '../src/infrastructure/generated-test';
import { readGitCommit } from '../src/infrastructure/git-checkout';
import { relativeTestImport } from '../src/infrastructure/generation-prompt';
import { RepositoryDirectory } from '../src/application/repositories';
import { RepositoryReconciler } from '../src/application/reconciliation';
import { createApi } from '../src/presentation/http';
import { Artifact } from '../src/domain/coverage';
import { Problem } from '../src/domain/errors';
import {
  Generator,
  PublicationAdapter as Publisher,
  RemoteCoveragePull,
  RunnerAdapter as Runner,
  TestPlacement,
} from '../src/application/ports';

function colocatedTest(placement?: TestPlacement) {
  return placement?.target.replace(/\.tsx?$/, `.coverage-${placement.suffix}.test.ts`);
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-tests-'));
  const store = new SqliteStore(dir),
    fixture = new Fixture(process.cwd());
  const service = new CoverageService('fixture/parcel-rules', 80, 'fixture', store);
  return {
    dir,
    store,
    fixture,
    service,
    close: () => {
      store.db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
test('offline Jest measures gains below repository coverage budgets and still rejects failing tests', async (t) => {
  const ctx = setup();
  t.after(() => ctx.close());
  const tree = await ctx.fixture.checkout((await ctx.fixture.head()).sha);
  const pkg = JSON.parse(tree.get('package.json')!.toString());
  pkg.jest.coverageThreshold = { global: { lines: 75 } };
  tree.set('package.json', Buffer.from(JSON.stringify(pkg)));

  const runner = new DockerRunner(process.env.REVIEW_RUNNER_IMAGE);
  const target = 'src/postage.ts';
  const worker = new Worker(
    { store: ctx.store, repo: ctx.service.repo, threshold: ctx.service.threshold },
    {
      head: async () => ({ sha: 'budget-fixture', branch: 'main' }),
      checkout: async () => new Map(tree),
    },
    runner,
    {
      generate: async () =>
        "import { postage } from './postage';\ntest('heavy parcel', () => expect(postage(3)).toBe(8));",
    },
    ctx.fixture,
    { candidateInspector: generatedTestInspector },
  );

  ctx.service.scan();
  await worker.tick();
  const scan = ctx.service.status().scan!;
  const baseline = scan.files.find((file) => file.path === target)!;
  assert.deepEqual(baseline.lines, { covered: 4, total: 6 });
  assert.ok(baseline.eligible);
  const job = ctx.service.improve(scan.id, target);
  await worker.tick();
  const completed = ctx.service.job(job.id);
  assert.equal(completed.stage, 'preview ready', completed.reason ?? '');
  assert.deepEqual(completed.artifact?.after.lines, { covered: 5, total: 6 });
  // Target gained a line. The repository is still at 9/13, below its 75% Jest budget.
  assert.deepEqual(completed.artifact?.coverageBudget, { before: 'unmet', after: 'unmet' });

  const generated = completed.artifact!.path;
  tree.set(generated, Buffer.from(await ctx.fixture.generate({ path: target })));
  const improved = await runner.measure(tree);
  assert.deepEqual(improved.files.find((file) => file.path === target)?.lines, {
    covered: 6,
    total: 6,
  });
  assert.equal(improved.coverageBudget, 'met'); // 10/13 across the repository
  tree.set(generated, Buffer.from("test('broken assertion', () => expect(2).toBe(3));"));
  await assert.rejects(runner.measure(tree), /full Jest suite failed/);
});

test('Resolve replaces a failing generated assertion and remeasures with offline Jest', async (t) => {
  const ctx = setup();
  t.after(() => ctx.close());
  const repo = 'acme/parcel';
  const url = `https://github.com/${repo}/pull/1`;
  const target = 'src/postage.ts';
  const original = await ctx.fixture.head();
  const updated = { ...original, sha: 'updated-default' };
  const tree = await ctx.fixture.checkout(original.sha);
  const newTree = new Map(tree).set(
    target,
    Buffer.from(tree.get(target)!.toString().replace('return 8', 'return 9')),
  );
  assert.notDeepEqual(tree.get(target), newTree.get(target));
  ctx.store.register({ id: repo, mode: 'github' });
  const service = new CoverageService(repo, 80, 'github', ctx.store);
  let base = original;
  let open: RemoteCoveragePull[] = [];
  let proposed: Artifact | undefined;
  const worker = new Worker(
    { store: ctx.store, repo: service.repo, threshold: service.threshold },
    { head: async () => base, checkout: async (sha) => (sha === original.sha ? tree : newTree) },
    new DockerRunner(process.env.REVIEW_RUNNER_IMAGE),
    {
      async generate(input) {
        const test = await ctx.fixture.generate(input);
        if (base === original) return test;
        assert.equal(input.previousTest, proposed?.content);
        assert.match(input.source, /return 9/);
        return test.replace('toBe(8)', 'toBe(9)');
      },
    },
    {
      openPulls: async () => open,
      async publish(job, artifact, saveVerifiedHead) {
        const headSha = 'original-pr-head';
        saveVerifiedHead(headSha);
        proposed = artifact;
        open = [{ jobId: job.id, target, url, headSha, baseBranch: original.branch }];
        return { url, headSha, baseBranch: original.branch, state: 'open' };
      },
      async resolutionSource() {
        const headSha = open[0]?.headSha;
        assert.ok(headSha && proposed);
        return { headSha, content: Buffer.from(proposed.content) };
      },
      async publishResolution(job, artifact, saveVerifiedHead) {
        assert.equal(job.url, url);
        assert.equal(artifact.path, proposed?.path);
        assert.match(artifact.content, /toBe\(9\)/);
        const headSha = 'resolved-pr-head';
        saveVerifiedHead(headSha);
        const [published] = open;
        assert.ok(published);
        open = [{ ...published, headSha }];
        return { url, headSha, baseBranch: updated.branch, state: 'open' };
      },
    },
    { candidateInspector: generatedTestInspector },
  );
  service.scan();
  await worker.tick();
  const improvement = service.improve(service.status().scan!.id, target);
  await worker.tick();
  assert.equal(
    service.job(improvement.id).stage,
    'PR opened',
    service.job(improvement.id).reason ?? '',
  );
  base = updated;
  service.scan();
  await worker.tick();
  const resolution = service.resolve(service.status().scan!.id, target, url);
  await worker.tick();
  const completed = service.job(resolution.id);
  assert.equal(completed.stage, 'PR updated', completed.reason ?? '');
  assert.equal(completed.artifact?.sha, updated.sha);
  assert.deepEqual(completed.artifact?.before.lines, { covered: 4, total: 6 });
  assert.deepEqual(completed.artifact?.after.lines, { covered: 6, total: 6 });
  assert.equal(ctx.store.pullProposal(repo, url)?.id, resolution.id);
});

test('HTTP queues a scan and improvement, the worker runs real offline Jest and saves the exact test', async () => {
  const ctx = setup(),
    unlock = ctx.store.lockWorker();
  const repository = join(ctx.dir, 'large-repository');
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', ...args],
      {
        cwd: repository,
        env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
        encoding: 'utf8',
      },
    ).trim();
  git('init', '--quiet', '--template=');
  const files = await ctx.fixture.checkout((await ctx.fixture.head()).sha);
  for (const [path, content] of files) {
    mkdirSync(join(repository, posix.dirname(path)), { recursive: true });
    writeFileSync(join(repository, path), content);
  }
  mkdirSync(join(repository, 'assets'));
  for (let i = 0; i < 520; i++) writeFileSync(join(repository, 'assets', i + '.txt'), 'fixture');
  const binarySize = 13 * 1024 * 1024;
  writeFileSync(join(repository, 'assets', 'binary.dat'), Buffer.alloc(binarySize, 0xff));
  writeFileSync(join(repository, 'assets', 'script.sh'), '#!/bin/sh\n');
  chmodSync(join(repository, 'assets', 'script.sh'), 0o755);
  writeFileSync(
    join(repository, 'src', 'checkout.test.js'),
    `
const fs = require('node:fs');
test('Jest receives the full Git snapshot', () => {
  expect(fs.readdirSync('assets')).toHaveLength(522);
  expect(fs.statSync('assets/binary.dat').size).toBe(${binarySize});
  expect(fs.statSync('assets/script.sh').mode & 0o111).toBe(0o111);
});`,
  );
  git('add', '.');
  git('commit', '--quiet', '-m', 'Large tracked tree with Jest tests');
  const sha = git('rev-parse', 'HEAD');
  const worker = new Worker(
    { store: ctx.store, repo: ctx.service.repo, threshold: ctx.service.threshold },
    {
      head: async () => ({ sha, branch: 'main' }),
      checkout: (rev) => readGitCommit(repository, rev),
    },
    new DockerRunner(process.env.REVIEW_RUNNER_IMAGE),
    ctx.fixture,
    ctx.fixture,
    { candidateInspector: generatedTestInspector },
  );
  const api = await createApi(
    new RepositoryDirectory(ctx.store, 80, { id: ctx.service.repo, mode: 'fixture' }),
  );
  try {
    await api.listen(0, '127.0.0.1');
    const base = await api.getUrl(),
      path = '/api/repositories/' + encodeURIComponent(ctx.service.repo);
    async function post(url: string, body: object = {}) {
      const res = await fetch(base + path + url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { code: res.status, body: (await res.json()) as { jobId: string } };
    }
    const scanJob = await post('/scans');
    assert.equal(scanJob.code, 202);
    assert.equal((await post('/scans')).body.jobId, scanJob.body.jobId);
    await worker.tick();
    assert.equal(
      ctx.service.job(scanJob.body.jobId).stage,
      'scanned',
      ctx.service.job(scanJob.body.jobId).reason ?? '',
    );
    const status = ctx.service.status(),
      scan = status.scan!;
    assert.equal(scan.hasBranchCoverage, true);
    assert.deepEqual(status.summary?.branches, { covered: 0, total: 5 });
    assert.deepEqual(
      scan.files.map((f) => [f.path, f.lines, f.branches, f.eligible]),
      [
        ['src/label.ts', { covered: 4, total: 5 }, { covered: 0, total: 1 }, false],
        ['src/postage.ts', { covered: 4, total: 6 }, { covered: 0, total: 2 }, true],
        ['src/zone.ts', { covered: 0, total: 2 }, { covered: 0, total: 2 }, true],
      ],
    );
    const input = { scanId: scan.id, path: 'src/postage.ts' };
    assert.equal((await post('/improvements', { ...input, scanId: 'older' })).code, 409);
    assert.equal((await post('/improvements', { ...input, path: 'src/label.ts' })).code, 400);
    assert.equal((await post('/improvements', { ...input, path: '../a.ts' })).code, 400);
    const queued = await post('/improvements', input);
    assert.equal(queued.code, 202);
    const duplicate = await post('/improvements', input);
    assert.equal(duplicate.code, 409);
    assert.equal(duplicate.body.jobId, queued.body.jobId);
    await worker.tick();
    const job = ctx.service.job(queued.body.jobId);
    assert.equal(job.stage, 'preview ready', job.reason ?? '');
    assert.equal(job.url, null);
    const artifact = (await (
      await fetch(base + '/api/jobs/' + job.id + '/preview')
    ).json()) as Artifact;
    assert.deepEqual(artifact.after.lines, { covered: 6, total: 6 });
    assert.deepEqual(artifact.before.branches, { covered: 0, total: 2 });
    assert.deepEqual(artifact.after.branches, { covered: 2, total: 2 });
    assert.equal(artifact.path, 'src/postage.test.ts');
    assert.equal(artifact.content, await ctx.fixture.generate({ path: input.path }));
    assert.deepEqual(ctx.service.status().scan, scan);
    const lookup = await fetch(base + '/api/jobs/' + job.id);
    assert.equal(lookup.status, 200);
    const { result } = await lookup.json();
    assert.deepEqual(result.beforeBranches, artifact.before.branches);
    assert.deepEqual(result.afterBranches, artifact.after.branches);
    assert.equal(
      (
        await fetch(base + path + '/scans', {
          method: 'POST',
          headers: { Origin: 'https://elsewhere.test' },
        })
      ).status,
      403,
    );
  } finally {
    await api.close();
    unlock();
    ctx.close();
  }
});

test('a branch-capable runner fills legacy snapshots at the same revision', async (t) => {
  const ctx = setup();
  t.after(() => ctx.close());
  const scan = ctx.service.scan();
  const initial = ctx.store.claim(ctx.service.repo)!;
  assert.equal(initial.id, scan.id);
  ctx.store.update(initial, 'measuring');
  const head = await ctx.fixture.head();
  const file = { path: 'src/postage.ts', lines: { covered: 4, total: 6 }, uncovered: [3, 6] };
  const files = [file];
  ctx.store.finishScan(initial, {
    repo: ctx.service.repo,
    ...head,
    id: 'legacy',
    measuredAt: new Date().toISOString(),
    files,
  });
  let measurements = 0;
  const worker = new Worker(
    { store: ctx.store, repo: ctx.service.repo, threshold: ctx.service.threshold },
    ctx.fixture,
    {
      measure: async () => {
        measurements++;
        return measurements === 1
          ? { files, passed: [] }
          : {
              files: [
                {
                  ...file,
                  branches: { covered: 0, total: 0 },
                },
              ],
              passed: [],
              hasBranchCoverage: true,
            };
      },
    },
    ctx.fixture,
    ctx.fixture,
  );
  const legacyResult = ctx.service.scan();
  assert.equal(await worker.tick(), true);
  assert.equal(ctx.service.job(legacyResult.id).stage, 'scanned');
  assert.match(ctx.service.job(legacyResult.id).reason!, /Rebuild the Jest runner/);
  assert.equal(ctx.service.status().scan?.id, 'legacy');
  assert.equal(ctx.service.status().summary?.branches, undefined);
  const retry = ctx.service.scan();
  assert.equal(await worker.tick(), true);
  const measured = ctx.service.status().scan!;
  assert.equal(ctx.service.job(retry.id).stage, 'scanned');
  assert.equal(measured.sha, head.sha);
  assert.notEqual(measured.id, 'legacy');
  assert.equal(measured.hasBranchCoverage, true);
  assert.deepEqual(ctx.service.status().summary?.branches, { covered: 0, total: 0 });
  assert.deepEqual(measured.files[0]?.branches, { covered: 0, total: 0 });
  ctx.service.scan();
  assert.equal(await worker.tick(), true);
  assert.equal(ctx.service.status().scan?.id, measured.id);
  assert.equal(measurements, 2);
});

test('repository guidance refreshes on a markdown-only push and feeds the next improvement', async (t) => {
  const ctx = setup();
  t.after(() => ctx.close());
  const directory = new RepositoryDirectory(ctx.store, 80);
  const { id: repo } = directory.add('demo/guidance');
  const service = directory.service(repo);
  const target = 'src/postage.ts';
  const tree = await ctx.fixture.checkout((await ctx.fixture.head()).sha);
  const guides = [
    { path: 'AGENTS.md', text: 'Wrap related tests in describe blocks.' },
    {
      path: 'engineering/quality-playbook.md',
      text: '## Writing tests\n\nPrefer plain test calls.',
    },
    { path: 'other/AGENTS.md', text: 'Guide for a different module.' },
  ] as const;
  for (const { path, text } of guides) tree.set(path, Buffer.from(text));
  let sha = 'initial-guidance';
  const checkoutShas: string[] = [];
  const source = {
    head: async () => ({ sha, branch: 'main' }),
    checkout: async (revision: string) => {
      checkoutShas.push(revision);
      assert.equal(revision, sha);
      return new Map(tree);
    },
  };
  const received: Parameters<Generator['generate']>[0][] = [];
  const worker = new Worker(
    { store: ctx.store, repo: service.repo, threshold: service.threshold },
    source,
    {
      async measure(checkout, placement) {
        const test = [...checkout.keys()].find((path) => path.includes('.coverage-'));
        return {
          files: [
            {
              path: target,
              lines: { covered: test ? 6 : 4, total: 6 },
              uncovered: test ? [] : [3, 6],
            },
          ],
          passed: test ? [test] : ['src/parcel.test.ts'],
          testDestination: colocatedTest(placement),
          hasBranchCoverage: true,
        };
      },
    },
    {
      async generate(input) {
        received.push(input);
        return ctx.fixture.generate(input);
      },
    },
    ctx.fixture,
  );

  assert.equal(await worker.tick(), true);
  assert.equal(ctx.store.testGuidance(repo)?.sha, sha);
  const initialDigest = ctx.store.testGuidance(repo)?.fingerprint;
  const reconciler = new RepositoryReconciler(ctx.store, () => source);
  assert.equal(await reconciler.tick(), true);

  const latest = 'Use nested it.each tables for edge cases.';
  sha = 'changed-guidance';
  tree.set(guides[1].path, Buffer.from('## Writing tests\n\n' + latest));
  assert.equal(directory.branchPushed(repo, 'guidance-only-update'), true);
  assert.equal(await reconciler.tick(), true);
  assert.equal(await worker.tick(), true);
  assert.equal(ctx.store.latestScan(repo)?.sha, sha);
  assert.equal(ctx.store.testGuidance(repo)?.sha, sha);
  assert.notEqual(ctx.store.testGuidance(repo)?.fingerprint, initialDigest);

  const job = service.improve(ctx.store.latestScan(repo)!.id, target);
  assert.equal(await worker.tick(), true);
  assert.equal(service.job(job.id).stage, 'preview ready');
  assert.equal(received.length, 1);
  assert.deepEqual(received[0]?.guidance, [guides[0], { path: guides[1].path, text: latest }]);
  assert.deepEqual(checkoutShas, ['initial-guidance', 'changed-guidance', 'changed-guidance']);
});

const jestLayouts = [
  {
    name: 'spec-only',
    config: { testMatch: ['**/*.spec.ts'] },
    sourceDirectory: 'src',
    existingTest: 'src/parcel.spec.ts',
    extension: 'spec',
    importPath: './postage',
  },
  {
    name: 'directory-only',
    config: {
      rootDir: 'app',
      roots: ['<rootDir>/src', '<rootDir>/verification'],
      testRegex: '/__tests__/[^/]+\\.ts$',
      testPathIgnorePatterns: ['<rootDir>/src/__tests__/'],
    },
    sourceDirectory: 'app/src',
    existingTest: 'app/verification/__tests__/parcel.ts',
    extension: 'test',
    importPath: '../../src/postage',
  },
];

for (const layout of jestLayouts) {
  test(`the worker discovers a generated test with a ${layout.name} Jest configuration`, async (t) => {
    const ctx = setup();
    t.after(() => ctx.close());
    const tree = await ctx.fixture.checkout((await ctx.fixture.head()).sha);
    const pkg = JSON.parse(tree.get('package.json')!.toString());
    Object.assign(pkg.jest, layout.config);
    tree.set('package.json', Buffer.from(JSON.stringify(pkg)));
    const originalTest = tree.get('src/parcel.test.ts')!.toString();
    tree.delete('src/parcel.test.ts');
    for (const [path, content] of [...tree]) {
      if (!path.startsWith('src/')) continue;
      tree.delete(path);
      tree.set(posix.join(layout.sourceDirectory, posix.basename(path)), content);
    }
    const target = posix.join(layout.sourceDirectory, 'postage.ts');
    const existingTest = originalTest.replaceAll(
      "from './",
      `from '${posix.dirname(layout.importPath)}/`,
    );
    tree.set(layout.existingTest, Buffer.from(existingTest));
    const generatedContent =
      `import { postage } from '${layout.importPath}';\n` +
      "test('heavy parcel', () => expect(postage(3)).toBe(8));\n" +
      "test('invalid weight', () => expect(() => postage(0)).toThrow(RangeError));\n";
    const inputs: Parameters<Generator['generate']>[0][] = [];
    const worker = new Worker(
      { store: ctx.store, repo: ctx.service.repo, threshold: ctx.service.threshold },
      {
        head: async () => ({ sha: layout.name, branch: 'main' }),
        checkout: async () => new Map(tree),
      },
      new DockerRunner(process.env.REVIEW_RUNNER_IMAGE),
      {
        async generate(input) {
          inputs.push(input);
          return generatedContent;
        },
      },
      ctx.fixture,
    );

    const scanJob = ctx.service.scan();
    await worker.tick();
    const scanned = ctx.service.job(scanJob.id);
    assert.equal(scanned.stage, 'scanned', scanned.reason ?? '');
    const scan = ctx.service.status().scan!;
    assert.deepEqual(scan.files.find(({ path }) => path === target)?.lines, {
      covered: 4,
      total: 6,
    });
    const job = ctx.service.improve(scan.id, target);
    await worker.tick();
    const completed = ctx.service.job(job.id);
    assert.equal(completed.stage, 'preview ready', completed.reason ?? '');
    const expected = posix.join(
      posix.dirname(layout.existingTest),
      `postage.${layout.extension}.ts`,
    );
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0]?.destination, expected);
    assert.equal(inputs[0]?.examples, layout.existingTest + '\n' + existingTest);
    assert.deepEqual(inputs[0]?.uncovered, [3, 6]);
    assert.equal(relativeTestImport(target, expected), layout.importPath);
    assert.equal(completed.artifact?.path, expected);
    assert.equal(completed.artifact.content, generatedContent);
    assert.deepEqual(completed.artifact.after.lines, { covered: 6, total: 6 });
    assert.deepEqual(ctx.service.status().scan, scan);
  });
}

test('SQLite serializes claims; an interrupted publisher resumes its saved artifact after restart', async () => {
  const ctx = setup(),
    unlock = ctx.store.lockWorker();
  let peer = new SqliteStore(ctx.dir);
  const file = { path: 'src/postage.ts', lines: { covered: 4, total: 6 }, uncovered: [3, 6] };
  const head = await ctx.fixture.head();
  try {
    assert.throws(() => peer.lockWorker(), /lock/);
    const scan = ctx.service.scan();
    const running = ctx.store.claim(scan.repo)!;
    assert.equal(peer.claim(scan.repo), undefined);
    ctx.store.update(running, 'measuring');
    ctx.store.finishScan(running, {
      id: 'scan',
      repo: scan.repo,
      ...head,
      files: [file],
      measuredAt: new Date().toISOString(),
    });
    const job = ctx.service.improve('scan', file.path);
    const claimed = ctx.store.claim(job.repo)!;
    for (const stage of ['measuring', 'generating', 'verifying'] as const)
      ctx.store.update(claimed, stage);
    const artifact = {
      path: 'src/example.test.ts',
      content: 'fixed test bytes',
      before: file,
      after: { ...file, lines: { covered: 6, total: 6 } },
      ...head,
      threshold: 80,
    };
    ctx.store.update(claimed, 'publishing', { artifact });
    // Even a crash on the last retry must reconcile a PR already opened remotely.
    ctx.store.db.prepare('UPDATE jobs SET attempts=3 WHERE id=?').run(claimed.id);
    const remote = new Map([[claimed.id, 'https://github.com/example/repo/pull/1']]);
    unlock();
    peer.db.close();
    peer = new SqliteStore(ctx.dir);
    const resumed = peer.lockWorker();
    try {
      const never = async (): Promise<never> => {
        throw Error('Must resume without re-measuring or re-generating');
      };
      const worker = new Worker(
        { store: peer, repo: scan.repo, threshold: 80 },
        { head: never, checkout: never },
        { measure: never },
        { generate: never },
        {
          publish: async (j, a, saveVerifiedHead) => {
            saveVerifiedHead('tested');
            assert.deepEqual(a, artifact);
            return { state: 'open', url: remote.get(j.id)!, baseBranch: 'main', headSha: 'tested' };
          },
        },
      );
      await worker.tick();
      assert.equal(peer.get(job.id)!.stage, 'PR opened');
      assert.equal(peer.get(job.id)!.url, remote.get(job.id));
      assert.equal(peer.get(job.id)!.attempts, 4);
    } finally {
      resumed();
    }
  } finally {
    peer.db.close();
    ctx.close();
  }
});
test('a moved PR recovered after a restart keeps its URL and historical evidence without reopening or regenerating', async (t) => {
  const ctx = setup();
  t.after(() => ctx.close());
  const { service, store } = ctx;
  const target = 'src/postage.ts';
  const before = { path: target, lines: { covered: 4, total: 6 }, uncovered: [3, 6] };
  const after = { ...before, lines: { covered: 6, total: 6 }, uncovered: [] };
  const head = await ctx.fixture.head();
  service.scan();
  const scan = store.claim(service.repo)!;
  store.update(scan, 'measuring');
  store.finishScan(scan, {
    ...head,
    id: 'base',
    repo: service.repo,
    measuredAt: scan.updatedAt,
    files: [before],
  });
  service.improve('base', target);
  const job = store.claim(service.repo)!;
  for (const stage of ['measuring', 'generating', 'verifying'] as const) store.update(job, stage);
  store.update(job, 'publishing', {
    artifact: {
      ...head,
      before,
      after,
      path: 'src/postage.test.ts',
      content: 'saved bytes',
      threshold: 80,
    },
  });
  store.saveVerifiedHead(job, 'tested');
  const reopened = new SqliteStore(ctx.dir);
  t.after(() => reopened.close());
  const unlock = reopened.lockWorker();
  t.after(unlock);
  const remote = {
    url: 'https://github.com/example/repo/pull/7',
    jobId: job.id,
    target,
    baseBranch: 'main',
    headSha: 'changed',
  };
  const resumed = new CoverageService(service.repo, 80, 'github', reopened);
  const unexpected = async (): Promise<never> => {
    throw Error('Unexpected remeasurement or generation');
  };
  let recoveries = 0;
  const worker = new Worker(
    { store: reopened, repo: resumed.repo, threshold: resumed.threshold },
    { head: unexpected, checkout: unexpected },
    { measure: unexpected },
    { generate: unexpected },
    {
      openPulls: async () => [remote],
      async publish(recovered) {
        recoveries++;
        assert.equal(recovered.verifiedHeadSha, 'tested');
        return { ...remote, state: 'open' };
      },
    },
  );
  await worker.tick();
  assert.equal(recoveries, 1);
  const completed = resumed.status().jobs.find((j) => j.id === job.id)!;
  assert.equal(completed.stage, 'failed');
  assert.equal(completed.url, remote.url);
  assert.match(completed.reason!, /head differs/);
  assert.deepEqual(completed.result?.after, after.lines);
  const file = resumed.status().scan!.files[0];
  assert.ok(file);
  assert.equal(file.pull?.headSha, 'changed');
  assert.equal(file.pull?.verifiedHeadSha, 'tested');
  assert.equal(file.openPullUrl, remote.url);
  assert.deepEqual(file.lines, before.lines);
  assert.throws(() => resumed.improve('base', target), /already open/);
  assert.equal(await worker.tick(), false);
});

test('the verified test survives a failed PR lookup and worker restart without another model call', async () => {
  const ctx = setup();
  const target = 'src/postage.ts';
  const url = 'https://github.com/demo/parcel/pull/1';
  let verified = false,
    modelCalls = 0,
    publications = 0;
  const publisher: Publisher = {
    openPulls: async () => {
      if (verified) throw new Problem('transient', 'GitHub temporarily unavailable');
      return [];
    },
    async publish(_job, _artifact, saveVerifiedHead) {
      saveVerifiedHead('tested');
      publications++;
      return { state: 'open', url, baseBranch: 'main', headSha: 'tested' };
    },
  };
  const generator: Generator = {
    async generate(input) {
      modelCalls++;
      const tree = await ctx.fixture.checkout((await ctx.fixture.head()).sha);
      assert.equal(
        input.examples,
        'src/parcel.test.ts\n' + tree.get('src/parcel.test.ts')!.toString(),
      );
      return ctx.fixture.generate(input);
    },
  };
  const runner: Runner = {
    async measure(tree, placement) {
      const passed = [...tree.keys()].filter((path) => path.includes('.coverage-'));
      verified = passed.length > 0;
      return {
        files: [{ path: target, lines: { covered: verified ? 6 : 4, total: 6 }, uncovered: [] }],
        passed: [...passed, 'src/parcel.test.ts', 'package.json', 'src/label.ts'],
        testDestination: colocatedTest(placement),
      };
    },
  };
  try {
    const worker = new Worker(
      { store: ctx.store, repo: ctx.service.repo, threshold: ctx.service.threshold },
      ctx.fixture,
      runner,
      generator,
      publisher,
    );
    ctx.service.scan();
    await worker.tick();
    const job = ctx.service.improve(ctx.service.status().scan!.id, target);
    await worker.tick();
    const queued = ctx.store.get(job.id)!;
    assert.equal(queued.stage, 'queued');
    assert.equal(queued.artifact?.content, await ctx.fixture.generate({ path: target }));
    assert.deepEqual(queued.artifact?.after.lines, { covered: 6, total: 6 });
    assert.equal(publications, 0);

    const reopened = new SqliteStore(ctx.dir);
    const unlock = reopened.lockWorker();
    try {
      reopened.db.prepare('UPDATE jobs SET available=0 WHERE id=?').run(job.id);
      const resumed = new Worker(
        { store: reopened, repo: ctx.service.repo, threshold: 80 },
        ctx.fixture,
        runner,
        generator,
        {
          openPulls: async () => [],
          async publish(j, artifact, saveVerifiedHead) {
            assert.deepEqual(artifact, queued.artifact);
            return publisher.publish(j, artifact, saveVerifiedHead);
          },
        },
      );
      await resumed.tick();
      assert.equal(reopened.get(job.id)!.stage, 'PR opened');
      assert.equal(reopened.get(job.id)!.url, url);
      assert.equal(modelCalls, 1);
      assert.equal(publications, 1);
    } finally {
      unlock();
      reopened.close();
    }
  } finally {
    ctx.close();
  }
});

test('failed baseline, failed generator, non-execution and zero gain stop before publishing', async () => {
  for (const failure of [
    'baseline',
    'no destination',
    'invalid destination',
    'generation',
    'verification',
    'no assertion',
    'zero gain',
    'stale',
  ]) {
    const ctx = setup();
    try {
      const target = 'src/postage.ts';
      const measured = {
        files: [{ path: target, lines: { covered: 4, total: 6 }, uncovered: [3, 6] }],
        passed: ['src/parcel.test.ts'],
      };
      let scans = 0,
        modelCalls = 0;
      const runner: Runner = {
        measure: async (tree, placement) => {
          if (++scans === 2 && failure === 'baseline')
            throw new Problem('execution', 'Broken baseline');
          if (scans >= 3 && failure === 'verification')
            throw new Problem('candidate', 'Failed candidate');
          const destination = colocatedTest(placement);
          return {
            ...measured,
            testDestination:
              failure === 'no destination'
                ? null
                : failure === 'invalid destination' && destination
                  ? posix.join(target, posix.basename(destination))
                  : destination,
            passed:
              failure === 'no assertion'
                ? []
                : [...tree.keys()].filter((p) => p.endsWith('.test.ts')),
          };
        },
      };
      const generator: Generator = {
        generate: async (input) => {
          modelCalls++;
          if (failure === 'generation') throw new Problem('execution', 'CLI failed');
          return ctx.fixture.generate(input);
        },
      };
      let publications = 0;
      const worker = new Worker(
        { store: ctx.store, repo: ctx.service.repo, threshold: ctx.service.threshold },
        ctx.fixture,
        runner,
        generator,
        {
          publish: async () => {
            publications++;
            return null;
          },
        },
      );
      ctx.service.scan();
      await worker.tick();
      const job = ctx.service.improve(ctx.service.status().scan!.id, target);
      if (failure === 'stale')
        ctx.fixture.head = async () => ({ branch: 'main', sha: 'different' });
      await worker.tick();
      assert.equal(ctx.service.job(job.id).stage, 'failed');
      assert.match(
        ctx.service.job(job.id).reason!,
        {
          baseline: /baseline/,
          'no destination': /did not discover a new/,
          'invalid destination': /invalid generated test path/,
          generation: /CLI/,
          verification: /Failed candidate/,
          'no assertion': /did not execute/,
          'zero gain': /no covered/,
          stale: /Stale/,
        }[failure]!,
      );
      assert.equal(publications, 0);
      if (failure === 'no destination' || failure === 'invalid destination')
        assert.equal(modelCalls, 0);
      if (failure === 'verification' || failure === 'no assertion' || failure === 'zero gain')
        assert.equal(modelCalls, 3);
    } finally {
      ctx.close();
    }
  }
});
test('transient failures retry after a delay and stop on the third attempt', async () => {
  const ctx = setup();
  try {
    const job = ctx.service.scan();
    const down = async (): Promise<never> => {
      throw new Problem('transient', 'GitHub temporarily unavailable');
    };
    const worker = new Worker(
      { store: ctx.store, repo: ctx.service.repo, threshold: ctx.service.threshold },
      { head: down, checkout: down },
      { measure: down },
      { generate: down },
      { publish: down },
    );
    for (let attempt = 1; attempt <= 3; attempt++) {
      await worker.tick();
      const current = ctx.service.job(job.id);
      assert.equal(current.attempts, attempt);
      assert.equal(current.stage, attempt < 3 ? 'queued' : 'failed');
      assert.equal(await worker.tick(), false);
      ctx.store.db.prepare('UPDATE jobs SET available=0 WHERE id=?').run(job.id);
    }
  } finally {
    ctx.close();
  }
});

test('an open coverage PR blocks the same file across scans and releases it after closure', async () => {
  const ctx = setup();
  const target = 'src/postage.ts',
    other = 'src/zone.ts',
    url = 'https://github.com/demo/parcel/pull/7';
  let open = false,
    generated = 0,
    published = 0;
  let appearDuringGeneration = false;
  let remoteJob = 'previous-job';
  let head = await ctx.fixture.head();
  const tree = await ctx.fixture.checkout(head.sha);
  const runner: Runner = {
    async measure(tree, placement) {
      const passed = [...tree.keys()].filter((p) => p.includes('.coverage-'));
      return {
        files: [target, other].map((path) => ({
          path,
          lines: { covered: passed.length ? 6 : 4, total: 6 },
          uncovered: [],
        })),
        passed,
        testDestination: colocatedTest(placement),
      };
    },
  };
  const worker = new Worker(
    { store: ctx.store, repo: ctx.service.repo, threshold: ctx.service.threshold },
    { head: async () => head, checkout: async () => new Map(tree) },
    runner,
    {
      async generate(input) {
        generated++;
        if (appearDuringGeneration) open = true;
        return ctx.fixture.generate(input);
      },
    },
    {
      openPulls: async () =>
        open ? [{ target, jobId: remoteJob, url, baseBranch: 'main', headSha: 'tested' }] : [],
      async publish(job, _artifact, saveVerifiedHead) {
        saveVerifiedHead('tested');
        published++;
        remoteJob = job.id;
        open = true;
        return { state: 'open', url, baseBranch: 'main', headSha: 'tested' };
      },
    },
  );
  try {
    ctx.service.scan();
    await worker.tick();
    const first = ctx.service.status().scan!;
    const queued = ctx.service.improve(first.id, target);
    open = true;
    await worker.tick();
    assert.equal(ctx.service.job(queued.id).stage, 'PR already open');
    assert.equal(ctx.service.job(queued.id).url, url);
    assert.equal(generated, 0);
    head = { ...head, sha: 'new-default-branch-revision' };
    ctx.service.scan();
    await worker.tick();
    const scan = ctx.service.status().scan!;
    assert.notEqual(first.id, scan.id);
    assert.equal(scan.files.find((f) => f.path === target)?.openPullUrl, url);
    assert.equal(scan.files.find((f) => f.path === other)?.openPullUrl, null);
    assert.throws(() => ctx.service.improve(scan.id, target), /already open/);
    assert.equal(published, 0);
    open = false;
    ctx.service.scan();
    await worker.tick();
    const fresh = ctx.service.status().scan!;
    assert.equal(fresh.files.find((f) => f.path === target)?.openPullUrl, null);
    appearDuringGeneration = true;
    const racing = ctx.service.improve(fresh.id, target);
    await worker.tick();
    assert.equal(ctx.service.job(racing.id).stage, 'PR already open');
    assert.ok(ctx.service.job(racing.id).artifact);
    assert.equal(ctx.service.status().jobs.find((job) => job.id === racing.id)?.result, null);
    assert.equal(published, 0);
    // A job that linked someone else's PR cannot claim its verification evidence on a later delivery.
    ctx.store.replaceOpenPulls(ctx.service.repo, []);
    assert.equal(
      ctx.store.receivePullClosure(ctx.service.repo, 'peer-close', url, false, remoteJob),
      undefined,
    );
    open = false;
    appearDuringGeneration = false;
    ctx.service.scan();
    await worker.tick();
    const replacement = ctx.service.improve(ctx.service.status().scan!.id, target);
    await worker.tick();
    assert.equal(ctx.service.job(replacement.id).stage, 'PR opened');
    assert.equal(published, 1);
    assert.throws(() => ctx.service.improve(ctx.service.status().scan!.id, target), /already open/);
  } finally {
    ctx.close();
  }
});
