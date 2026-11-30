import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { generatedTest, generationContext } from '../src/application/generation-context';
import { runnerDiagnostic } from '../src/application/text';
import type { OperationalLogger } from '../src/application/operational-log';
import type { Generator, RunnerAdapter as Runner } from '../src/application/ports';
import { RepositoryDirectory } from '../src/application/repositories';
import { Worker } from '../src/application/worker';
import { Problem } from '../src/domain/errors';
import { safePath } from '../src/domain/paths';
import { parseRepositoryId } from '../src/domain/repository-id';
import { generatedTestInspector } from '../src/infrastructure/generated-test';
import { generationPrompt } from '../src/infrastructure/generation-prompt';
import { GitHub } from '../src/infrastructure/github';
import { SqliteStore } from '../src/infrastructure/sqlite';
import { createApi } from '../src/presentation/http';

const target = 'src/app/[id]/page.tsx';
const destination = 'src/app/[id]/page.test.tsx';
const head = { sha: 'commit-1', branch: 'main' };
const before = { path: target, lines: { covered: 1, total: 4 }, uncovered: [2, 3, 4] };
const after = { ...before, lines: { covered: 3, total: 4 }, uncovered: [3] };
const validTest =
  "import { page } from './page'; test('renders', () => expect(page()).toBe('ok'));";
const brokenTest = validTest.replace("toBe('ok')", "toBe('broken')");

test('repository paths accept common source names and report a rejected segment', () => {
  for (const path of [target, 'routes/$user.tsx', "src/à,b #a'b&.ts"]) {
    assert.equal(safePath(path), path);
  }
  for (const path of ['../secret.ts', 'foo/.GiT/bar', '/absolute.ts', 'bad\\file.ts', 'a//b']) {
    assert.throws(
      () => safePath(path),
      (error: unknown) => error instanceof Problem && error.message.includes(JSON.stringify(path)),
    );
  }
  for (const url of [
    'https://github.com/octo/demo/tree/main',
    'http://www.github.com/octo/demo/pulls',
    'www.github.com/octo/demo',
    'git@github.com:octo/demo.git',
  ]) {
    assert.equal(parseRepositoryId(url), 'octo/demo');
  }
  assert.throws(() => parseRepositoryId('https://github.com.attacker.test/octo/demo'));
});

test('generation context includes local imports and windows around late uncovered lines', () => {
  const source = [
    "import {dep} from './dep.js';",
    ...Array.from(
      { length: 1600 },
      (_, i) => '// A long source comment ' + i + ' ' + 'x'.repeat(32),
    ),
    'export const last = dep();',
  ].join('\n');
  const tree = new Map([
    ['src/source.ts', Buffer.from(source)],
    ['src/dep.ts', Buffer.from('export const dep = () => 1;')],
  ]);
  const context = generationContext(tree, 'src/source.ts', [1602], generatedTestInspector.imports);
  assert.equal(context.shortenedSource, true);
  assert.match(context.source, /export const last = dep/);
  assert.ok(Buffer.byteLength(context.source) <= 40_000);
  assert.deepEqual(context.dependencies, [
    { path: 'src/dep.ts', source: 'export const dep = () => 1;' },
  ]);
});

test('the generation prompt explains when the excerpt budget left out every uncovered line', () => {
  const path = 'src/large.ts';
  const contents = '// ' + 'x'.repeat(41_000);
  const context = generationContext(new Map([[path, Buffer.from(contents)]]), path, [1]);
  const prompt = generationPrompt({ path, destination, examples: '', ...context });
  assert.match(prompt, /excerpt budget left out all uncovered lines/);
});

test('a single TypeScript or JavaScript fence is unwrapped and mixed output is rejected', () => {
  const fence = '```';
  for (const format of ['tsx', 'ts', 'typescript', 'jsx', 'js', 'javascript'])
    assert.equal(generatedTest(fence + format + '\n' + validTest + '\n' + fence), validTest);
  assert.throws(
    () => generatedTest('Here is the test\n' + fence + '\n' + validTest + '\n' + fence),
    /invalid test file/,
  );
});

