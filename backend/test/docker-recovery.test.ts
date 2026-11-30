import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net, { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SqliteStore } from '../src/infrastructure/sqlite';
import { WorkerResources } from '../src/infrastructure/resources';

test('an unavailable Docker engine preserves cleanup receipts and the live API until interrupted work resumes', async (t) => {
  const workingDir = mkdtempSync(join(tmpdir(), 'coverage-docker-recovery-'));
  t.after(() => rmSync(workingDir, { recursive: true, force: true }));
  // The real launcher reads .env from its cwd. Give the test an independent installation.
  symlinkSync(resolve('backend'), join(workingDir, 'backend'), 'dir');
  const dir = join(workingDir, 'data');
  const repo = 'demo/parcel';
  const store = new SqliteStore(dir);
  const file = { path: 'src/postage.ts', lines: { covered: 4, total: 6 }, uncovered: [3, 6] };
  const artifact = {
    path: 'src/postage.coverage-recovery.test.ts',
    content: 'saved verified test',
    before: file,
    after: { ...file, lines: { covered: 6, total: 6 }, uncovered: [] },
    sha: 'verified-base',
    branch: 'main',
    threshold: 80,
  };
  store.register({ id: repo, mode: 'github' });
  const job = store.enqueue(repo, 'improvement', { target: file.path });
  const running = store.claim(repo)!;
  for (const stage of ['measuring', 'generating', 'verifying'] as const)
    store.update(running, stage);
  store.update(running, 'publishing', { artifact });
  store.close();

  const resources = new WorkerResources(dir);
  const receipt = join(resources.dir, resources.reserveContainer());
  const docker = join(workingDir, 'docker');
  writeFileSync(
    docker,
    `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] !== 'ps') process.exit(2);
if (process.env.GITHUB_TOKEN || process.env.CODEX_API_KEY) fs.writeFileSync('credential-leak', 'true');
if (!fs.existsSync('engine-ready')) {
  fs.appendFileSync('engine-unavailable', 'attempt\\n');
  process.exit(1);
}
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(workingDir, 'gh'),
    `#!/usr/bin/env node
const fs = require('node:fs');
console.log(fs.existsSync('auth-restored') ? 'saved-test-login' : 'expired-test-login');
`,
    {
      mode: 0o700,
    },
  );
  const fakeGitHub = join(workingDir, 'fake-github.cjs');
  const pull = {
    state: 'open',
    html_url: 'https://github.com/demo/parcel/pull/1',
    base: { ref: 'main' },
    head: { sha: 'verified-proposal', ref: 'coverage/job-' + job.id, repo: { full_name: repo } },
  };
  writeFileSync(
    fakeGitHub,
    `
const fetchLocal = globalThis.fetch;
globalThis.fetch = (url, options) => {
  const { hostname, pathname, searchParams } = new URL(url);
  if (hostname !== 'api.github.com') return fetchLocal(url, options);
  const credential = options.headers.Authorization;
  if (pathname === '/user' && ['Bearer saved-test-login', 'Bearer expired-test-login'].includes(credential))
    return Response.json({ login: 'demo' });
  if (credential !== 'Bearer saved-test-login') return new Response(null, {status:401});
  if (pathname.endsWith('/pulls')) return Response.json(searchParams.has('head') ? [${JSON.stringify(pull)}] : []);
  if (pathname.endsWith('/git/commits/verified-base')) return Response.json({ tree: { sha: 'base-tree' } });
  if (pathname.endsWith('/git/commits/verified-proposal'))
    return Response.json({ tree: { sha: 'proposal-tree' }, parents: [{ sha: 'verified-base' }] });
  if (pathname.endsWith('/git/trees')) return Response.json({ sha: 'proposal-tree' });
  if (pathname.includes('/labels')) return Response.json({});
  throw Error('Unexpected GitHub call');
};
`,
  );

  const reservation = net.createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address() as AddressInfo;
  await new Promise<void>((done) => reservation.close(() => done()));
  const launcher = spawn(process.execPath, [resolve('scripts/start.cjs')], {
    cwd: workingDir,
    env: {
      GITHUB_TOKEN: 'synthetic-worker-token',
      NODE_OPTIONS: '--require=' + fakeGitHub,
      CODEX_API_KEY: 'synthetic-generator-key',
      PORT: String(port),
      DATA_DIR: dir,
      PATH: workingDir + delimiter + process.env.PATH,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stopped = once(launcher, 'exit');
  let logs = '';
  for (const output of [launcher.stdout, launcher.stderr]) {
    output.on('data', (part) => {
      logs += part;
    });
  }
  try {
    async function waitFor(condition: () => boolean | Promise<boolean>) {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        assert.equal(launcher.exitCode, null, logs);
        if (await condition()) return;
        await delay(50);
      }
      assert.fail('Timed out waiting for launcher recovery. ' + logs);
    }
    // The supervisor must detect the first failure and leave the API accepting requests.
    await waitFor(
      () =>
        logs.includes('Dashboard at ') &&
        logs.includes('worker exited') &&
        existsSync(join(workingDir, 'engine-unavailable')),
    );
    const jobUrl = 'http://127.0.0.1:' + port + '/api/jobs/' + job.id;
    const queued = await fetch(jobUrl);
    assert.equal(queued.status, 200);
    assert.equal(((await queued.json()) as { stage: string }).stage, 'queued');
    assert.equal(existsSync(receipt), true);

    writeFileSync(join(workingDir, 'engine-ready'), '');
    const connectionUrl = 'http://127.0.0.1:' + port + '/api/github/connection';
    await waitFor(async () => {
      const connection = await fetch(connectionUrl).then((res) => res.json());
      return connection.state === 'sign-in-required';
    });
    const paused = await fetch(jobUrl).then((res) => res.json());
    assert.equal(paused.stage, 'queued');
    assert.match(paused.reason, /Reconnect GitHub from the dashboard/);
    assert.deepEqual(paused.result.after, artifact.after.lines);
    writeFileSync(join(workingDir, 'auth-restored'), '');
    await waitFor(async () => {
      const response = await fetch(jobUrl);
      assert.equal(response.status, 200);
      const status = (await response.json()) as { stage: string; reason?: string };
      assert.notEqual(status.stage, 'failed', status.reason);
      return status.stage === 'PR opened';
    });
    assert.equal(existsSync(receipt), false);
    assert.equal(existsSync(join(workingDir, 'credential-leak')), false);
    assert.equal(
      logs.match(/Dashboard at /g)?.length,
      1,
      'The API should stay up throughout recovery',
    );
    const result = await fetch(jobUrl).then((response) => response.json());
    assert.equal(result.url, pull.html_url);
    assert.deepEqual(result.result.after, artifact.after.lines);
    assert.equal((await fetch(connectionUrl).then((res) => res.json())).state, 'connected');
  } finally {
    launcher.kill('SIGTERM');
    await stopped;
  }
});
