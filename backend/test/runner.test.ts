import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { runnerConfig } from '../src/infrastructure/config';
import { DockerRunner, runnerTimeout } from '../src/infrastructure/docker';
import { Fixture } from './fixture';
import { fetchPackages, npmDependencies } from '../src/infrastructure/packages';
import { WorkerResources } from '../src/infrastructure/resources';
import { Problem } from '../src/domain/errors';

const linux = { os: 'linux', cpu: 'x64', libc: 'glibc' };

test('runner settings and outer timeouts account for the maximum discovery phases', () => {
  const settings = runnerConfig({
    RUNNER_INSTALL_TIMEOUT_SECONDS: '5',
    RUNNER_SUITE_TIMEOUT_SECONDS: '11',
    RUNNER_DISCOVERY_TIMEOUT_SECONDS: '7',
    RUNNER_DOWNLOAD_TIMEOUT_SECONDS: '13',
    RUNNER_PIDS_LIMIT: '256',
    RUNNER_CPUS: '3',
    RUNNER_MEMORY_MIB: '2048',
    RUNNER_TMPFS_MIB: '900',
    RUNNER_JEST_WORKERS: '2',
    RUNNER_PACKAGE_CACHE_MIB: '0',
  });
  assert.deepEqual(settings, {
    installTimeoutMs: 5000,
    suiteTimeoutMs: 11000,
    discoveryTimeoutMs: 7000,
    downloadTimeoutMs: 13000,
    pids: 256,
    cpus: 3,
    memoryMiB: 2048,
    tmpfsMiB: 900,
    jestWorkers: 2,
    packageCacheMiB: 0,
  });
  assert.equal(runnerTimeout(settings, 'suite'), 38_000);
  assert.equal(runnerTimeout(settings, 'placement'), 45_000);
  assert.equal(runnerTimeout(settings, 'discovery'), 41_000);
});

test('bundled lock entries need no tarball and optional packages match the runner platform', () => {
  const integrity = 'sha512-' + createHash('sha512').update('canary').digest('base64');
  const locked = (name: string) => ({
    resolved: `https://registry.npmjs.org/${name}/-/${name}-1.0.0.tgz`,
    integrity,
  });
  const jest = { ...locked('jest'), version: '29.7.0' };
  const circus = { ...locked('jest-circus'), version: '29.7.0' };
  const packages = {
    '': {},
    'node_modules/jest': jest,
    'node_modules/jest-circus': circus,
    'node_modules/bundled': { inBundle: true },
    'node_modules/mac': { ...locked('mac'), optional: true, os: ['darwin'] },
    'node_modules/arm': { ...locked('arm'), optional: true, cpu: ['arm64'] },
    'node_modules/musl': { ...locked('musl'), optional: true, libc: 'musl' },
    'node_modules/gnu': { ...locked('gnu'), optional: true, cpu: ['!arm64'], libc: ['glibc'] },
  };
  const tree = new Map([
    ['package.json', Buffer.from('{}')],
    ['package-lock.json', Buffer.from(JSON.stringify({ lockfileVersion: 2, packages }))],
  ]);
  assert.deepEqual(
    npmDependencies(tree)(linux).map((entry) => entry.url),
    [jest.resolved, circus.resolved, locked('gnu').resolved],
  );
  tree.set(
    'package-lock.json',
    Buffer.from(
      JSON.stringify({
        lockfileVersion: 2,
        packages: { ...packages, 'node_modules/jest': { ...jest, version: '28.1.3' } },
      }),
    ),
  );
  assert.throws(() => npmDependencies(tree), /requires Jest 29\.5\.0/);
  for (const version of ['29.5.0', '29.6.0-rc.1', '29.5.0+local']) {
    tree.set(
      'package-lock.json',
      Buffer.from(
        JSON.stringify({
          lockfileVersion: 2,
          packages: { ...packages, 'node_modules/jest': { ...jest, version } },
        }),
      ),
    );
    assert.doesNotThrow(() => npmDependencies(tree));
  }
  for (const version of ['29.4.3', '29.5.0-rc.1', '29.5.0']) {
    tree.set(
      'package-lock.json',
      Buffer.from(
        JSON.stringify({
          lockfileVersion: 2,
          packages: { ...packages, 'node_modules/jest-circus': { ...circus, version } },
        }),
      ),
    );
    if (version === '29.5.0') assert.doesNotThrow(() => npmDependencies(tree));
    else assert.throws(() => npmDependencies(tree), /requires jest-circus 29\.5\.0/);
  }
});