function setup(t: { after(callback: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'review-improvement-'));
  const store = new SqliteStore(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const directory = new RepositoryDirectory(store, 80);
  const repo = store.register({ id: 'example/dashboard', mode: 'github' }).id;
  const service = directory.service(repo);
  const context = { store, repo, threshold: 80 };
  const tree = new Map([[target, Buffer.from("export const page = () => {\n  return 'ok';\n};")]]);
  const source = {
    async head() {
      return head;
    },
    async checkout() {
      return tree;
    },
  };
  return { context, directory, repo, service, source, store };
}

test('worker repairs failed verification and publishes a dry-run only after approval', async (t) => {
  const { context, directory, service, source, store } = setup(t);
  let measurements = 0;
  const runner: Runner = {
    async measure(tree, placement) {
      measurements++;
      const candidate = tree.get(destination);
      if (candidate?.toString() === brokenTest)
        throw new Problem(
          'candidate',
          'Jest suite failed',
          undefined,
          'early setup output\n' + '…'.repeat(4000) + '\nExpected: broken; Received: ok',
        );
      return {
        files: [candidate ? after : before],
        passed: candidate ? [destination] : [],
        hasBranchCoverage: true,
        ...(placement && { testDestination: destination }),
      };
    },
  };
  const requests: Parameters<Generator['generate']>[0][] = [];
  let publications = 0;
  const worker = new Worker(
    context,
    source,
    runner,
    {
      async generate(input) {
        requests.push(input);
        return requests.length === 1 ? brokenTest : validTest;
      },
    },
    {
      async publish(_job, _artifact, saveVerifiedHead) {
        publications++;
        saveVerifiedHead('proposal');
        return {
          state: 'open',
          headSha: 'proposal',
          baseBranch: 'main',
          url: 'https://github.com/example/dashboard/pull/1',
        };
      },
    },
    { candidateInspector: generatedTestInspector },
  );

  service.scan();
  await worker.tick();
  const first = service.status().scan;
  assert.ok(first);
  service.scan();
  await worker.tick();
  assert.equal(measurements, 1);
  service.scan(true);
  await worker.tick();
  assert.equal(measurements, 2);
  const scan = service.status().scan;
  assert.ok(scan);
  assert.notEqual(scan.id, first.id);

  const job = service.improve(scan.id, target, true);
  await worker.tick();
  assert.equal(store.get(job.id)?.stage, 'preview ready');
  assert.equal(store.get(job.id)?.repairRounds, 1);
  assert.equal(store.get(job.id)?.artifact?.path, destination);
  assert.equal(requests[1]?.previousTest, brokenTest);
  assert.match(requests[1]?.verificationError ?? '', /Expected: broken; Received: ok$/);
  assert.doesNotMatch(requests[1]?.verificationError ?? '', /early setup output/);
  assert.equal(publications, 0);

  directory.publishPreview(job.id);
  await worker.tick();
  assert.equal(store.get(job.id)?.stage, 'PR opened');
  assert.equal(publications, 1);
  assert.equal(requests.length, 2);
});

for (const [code, message, name] of [
  [
    'execution',
    'An existing test failed during verification: src/existing.test.ts',
    'worker does not regenerate after an existing test fails',
  ],
  [
    'candidate',
    'Jest suite failed',
    'worker stores the final Jest diagnostic after exhausting repairs',
  ],
] as const) {
  test(name, async (t) => {
    const { context, service, source, store } = setup(t);
    let generations = 0;
    const worker = new Worker(
      context,
      source,
      {
        async measure(tree, placement) {
          if (tree.has(destination))
            throw new Problem(
              code,
              message,
              undefined,
              'early detail\n' +
                '…'.repeat(4000) +
                '\n\x1b[31mJest diagnostic summary\x1b[0m\ntoken: ghp_abcdefghijklmnopqrst',
            );
          return {
            files: [before],
            passed: [],
            ...(placement && { testDestination: destination }),
          };
        },
      },
      {
        async generate() {
          generations++;
          return validTest;
        },
      },
      {
        async publish() {
          throw Error('unreachable');
        },
      },
      code === 'candidate' ? { repairRounds: 0 } : {},
    );
    service.scan();
    await worker.tick();
    const job = service.improve(service.status().scan!.id, target, true);
    await worker.tick();
    const failed = store.get(job.id);
    assert.equal(generations, 1);
    assert.equal(failed?.stage, 'failed');
    assert.match(failed?.detail ?? '', /Jest diagnostic summary\ntoken: \[redacted\]$/);
    assert.doesNotMatch(failed?.detail ?? '', /early detail|ghp_|\x1b/);
    assert.ok(Buffer.byteLength(failed?.detail ?? '') <= 8192);
  });
}

test('runner diagnostics retain authentication diffs and code frames while redacting credentials', () => {
  const runnerOutput = [
    '-   "token": "abc",',
    '> 12 |     const token = service.sign(user);',
    'SyntaxError: Unexpected token: punc (.)',
  ].join('\n');
  assert.equal(runnerDiagnostic(runnerOutput), runnerOutput);
  assert.equal(
    runnerDiagnostic(runnerOutput + '\nghp_abcdefghijklmnopqrst'),
    runnerOutput + '\n[redacted]',
  );
});

test('the worker rejects import-only gains while the target still has uncovered function lines', async (t) => {
  const { context, service, source, store } = setup(t);
  const worker = new Worker(
    context,
    source,
    {
      async measure(tree, placement) {
        return tree.has(destination)
          ? {
              files: [{ ...before, lines: { covered: 2, total: 4 }, uncovered: [2, 3] }],
              passed: [destination],
            }
          : { files: [before], passed: [], ...(placement && { testDestination: destination }) };
      },
    },
    {
      async generate() {
        return "import { page } from './page'; test('example', () => { void page; expect(true).toBe(true); });";
      },
    },
    {
      async publish() {
        throw Error('unreachable');
      },
    },
    { candidateInspector: generatedTestInspector, repairRounds: 0 },
  );
  service.scan();
  await worker.tick();
  const job = service.improve(service.status().scan!.id, target, true);
  await worker.tick();
  assert.equal(store.get(job.id)?.stage, 'failed');
  assert.match(store.get(job.id)?.reason ?? '', /no covered lines inside a target function/);
});

test('a matching scan baseline skips full measurement before candidate verification', async (t) => {
  const { context, service, source, store } = setup(t);
  let baselines = 0;
  let discoveries = 0;
  let verifications = 0;
  const runner: Runner = {
    baselineKey: 'image/settings',
    async measure(_tree, placement, _signal, mode) {
      if (mode?.destination === destination) {
        verifications++;
        return { files: [after], passed: [destination], coverageBudget: 'met' };
      }
      baselines++;
      return {
        files: [before],
        passed: [],
        coverageBudget: 'unmet',
        ...(placement && { testDestination: destination }),
      };
    },
    async discoverDestination() {
      discoveries++;
      return destination;
    },
  };
  const worker = new Worker(
    context,
    source,
    runner,
    {
      async generate() {
        return validTest;
      },
    },
    {
      async publish() {
        throw Error('unreachable');
      },
    },
  );
  service.scan();
  await worker.tick();
  const scan = service.status().scan!;
  assert.deepEqual(store.scanBaseline(scan.id), {
    runnerKey: runner.baselineKey,
    passed: [],
    coverageBudget: 'unmet',
  });
  const job = service.improve(scan.id, target, true);
  await worker.tick();
  assert.equal(store.get(job.id)?.stage, 'preview ready');
  assert.deepEqual(store.get(job.id)?.artifact?.coverageBudget, { before: 'unmet', after: 'met' });
  assert.deepEqual([baselines, discoveries, verifications], [1, 1, 1]);
});

test('generation excerpts only advertise uncovered lines that appear in disjoint windows', () => {
  const source = Array.from({ length: 1000 }, (_, i) => `// ${i} ${'x'.repeat(50)}`).join('\n');
  const uncovered = Array.from({ length: 1000 }, (_, i) => i + 1);
  const context = generationContext(
    new Map([['src/large.ts', Buffer.from(source)]]),
    'src/large.ts',
    uncovered,
  );
  const windows = [...context.source.matchAll(/^Lines (\d+)–(\d+):$/gm)];
  assert.equal(windows.length, 8);
  let previousEnd = 0;
  const shown: number[] = [];
  for (const [, start, end] of windows) {
    assert.ok(Number(start) > previousEnd);
    for (let line = Number(start); line <= Number(end); line++) shown.push(line);
    previousEnd = Number(end);
  }
  assert.deepEqual(context.uncovered, shown);
  assert.ok(context.uncovered.length < uncovered.length);
});

test('unexpected worker errors reach the logger with their stack', async (t) => {
  const { context, service, source, store } = setup(t);
  const entries: Parameters<OperationalLogger['log']>[] = [];
  const worker = new Worker(
    context,
    source,
    {
      async measure() {
        throw new Error('unexpected measure');
      },
    },
    {
      async generate() {
        throw Error('unreachable');
      },
    },
    {
      async publish() {
        return null;
      },
    },
    {
      logger: {
        log(...args) {
          entries.push(args);
        },
      },
    },
  );
  const job = service.scan();
  await worker.tick();
  const failure = entries.find(([, event]) => event === 'job.unexpected_failure');
  assert.equal(failure?.[2]?.jobId, job.id);
  assert.match(failure?.[3] instanceof Error ? (failure[3].stack ?? '') : '', /unexpected measure/);
  assert.equal(store.get(job.id)?.stage, 'failed');
});

test('a failed failure checkpoint is logged and the next worker can recover the claim', async (t) => {
  const { context, service, source, store } = setup(t);
  const errors: unknown[] = [];
  const worker = new Worker(
    context,
    source,
    {
      async measure() {
        throw new Problem('execution', 'Jest failed');
      },
    },
    {
      async generate() {
        throw Error('unreachable');
      },
    },
    {
      async publish() {
        return null;
      },
    },
    {
      logger: {
        log(_level, event, _fields, error) {
          if (event === 'job.failure_checkpoint_failed') errors.push(error);
        },
      },
    },
  );
  const update = store.update.bind(store);
  const lost = new Error('Job claim lost');
  t.mock.method(store, 'update', (...args: Parameters<typeof store.update>) => {
    if (args[1] === 'failed') throw lost;
    return update(...args);
  });
  const job = service.scan();
  await assert.rejects(worker.tick(), (error: unknown) => error === lost);
  assert.deepEqual(errors, [lost]);
  assert.equal(store.get(job.id)?.stage, 'measuring');

  const release = store.lockWorker();
  try {
    assert.equal(store.get(job.id)?.stage, 'queued');
  } finally {
    release();
  }
});

test(
  'worker aborts running measurement and releases the claim on a cancellation request',
  { timeout: 5000 },
  async (t) => {
    const { context, directory, service, source, store } = setup(t);
    let begin!: () => void;
    const measuring = new Promise<void>((resolve) => {
      begin = resolve;
    });
    const worker = new Worker(
      context,
      source,
      {
        async measure(_tree, _placement, signal) {
          begin();
          assert.ok(signal);
          return new Promise((_, reject) => {
            const deadline = setTimeout(
              () => reject(Error('Cancellation was not observed')),
              2_000,
            );
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(deadline);
                reject(signal.reason);
              },
              { once: true },
            );
          });
        },
      },
      {
        async generate() {
          throw Error('unreachable');
        },
      },
      {
        async publish() {
          return null;
        },
      },
    );
    const job = service.scan();
    const running = worker.tick();
    await measuring;
    assert.equal(store.get(job.id)?.stage, 'measuring');
    directory.cancel(job.id);
    await running;
    assert.equal(store.get(job.id)?.stage, 'cancelled');
    assert.equal(store.latestScan(context.repo), undefined);
    assert.equal(store.claim(context.repo), undefined);
  },
);

