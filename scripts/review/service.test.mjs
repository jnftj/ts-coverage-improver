import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const service = fileURLToPath(new URL('../service.cjs', import.meta.url));
const exec = promisify(execFile);

async function fixture(t, port) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'coverage-service-')));
  const dist = join(directory, 'backend/dist/src');
  mkdirSync(dist, { recursive: true });
  const run = (action) =>
    exec(process.execPath, [service, action], {
      cwd: directory,
      env: { PATH: process.env.PATH },
      timeout: 35000,
    });
  t.after(async () => {
    try {
      await run('stop');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  writeFileSync(
    join(directory, '.env'),
    `PORT=${port}\nANTHROPIC_API_KEY=test-api-key\nANTHROPIC_AUTH_TOKEN=test-token\nCLAUDE_CODE_OAUTH_TOKEN=oauth-token\nCODEX_API_KEY=ambient-codex-key\n`,
  );
  writeFileSync(
    join(dist, 'server.js'),
    `
    const assert = require('node:assert/strict');
    const { appendFileSync } = require('node:fs');
    const { createServer } = require('node:http');
    assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
    assert.equal(process.env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.equal(process.env.CODEX_API_KEY, undefined);
    const server = createServer((_request, response) => response.end('test dashboard'));
    server.once('error', () => process.exit(78));
    server.listen(Number(process.env.PORT), '127.0.0.1', () => {
      appendFileSync('events', 'server started\\n');
      const { port } = server.address();
      process.send({ type: 'dashboard-ready', url: 'http://127.0.0.1:' + port });
      console.log('test server ready');
    });
    process.on('SIGTERM', () => server.close(() => appendFileSync('events', 'server stopped\\n')));
  `,
  );
  writeFileSync(
    join(dist, 'worker.js'),
    `
    const assert = require('node:assert/strict');
    const { appendFileSync, writeFileSync } = require('node:fs');
    const { DatabaseSync } = require('node:sqlite');
    assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
    assert.equal(process.env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.equal(process.env.CODEX_API_KEY, undefined);
    const lock = new DatabaseSync('worker.lock.sqlite');
    lock.exec('BEGIN IMMEDIATE');
    writeFileSync('supervisor.pid', String(process.ppid));
    appendFileSync('events', 'worker started\\n');
    process.send({ type: 'worker-ready' });
    const poll = setInterval(() => {}, 1000);
    process.on('SIGTERM', () => {
      clearInterval(poll);
      setTimeout(() => {
        lock.close();
        appendFileSync('events', 'worker stopped\\n');
      }, 200);
    });
  `,
  );
  return { directory, run };
}

test('the lifecycle shares one supervisor between starts, reports readiness, and waits for graceful shutdown', async (t) => {
  const { directory, run } = await fixture(t, 0);
  assert.match((await run('status')).stdout, /Service is stopped/);
  const started = await Promise.all([run('start'), run('start')]);
  const address = /Dashboard at (http:\/\/127\.0\.0\.1:[1-9]\d*)/;
  const url = address.exec(started[0].stdout)?.[1];
  assert.ok(url, started[0].stdout);
  assert.equal(address.exec(started[1].stdout)?.[1], url);
  const status = (await run('status')).stdout;
  assert.match(status, /Service is running/);
  assert.ok(status.includes(url));
  assert.equal(await (await fetch(url)).text(), 'test dashboard');
  assert.match((await run('logs')).stdout, /test server ready/);
  assert.match((await run('restart')).stdout, address);
  assert.match((await run('stop')).stdout, /Service stopped/);
  assert.match((await run('stop')).stdout, /Service is stopped/);
  for (const event of ['server started', 'worker started', 'server stopped', 'worker stopped']) {
    const events = readFileSync(join(directory, 'events'), 'utf8').split('\n');
    assert.equal(events.filter((line) => line === event).length, 2, event);
  }
});

test('the lifecycle clears stale control state and rejects another listener on the configured port', async (t) => {
  const listener = createServer((_request, response) => response.end('unrelated listener'));
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => listener.close(resolve)));
  const { directory, run } = await fixture(t, listener.address().port);
  const checkout = createHash('sha256').update(directory).digest('hex').slice(0, 32);
  const socket = join(`/tmp/tscoverage-${process.getuid()}`, checkout + '.sock');
  await run('status');
  writeFileSync(socket, 'stale');
  await assert.rejects(run('start'), /failed to start \(78\)/);
  await run('stop');
  assert.match((await run('status')).stdout, /Service is stopped/);
  const url = `http://127.0.0.1:${listener.address().port}`;
  assert.equal(await (await fetch(url)).text(), 'unrelated listener');
});