test('the package cache verifies tarball integrity and avoids repeat registry requests', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tscoverage-package-cache-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const tarball = 'npm tarball bytes';
  const integrity = 'sha512-' + createHash('sha512').update(tarball).digest('base64');
  const entry = {
    version: '29.7.0',
    resolved: 'https://registry.npmjs.org/jest/-/jest-29.7.0.tgz',
    integrity,
  };
  const tree = new Map([
    ['package.json', Buffer.from('{}')],
    [
      'package-lock.json',
      Buffer.from(
        JSON.stringify({
          lockfileVersion: 3,
          packages: { 'node_modules/jest': entry, 'node_modules/jest-circus': entry },
        }),
      ),
    ],
  ]);
  const dependencies = npmDependencies(tree)(linux);
  const resources = new WorkerResources(dir);
  const settings = runnerConfig({});
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(tarball));
  for (let run = 0; run < 2; run++) {
    const runDir = await fetchPackages(dependencies, settings, resources);
    const [file] = readdirSync(runDir);
    assert.equal(statSync(join(runDir, file!)).nlink, 2);
    await rm(runDir, { force: true, recursive: true });
  }
  assert.equal(fetch.mock.callCount(), 1);

  fetch.mock.mockImplementation(async () => new Response('wrong tarball'));
  await assert.rejects(
    fetchPackages(dependencies, { ...settings, packageCacheMiB: 0 }, resources),
    /did not match its lockfile integrity hash/,
  );

  fetch.mock.mockImplementation(async () => new Response(null, { status: 404 }));
  await assert.rejects(
    fetchPackages(dependencies, { ...settings, packageCacheMiB: 0 }, resources),
    { code: 'execution', message: /HTTP 404/ },
  );

  const controller = new AbortController();
  let fetching!: () => void;
  const started = new Promise<void>((resolve) => {
    fetching = resolve;
  });
  fetch.mock.mockImplementation(async (_, options?: RequestInit) => {
    const signal = options?.signal;
    fetching();
    return new Promise<Response>((_, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const pending = fetchPackages(
    dependencies,
    { ...settings, packageCacheMiB: 0 },
    resources,
    controller.signal,
  );
  await started;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(readdirSync(resources.dir), []);
});

test(
  'aborting Docker measurement removes the running container and job scratch',
  { timeout: 30000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'tscoverage-runner-abort-'));
    t.after(() => rmSync(dir, { force: true, recursive: true }));
    const resources = new WorkerResources(dir);
    const fixture = new Fixture(process.cwd());
    const tree = await fixture.checkout((await fixture.head()).sha);
    tree.set(
      'src/slow.test.ts',
      Buffer.from(
        "test('slow', async () => { await new Promise(r => setTimeout(r, 60000)); }, 65000);",
      ),
    );
    const runner = new DockerRunner(process.env.REVIEW_RUNNER_IMAGE, resources);
    const controller = new AbortController();
    const exec = promisify(execFile);
    const running = runner.measure(tree, undefined, controller.signal);
    const cancelled = assert.rejects(running, { name: 'AbortError' });
    void cancelled.catch(() => {});
    let label: string | undefined;
    let active = false;
    try {
      const end = Date.now() + 20000;
      while (!active && Date.now() < end) {
        label ??= readdirSync(resources.dir).find((name) => name.startsWith('tscoverage-'));
        if (label) {
          const containers = await exec('docker', [
            'ps',
            '-q',
            '--filter',
            'label=tscoverage.run=' + label,
          ]);
          active = Boolean(containers.stdout.trim());
        }
        if (!active) await delay(100);
      }
    } finally {
      controller.abort();
      await cancelled;
    }
    assert.ok(active && label, 'Docker runner never started');
    assert.equal(
      (
        await exec('docker', ['ps', '-aq', '--filter', 'label=tscoverage.run=' + label])
      ).stdout.trim(),
      '',
    );
    assert.deepEqual(readdirSync(resources.dir), []);
  },
);