test('API namespaced routes guard writes and expose health, force scan, cancellation and removal', async (t) => {
  const { directory, repo, store } = setup(t);
  const app = await createApi(directory);
  t.after(() => app.close());
  const fastify = app.getHttpAdapter().getInstance();
  const repository = '/api/repositories/' + encodeURIComponent(repo);
  const request = (
    method: 'GET' | 'PUT' | 'DELETE' | 'POST',
    url: string,
    payload?: object,
    origin?: string,
  ) =>
    fastify.inject({
      method,
      url,
      payload,
      headers: { host: 'localhost', ...(origin && { origin }) },
    });
  await app.init();
  assert.deepEqual((await request('GET', '/api/health')).json(), { status: 'ok' });
  assert.equal(
    (
      await request(
        'PUT',
        repository + '/coverage-target',
        { threshold: 95 },
        'https://elsewhere.test',
      )
    ).statusCode,
    403,
  );
  assert.equal(
    (await request('PUT', repository + '/coverage-target', { threshold: 95 })).statusCode,
    200,
  );
  const queued = await request('POST', repository + '/scans', { force: true });
  assert.equal(queued.statusCode, 202);
  const { jobId } = queued.json<{ jobId: string }>();
  assert.equal(store.get(jobId)?.force, true);
  assert.equal((await request('DELETE', '/api/jobs/' + jobId)).statusCode, 204);
  assert.equal(store.get(jobId)?.stage, 'cancelled');
  assert.equal(
    (await request('DELETE', repository, undefined, 'https://elsewhere.test')).statusCode,
    403,
  );
  assert.equal((await request('DELETE', repository)).statusCode, 204);
  assert.equal((await request('GET', repository + '/coverage')).statusCode, 404);
});

test('GitHub write permission failure is actionable', async () => {
  const github = new GitHub('example/dashboard', 'token', async (_url, request) => {
    if (request?.method === 'POST') return Response.json({}, { status: 403 });
    assert.equal(new Headers(request?.headers).has('Content-Type'), false);
    return Response.json({ tree: { sha: 'tree' }, parents: [] });
  });
  const artifact = { ...head, path: destination, content: validTest, before, after, threshold: 80 };
  await assert.rejects(
    github.publish(
      {
        id: 'job',
        repo: 'example/dashboard',
        kind: 'improvement',
        stage: 'publishing',
        scanId: 'scan',
        target,
        createdAt: '',
        updatedAt: '',
        attempts: 1,
        reason: null,
        url: null,
        artifact,
      },
      artifact,
      () => {},
    ),
    /no push access/,
  );
});