test('a killed supervisor releases both the dashboard port and worker lock for the next start', async (t) => {
  const listener = createServer();
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  const { directory, run } = await fixture(t, port);
  await run('start');
  const url = `http://127.0.0.1:${port}`;
  assert.equal(await (await fetch(url)).text(), 'test dashboard');
  const supervisor = Number(readFileSync(join(directory, 'supervisor.pid'), 'utf8'));
  assert.ok(Number.isSafeInteger(supervisor) && supervisor > 1);
  process.kill(supervisor, 'SIGKILL');

  const lock = new DatabaseSync(join(directory, 'worker.lock.sqlite'));
  try {
    const deadline = Date.now() + 5000;
    while (true) {
      try {
        lock.exec('BEGIN IMMEDIATE');
        break;
      } catch (error) {
        if (error.errcode !== 5 || Date.now() >= deadline) throw error;
        await delay(50);
      }
    }
  } finally {
    lock.close();
  }
  assert.match((await run('status')).stdout, /Service is stopped/);
  assert.ok((await run('start')).stdout.includes(url));
  assert.equal(await (await fetch(url)).text(), 'test dashboard');
  assert.notEqual(Number(readFileSync(join(directory, 'supervisor.pid'), 'utf8')), supervisor);
});

test(
  'a managed relay removes its own webhook when its supervisor channel closes',
  { timeout: 5000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'coverage-relay-disconnect-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    writeFileSync(
      join(directory, 'gh'),
      `#!/usr/bin/env node
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    if (args[0] === 'auth') return console.log('test-token');
    if (args.includes('--paginate')) return console.log('HTTP/2.0 200 mock\\n\\n');
    const method = args[args.indexOf('--method') + 1];
    const endpoint = args[args.indexOf('--method') + 2];
    fs.appendFileSync('operations', method + ' ' + endpoint + '\\n');
    if (method === 'POST') {
      fs.readFileSync(0);
      console.log('HTTP/2.0 201 mock\\n\\n' + JSON.stringify({ id: 73, ws_url: 'wss://webhook-forwarder.github.com/forward' }));
    } else {
      console.log('HTTP/2.0 204 mock\\n\\n');
    }
  `,
      { mode: 0o700 },
    );
    const preload = join(directory, 'websocket.cjs');
    writeFileSync(
      preload,
      `
    globalThis.WebSocket = class extends EventTarget {
      constructor() {
        super();
        setImmediate(() => process.send('hook-created'));
      }
      close() {}
    };
  `,
    );
    const script = fileURLToPath(new URL('../github-webhook.cjs', import.meta.url));
    const relay = fork(script, ['--managed'], {
      cwd: directory,
      env: {
        PATH: directory + ':' + process.env.PATH,
        REPO: 'owner/repo',
        GITHUB_WEBHOOK_SECRET: 'test-secret',
      },
      execArgv: ['--require', preload],
    });
    const exited = once(relay, 'exit');
    t.after(() => relay.kill('SIGTERM'));
    const ready = once(relay, 'message');
    await Promise.race([
      ready,
      exited.then(([code]) => {
        throw new Error(`Relay exited before creating its hook (${code}).`);
      }),
    ]);
    relay.disconnect();
    assert.deepEqual(await exited, [0, null]);
    assert.equal(
      readFileSync(join(directory, 'operations'), 'utf8'),
      'POST repos/owner/repo/hooks\nDELETE repos/owner/repo/hooks/73\n',
    );
  },
);