test('offline Jest discovers a free TSX destination and returns bounded suite failure details', async () => {
  const fixture = new Fixture(process.cwd());
  const tree = await fixture.checkout((await fixture.head()).sha);
  const target = 'src/app/[é]/page.tsx';
  tree.set(target, Buffer.from('export const label = (value: number) => value + 1;\n'));
  const runner = new DockerRunner(process.env.REVIEW_RUNNER_IMAGE);
  const report = await runner.measure(tree, { target, suffix: '12345678' });
  assert.equal(report.testDestination, 'src/app/[é]/page.test.tsx');
  assert.ok(report.passed.includes('src/parcel.test.ts'));

  tree.set(
    'src/broken.test.ts',
    Buffer.from("test('diagnostic canary', () => expect(1).toBe(2));"),
  );
  await assert.rejects(
    runner.measure(tree),
    (error) =>
      error instanceof Problem &&
      /full Jest suite failed/.test(error.message) &&
      typeof error.detail === 'string' &&
      Buffer.byteLength(error.detail) <= 8192 &&
      /diagnostic canary/.test(error.detail),
  );
});

test('suite timeout follows the configured limit and does not classify as a candidate failure', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tscoverage-runner-timeout-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const resources = new WorkerResources(dir);
  const fixture = new Fixture(process.cwd());
  const tree = await fixture.checkout((await fixture.head()).sha);
  tree.set(
    'src/slow.test.ts',
    Buffer.from(
      "test('slow', async () => { await new Promise(r => setTimeout(r, 1200)); expect(true).toBe(true); });",
    ),
  );
  assert.equal(runnerConfig({}).suiteTimeoutMs, 110_000);
  const runner = (seconds: string) =>
    new DockerRunner(
      process.env.REVIEW_RUNNER_IMAGE,
      resources,
      runnerConfig({ RUNNER_SUITE_TIMEOUT_SECONDS: seconds, RUNNER_JEST_WORKERS: '2' }),
    );
  await assert.rejects(
    runner('1').measure(tree, undefined, undefined, { destination: 'src/slow.test.ts' }),
    (error: unknown) =>
      error instanceof Problem &&
      error.code === 'execution' &&
      error.message.includes('suite exceeded its time limit') &&
      (error.detail ?? '').includes('Timed out after 1 seconds'),
  );
  const report = await runner('30').measure(tree);
  assert.ok(report.passed.includes('src/slow.test.ts'));
});

test('offline npm handles bundled dependencies and skips a platform-specific optional tarball', async (t) => {
  const workdir = mkdtempSync(join(tmpdir(), 'tscoverage-runner-bundle-'));
  t.after(() => rmSync(workdir, { force: true, recursive: true }));
  const packageDir = join(workdir, 'package');
  const nestedDir = join(packageDir, 'node_modules', 'coverage-bundled-child');
  mkdirSync(nestedDir, { recursive: true });
  const parent = 'coverage-test-bundled-parent';
  const child = 'coverage-bundled-child';
  const optional = 'coverage-test-skipped-optional';
  writeFileSync(
    join(nestedDir, 'package.json'),
    JSON.stringify({ name: child, version: '1.0.0', main: 'index.js' }),
  );
  writeFileSync(join(nestedDir, 'index.js'), 'module.exports = 7;');
  writeFileSync(
    join(packageDir, 'package.json'),
    JSON.stringify({
      name: parent,
      version: '1.0.0',
      main: 'index.js',
      types: 'index.d.ts',
      dependencies: { [child]: '1.0.0' },
      bundleDependencies: [child],
    }),
  );
  writeFileSync(join(packageDir, 'index.js'), `module.exports = require('${child}');`);
  writeFileSync(join(packageDir, 'index.d.ts'), 'declare const value: number; export = value;');
  await promisify(execFile)('tar', ['-czf', 'parent.tgz', 'package'], { cwd: workdir });
  const tarball = readFileSync(join(workdir, 'parent.tgz'));
  const integrity = 'sha512-' + createHash('sha512').update(tarball).digest('base64');
  const url = `https://registry.npmjs.org/${parent}/-/${parent}-1.0.0.tgz`;
  const originalFetch = globalThis.fetch;
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async (...args: Parameters<typeof globalThis.fetch>) => {
      assert.ok(!String(args[0]).includes(optional), 'optional tarball should not be fetched');
      return String(args[0]) === url
        ? new Response(new Uint8Array(tarball))
        : originalFetch(...args);
    },
  );

  const fixture = new Fixture(process.cwd());
  const tree = await fixture.checkout((await fixture.head()).sha);
  const manifest = JSON.parse(tree.get('package.json')!.toString());
  const lock = JSON.parse(tree.get('package-lock.json')!.toString());
  for (const root of [manifest, lock.packages['']]) {
    root.dependencies = { ...root.dependencies, [parent]: '1.0.0' };
    root.optionalDependencies = { ...root.optionalDependencies, [optional]: '1.0.0' };
  }
  lock.packages['node_modules/' + parent] = {
    version: '1.0.0',
    resolved: url,
    integrity,
    dependencies: { [child]: '1.0.0' },
    bundleDependencies: [child],
  };
  lock.packages[`node_modules/${parent}/node_modules/${child}`] = {
    version: '1.0.0',
    inBundle: true,
  };
  lock.packages['node_modules/' + optional] = {
    version: '1.0.0',
    integrity,
    optional: true,
    os: ['darwin'],
    resolved: `https://registry.npmjs.org/${optional}/-/${optional}-1.0.0.tgz`,
  };
  tree.set('package.json', Buffer.from(JSON.stringify(manifest)));
  tree.set('package-lock.json', Buffer.from(JSON.stringify(lock)));
  tree.set(
    'src/bundle.test.ts',
    Buffer.from(
      `import value from '${parent}'; test('bundled dependency is usable offline', () => expect(value).toBe(7));`,
    ),
  );
  const runner = new DockerRunner(process.env.REVIEW_RUNNER_IMAGE);
  const report = await runner.measure(tree).catch((error: unknown) => {
    if (error instanceof Problem) throw new Error(error.detail || error.message, { cause: error });
    throw error;
  });
  assert.ok(report.passed.includes('src/bundle.test.ts'));
  assert.ok(fetch.mock.calls.some(({ arguments: [input] }) => input === url));
});

test('placement discovery can reuse a baseline without running any tests', async () => {
  const fixture = new Fixture(process.cwd());
  const tree = await fixture.checkout((await fixture.head()).sha);
  const placement = { target: 'src/postage.ts', suffix: '12345678' };
  const runner = new DockerRunner(process.env.REVIEW_RUNNER_IMAGE);
  const baseline = await runner.measure(tree, placement);
  tree.set('src/failed.test.ts', Buffer.from("test('fails', () => expect(1).toBe(2));"));
  assert.equal(await runner.discoverDestination(tree, placement), baseline.testDestination);
  await assert.rejects(
    runner.measure(tree, undefined, undefined, { destination: 'src/failed.test.ts' }),
    {
      code: 'candidate',
    },
  );
});

test('a timed-out child cannot leave a grandchild process running', async (t) => {
  const workdir = mkdtempSync(join(tmpdir(), 'tscoverage-runner-group-'));
  t.after(() => rmSync(workdir, { force: true, recursive: true }));
  const ready = join(workdir, 'ready');
  const marker = join(workdir, 'marker');
  // The child acknowledges its startup before the deadline, then would write again after it.
  const script = `
    const fs = require('node:fs');
    fs.writeFileSync(${JSON.stringify(ready)}, '');
    setTimeout(() => fs.writeFileSync(${JSON.stringify(marker)}, ''), 1100);
  `;
  const parent = `
    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(script)}], { stdio: 'ignore' });
    setTimeout(() => {}, 3000);
  `;
  const caller = `
    require('./sandbox/child.cjs').runChild(process.execPath, ['-e', ${JSON.stringify(parent)}], { timeout: 900 })
      .catch(error => process.exitCode = error.code === 'CHILD_TIMEOUT' ? 3 : 4);
  `;
  await assert.rejects(promisify(execFile)(process.execPath, ['-e', caller]), { code: 3 });
  await delay(500);
  assert.deepEqual(readdirSync(workdir), ['ready']);
});

test('a successful child releases its process group and inherited output', async (t) => {
  const workdir = mkdtempSync(join(tmpdir(), 'tscoverage-runner-exit-'));
  t.after(() => rmSync(workdir, { force: true, recursive: true }));
  const marker = join(workdir, 'flow-complete');
  const script = 'setTimeout(() => {}, 5000);';
  const parent = [
    'const child = require("node:child_process").spawn(process.execPath,',
    "['-e', " + JSON.stringify(script) + "], { stdio: 'inherit' });",
    'child.unref();',
  ].join(' ');
  const caller = [
    "const { runChild } = require('./sandbox/child.cjs');",
    "runChild(process.execPath, ['-e', " + JSON.stringify(parent) + '], { timeout: 1000 }).then(',
    '  () => require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', ""));',
  ].join(' ');
  await promisify(execFile)(process.execPath, ['-e', caller]);
  assert.ok(readFileSync(marker));
});

test('an existing failing suite does not trigger candidate repair', async () => {
  const fixture = new Fixture(process.cwd());
  const tree = await fixture.checkout((await fixture.head()).sha);
  const destination = 'src/generated.test.ts';
  tree.set(destination, Buffer.from("test('passes', () => expect(1).toBe(1));"));
  tree.set('src/existing.test.ts', Buffer.from("test('fails', () => expect(1).toBe(2));"));
  const runner = new DockerRunner(process.env.REVIEW_RUNNER_IMAGE);
  await assert.rejects(runner.measure(tree, undefined, undefined, { destination }), {
    code: 'execution',
    message: 'An existing test failed during verification: src/existing.test.ts',
  });
});

test('candidate verification completes even if Jest has an open handle', async () => {
  const fixture = new Fixture(process.cwd());
  const tree = await fixture.checkout((await fixture.head()).sha);
  const destination = 'src/generated.test.ts';
  tree.set(
    destination,
    Buffer.from("test('passes', () => { setInterval(() => {}, 60_000); expect(1).toBe(1); });"),
  );
  const runner = new DockerRunner(
    process.env.REVIEW_RUNNER_IMAGE,
    undefined,
    runnerConfig({ RUNNER_SUITE_TIMEOUT_SECONDS: '15' }),
  );
  const measurement = await runner.measure(tree, undefined, undefined, { destination });
  assert.ok(measurement.passed.includes(destination));
});

test('a Docker cleanup failure preserves the measurement and its recovery receipt', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tscoverage-runner-cleanup-'));
  const resources = new WorkerResources(dir);
  const cleanup = t.mock.method(resources, 'releaseContainer', async () => {
    throw new Problem('transient', 'Docker cleanup unavailable');
  });
  t.after(async () => {
    cleanup.mock.restore();
    try {
      await resources.recover();
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
  const fixture = new Fixture(process.cwd());
  const tree = await fixture.checkout((await fixture.head()).sha);
  const runner = new DockerRunner(process.env.REVIEW_RUNNER_IMAGE, resources);
  const measurement = await runner.measure(tree);
  assert.ok(measurement.passed.includes('src/parcel.test.ts'));
  assert.equal(cleanup.mock.callCount(), 1);
  assert.equal(
    readdirSync(resources.dir).filter((name) => name.startsWith('tscoverage-')).length,
    1,
  );
});

test('Jest configuration errors have their own runner diagnostic', async () => {
  const fixture = new Fixture(process.cwd());
  const tree = await fixture.checkout((await fixture.head()).sha);
  tree.set('jest.config.js', Buffer.from('module.exports = {};'));
  const runner = new DockerRunner(process.env.REVIEW_RUNNER_IMAGE);
  await assert.rejects(runner.measure(tree), {
    code: 'execution',
    message: 'Jest configuration could not be loaded or timed out',
    detail: /Multiple configurations found/,
  });
});
