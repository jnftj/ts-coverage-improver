import { runnerImageTag } from '../../backend/dist/src/infrastructure/runner-image.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const { DockerRunner } = require('../../backend/dist/src/infrastructure/docker.js');
const { Fixture } = require('../../backend/dist/test/fixture.js');

test('individual service launchers strip ambient credentials and give the webhook secret only to the API', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'credential-boundary-'));
  const childDir = join(dir, 'backend/dist/src');
  const ambient = {
    GITHUB_TOKEN: 'review-github',
    GH_TOKEN: 'review-gh',
    CODEX_API_KEY: 'review-codex',
    OPENAI_API_KEY: 'review-openai',
    ANTHROPIC_API_KEY: 'review-anthropic-key',
    ANTHROPIC_AUTH_TOKEN: 'review-anthropic-token',
    CLAUDE_CODE_OAUTH_TOKEN: 'review-claude-token',
  };
  const signingSecret = 'review-webhook';
  try {
    mkdirSync(childDir, { recursive: true });
    for (const name of ['server', 'worker']) {
      const expectedSecret = name === 'server' ? JSON.stringify(signingSecret) : 'undefined';
      writeFileSync(
        join(childDir, name + '.js'),
        `
        const assert = require('node:assert/strict');
        for (const key of ${JSON.stringify(Object.keys(ambient))}) {
          assert.ok(!(key in process.env), key + ' reached the service');
        }
        assert.ok(process.env.GITHUB_WEBHOOK_SECRET === ${expectedSecret}, 'unexpected webhook secret');
      `,
      );
      await exec(process.execPath, [resolve('scripts/start.cjs'), name], {
        cwd: dir,
        env: { PATH: process.env.PATH, ...ambient, GITHUB_WEBHOOK_SECRET: signingSecret },
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('repository tests run non-root and offline without credentials or a Docker socket', async () => {
  const repo = new Fixture(process.cwd()),
    tree = await repo.checkout((await repo.head()).sha);
  tree.set(
    'src/isolation.test.js',
    Buffer.from(`
    const { existsSync, readFileSync } = require('node:fs');
    test('runtime boundaries',()=>{
      expect(process.getuid()).toBe(1000);
      expect(process.env.GITHUB_TOKEN).toBeUndefined();
      expect(process.env.CODEX_API_KEY).toBeUndefined();
      expect(existsSync('/var/run/docker.sock')).toBe(false);
      expect(Object.values(require('node:os').networkInterfaces()).flat().every(address=>address.internal)).toBe(true);
      expect(readFileSync('/proc/self/status','utf8')).toMatch(/^CapEff:\\s+0+$/m);
      const mounts=readFileSync('/proc/mounts','utf8').split('\\n').map(l=>l.split(' '));
      for(const path of ['/','/packages']) expect(mounts.find(m=>m[1]===path)[3].split(',')).toContain('ro');
    });`),
  );
  const result = await new DockerRunner(process.env.REVIEW_RUNNER_IMAGE).measure(tree);
  assert.ok(result.passed.includes('src/isolation.test.js'));
});

test('worker restart reconciles a labeled container and its recorded scratch directory', async () => {
  const { WorkerResources } = require('../../backend/dist/src/infrastructure/resources.js');
  const dir = mkdtempSync(join(tmpdir(), 'worker-recovery-'));
  const resources = new WorkerResources(dir);
  const name = resources.reserveContainer(),
    packages = resources.packages();
  try {
    await exec('docker', [
      'run',
      '--pull=never',
      '-d',
      '--network=none',
      '--read-only',
      '--name',
      name,
      '--label',
      'tscoverage.run=' + name,
      process.env.REVIEW_RUNNER_IMAGE ?? runnerImageTag(),
      'sleep',
      '45',
    ]);
    await new WorkerResources(dir).recover();
    assert.equal(
      (await exec('docker', ['ps', '-aq', '--filter', 'name=^/' + name + '$'])).stdout.trim(),
      '',
    );
    assert.throws(() => readFileSync(packages), /ENOENT/);
  } finally {
    await exec('docker', ['rm', '-f', name]).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GitHub CLI browser authentication reuses the saved account and strips credential overrides', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'github-cli-auth-'));
  const ambient = {
    GH_TOKEN: 'env-token',
    GITHUB_TOKEN: 'repo-token',
    GH_DEBUG: 'api',
    CODEX_API_KEY: 'provider',
    ANTHROPIC_API_KEY: 'provider',
    CLAUDE_CODE_OAUTH_TOKEN: 'provider',
    GITHUB_WEBHOOK_SECRET: 'webhook',
  };
  try {
    writeFileSync(
      join(dir, 'gh'),
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (${JSON.stringify(Object.keys(ambient))}.some(key => key in process.env)) process.exit(20);
if (args.join(' ') === 'api --hostname github.com user --jq .login' && fs.existsSync('logged-in')) console.log('demo-user');
else if (args.join(' ') === 'auth login --hostname github.com --git-protocol https --web') fs.appendFileSync('logged-in', 'login\\n');
else process.exit(1);
`,
      { mode: 0o755 },
    );
    const auth = () =>
      exec(process.execPath, [resolve('scripts/github-cli.cjs')], {
        cwd: dir,
        env: { PATH: dir + delimiter + process.env.PATH, ...ambient },
      });
    assert.equal((await auth()).stdout.trim(), 'Authenticated as demo-user');
    assert.equal((await auth()).stdout.trim(), 'Authenticated as demo-user');
    assert.equal(readFileSync(join(dir, 'logged-in'), 'utf8'), 'login\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GitHub CLI relay preserves signed webhook bytes and only deletes the hook it created', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'github-cli-webhook-'));
  const launch = (extra = {}, args = []) =>
    exec(
      process.execPath,
      ['--require', './relay.cjs', resolve('scripts/github-webhook.cjs'), ...args],
      {
        cwd: dir,
        env: {
          PATH: dir + delimiter + process.env.PATH,
          REPO: 'owner/repo',
          WEBHOOK_PORT: '12345',
          GITHUB_WEBHOOK_SECRET: 'fake-hook-secret',
          GH_TOKEN: 'env-token',
          GH_DEBUG: 'api',
          ...extra,
        },
        timeout: 8000,
      },
    );
  try {
    writeFileSync(
      join(dir, 'gh'),
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const { GH_TOKEN, GH_DEBUG, GITHUB_WEBHOOK_SECRET, SIMULATE_EXISTING, SIMULATE_HOST,
  SIMULATE_DISCONNECT, SIMULATE_API_FAILURE, SIMULATE_HEARTBEAT } = process.env;
if (GH_TOKEN || GH_DEBUG || GITHUB_WEBHOOK_SECRET || args.includes('fake-hook-secret')) process.exit(20);
function response(code, body = '', headers = '') {
  if (!args.includes('--include')) process.exit(20);
  process.stdout.write('HTTP/2.0 ' + code + ' mock\\nContent-Type: application/json\\r\\n' + headers + '\\r\\n' + body);
  if (code >= 400) process.exitCode = 1;
}
if (args[0] === 'auth') {
  const renewed = SIMULATE_API_FAILURE === 'signin-resumed' &&
    fs.readFileSync('operations', 'utf8').startsWith('LIST');
  console.log(renewed ? 'renewed-account-token' : 'fake-account-token');
} else if (args.includes('--paginate')) {
  fs.appendFileSync('operations', 'LIST\\n');
  const operations = fs.readFileSync('operations', 'utf8');
  if (SIMULATE_API_FAILURE === 'denied') return response(403, '{"message":"private failure details"}');
  if (SIMULATE_API_FAILURE === 'unauthenticated') process.exit(4);
  if (SIMULATE_API_FAILURE === 'signin-resumed' && operations === 'LIST\\n') return response(401);
  if (operations === 'LIST\\n') {
    if (SIMULATE_API_FAILURE === 'list-network') {
      // The first page arrived before a transport failure on the next page.
      response(200, '42\\n');
      process.exitCode = 1;
      return;
    }
    if (SIMULATE_API_FAILURE === 'list-throttled-date') {
      return response(429, '', 'Retry-After: ' + new Date(2000000120000).toUTCString() + '\\r\\n');
    }
    if (SIMULATE_API_FAILURE === 'list-throttled-reset') {
      return response(403, '', 'X-RateLimit-Remaining: 0\\r\\nX-RateLimit-Reset: 2000000120\\r\\n');
    }
  }
  let ids = '';
  if (SIMULATE_EXISTING || (SIMULATE_DISCONNECT === 'competing' && operations.includes('DELETE'))) ids = '42';
  if (SIMULATE_API_FAILURE === 'post-unconfirmed' && operations.includes('POST')) ids = '73';
  response(200, ids);
} else {
  const [, , host, , method, path] = args;
  if (host !== 'github.com') process.exit(20);
  const input = args.includes('--input') ? JSON.parse(fs.readFileSync(0, 'utf8')) : null;
  const assert = require('node:assert/strict');
  fs.appendFileSync('operations', method + ' ' + path + '\\n');
  if (method === 'POST' && path === 'repos/owner/repo/hooks') {
    assert.deepEqual(input, { name: 'cli', events: ['push', 'pull_request'], active: false,
      config: { content_type: 'json', insecure_ssl: '0', secret: 'fake-hook-secret' } });
    const created = fs.readFileSync('operations', 'utf8').split('POST repos/owner/repo/hooks\\n').length - 1;
    if (SIMULATE_API_FAILURE === 'post-unconfirmed') process.exit(1);
    if (SIMULATE_API_FAILURE === 'create-503' && created === 1) return response(503);
    const id = SIMULATE_DISCONNECT || SIMULATE_HEARTBEAT || SIMULATE_API_FAILURE === 'activate-503' ? 72 + created : 73;
    response(201, JSON.stringify({ id, ws_url: 'wss://' + (SIMULATE_HOST || 'webhook-forwarder.github.com') + '/forward?hook_id=' + id }));
  } else if (method === 'PATCH') {
    assert.deepEqual(input, { active: true });
    response(SIMULATE_API_FAILURE === 'activate-503' && path.endsWith('/73') ? 503 : 200);
  } else if (method === 'POST' && path.endsWith('/73/pings') && SIMULATE_HEARTBEAT === 'missing-hook') {
    const pings = fs.readFileSync('operations', 'utf8').split('POST ' + path + '\\n').length - 1;
    response(pings === 1 ? 204 : 404);
  } else if (method === 'DELETE' && path.endsWith('/73') &&
      (SIMULATE_DISCONNECT === 'already-removed' || SIMULATE_HEARTBEAT === 'missing-hook')) {
    response(404);
  } else if (method === 'DELETE' && path.endsWith('/73') && ['deferred-cleanup', 'cleanup-throttled'].includes(SIMULATE_DISCONNECT)) {
    const deletions = fs.readFileSync('operations', 'utf8').split('DELETE ' + path + '\\n').length - 1;
    if (deletions > 1) return response(204);
    if (SIMULATE_DISCONNECT === 'cleanup-throttled') return response(429, '', 'Retry-After: 90\\r\\n');
    response(503);
  } else {
    response(204);
  }
}
`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(dir, 'relay.cjs'),
      `
const assert = require('node:assert/strict');
const body = Buffer.from('{ "zen": "signed bytes" }');
const { SIMULATE_DISCONNECT, SIMULATE_API_FAILURE, SIMULATE_REFUSAL, SIMULATE_HEARTBEAT } = process.env;
const responseStatus = SIMULATE_REFUSAL ? 403 : 202;
if (SIMULATE_API_FAILURE?.startsWith('list-throttled-')) Date.now = () => 2000000000000;
if (SIMULATE_HEARTBEAT) {
  const schedule = globalThis.setTimeout;
  globalThis.setTimeout = (callback, delay, ...args) => schedule(callback,
    delay === 60000 || delay === 20000 ? 100 : delay, ...args);
}
if (['repeat', 'deferred-cleanup', 'cleanup-throttled', 'already-removed', 'long-outage'].includes(SIMULATE_DISCONNECT) || SIMULATE_API_FAILURE || SIMULATE_HEARTBEAT) {
  const fs = require('node:fs');
  const timers = require('node:timers/promises');
  const sleep = timers.setTimeout;
  timers.setTimeout = (delay, value, options) => {
    fs.appendFileSync('delays', delay + '\\n');
    return sleep(0, value, options);
  };
}
let connections = 0;
globalThis.WebSocket = class extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  constructor(url, options) {
    super();
    this.connection = ++connections;
    assert.equal(String(url), 'wss://webhook-forwarder.github.com/forward?hook_id=' + (72 + this.connection));
    assert.deepEqual(options.headers, {
      Authorization: SIMULATE_API_FAILURE === 'signin-resumed' ? 'renewed-account-token' : 'fake-account-token',
    });
    assert.equal(process.env.RELAY_TEST_UNRELATED_SECRET, undefined);
    setImmediate(() => {
      this.dispatchEvent(new Event('open'));
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
        body: body.toString('base64'),
        header: { 'X-GitHub-Event': ['ping'], 'X-Hub-Signature-256': ['sha256=fake-signature'] },
      }) }));
    });
  }
  send(serialized) {
    assert.deepEqual(JSON.parse(serialized), { Status: responseStatus, Header: {}, Body: '' });
    if (SIMULATE_REFUSAL) return;
    // The old socket stays open and receives no further events in both heartbeat cases.
    if (SIMULATE_HEARTBEAT && this.connection === 1) return;
    setImmediate(() => {
      const dropped = SIMULATE_DISCONNECT && this.connection === 1 || SIMULATE_DISCONNECT === 'repeat' ||
        (SIMULATE_DISCONNECT === 'long-outage' && this.connection < 9);
      if (dropped) {
        this.dispatchEvent(new Event('error'));
        this.dispatchEvent(new Event('close'));
        if (SIMULATE_DISCONNECT !== 'stop') return;
        return setImmediate(() => process.kill(process.pid, 'SIGTERM'));
      }
      process.kill(process.pid, 'SIGTERM');
    });
  }
  heartbeat = setInterval(() => {}, 1000);
  close() { clearInterval(this.heartbeat); }
};
globalThis.fetch = async (url, request) => {
  assert.equal(url, 'http://127.0.0.1:12345/webhooks/github');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.get('x-hub-signature-256'), 'sha256=fake-signature');
  assert.deepEqual(request.body, body);
  return new Response(null, { status: responseStatus });
};
`,
    );
    const operations = () => readFileSync(join(dir, 'operations'), 'utf8').trim().split('\n');
    await assert.rejects(launch({ SIMULATE_EXISTING: '1' }), /webhook already exists/);
    assert.deepEqual(operations(), ['LIST']);

    const first = await launch();
    assert.match(first.stdout, /Signed ping accepted/);
    assert.doesNotMatch(first.stdout + first.stderr, /fake-hook-secret|fake-account-token/);
    const normal = [
      'LIST',
      'POST repos/owner/repo/hooks',
      'PATCH repos/owner/repo/hooks/73',
      'POST repos/owner/repo/hooks/73/pings',
      'DELETE repos/owner/repo/hooks/73',
    ];
    assert.deepEqual(operations(), ['LIST', ...normal]);
    await launch();
    assert.deepEqual(operations(), ['LIST', ...normal, ...normal]);

    await assert.rejects(
      launch({ SIMULATE_HOST: 'example.test' }),
      /unexpected webhook relay address/,
    );
    assert.deepEqual(operations().slice(-3), [
      'LIST',
      'POST repos/owner/repo/hooks',
      'DELETE repos/owner/repo/hooks/73',
    ]);

    writeFileSync(join(dir, 'operations'), '');
    const reconnected = await launch({ SIMULATE_DISCONNECT: 'recover' });
    assert.equal(reconnected.stdout.match(/Signed ping accepted/g)?.length, 2);
    assert.match(reconnected.stderr, /Retrying.*in 1 second/);
    assert.deepEqual(operations(), [
      ...normal,
      ...normal.map((operation) => operation.replace('/73', '/74')),
    ]);

    writeFileSync(join(dir, 'operations'), '');
    writeFileSync(join(dir, '.env'), 'RELAY_TEST_UNRELATED_SECRET=unrelated-secret\n');
    await launch({ SIMULATE_DISCONNECT: 'stop' }, ['--managed']);
    assert.deepEqual(operations(), normal);

    writeFileSync(join(dir, 'operations'), '');
    await assert.rejects(
      launch({ SIMULATE_DISCONNECT: 'competing' }, ['--managed']),
      /webhook already exists/,
    );
    assert.deepEqual(operations(), [...normal, 'LIST']);

    writeFileSync(join(dir, 'operations'), '');
    await launch({ SIMULATE_DISCONNECT: 'deferred-cleanup' }, ['--managed']);
    assert.deepEqual(operations(), [
      ...normal,
      normal.at(-1),
      ...normal.map((operation) => operation.replace('/73', '/74')),
    ]);
    assert.equal(readFileSync(join(dir, 'delays'), 'utf8'), '1000\n2000\n');

    const reset = () => {
      writeFileSync(join(dir, 'operations'), '');
      writeFileSync(join(dir, 'delays'), '');
    };
    const delays = () => readFileSync(join(dir, 'delays'), 'utf8');
    const completedSessions = (ids) =>
      ids.flatMap((id) => normal.map((operation) => operation.replace('/73', '/' + id)));
    const standaloneDelays = '1000\n2000\n4000\n8000\n16000\n30000\n';

    for (const scenario of ['missing-hook', 'missing-delivery']) {
      reset();
      const heartbeat = await launch({ SIMULATE_HEARTBEAT: scenario }, ['--managed']);
      assert.equal(heartbeat.stdout.match(/Signed ping accepted/g)?.length, 2);
      assert.match(
        heartbeat.stderr,
        scenario === 'missing-hook'
          ? /pings failed. GitHub returned HTTP 404/
          : /Signed heartbeat ping did not reach/,
      );
      assert.deepEqual(operations(), [
        ...normal.slice(0, -1),
        normal.at(-2),
        normal.at(-1),
        ...(scenario === 'missing-hook' ? ['LIST'] : []),
        ...completedSessions([74]),
      ]);
      assert.equal(delays(), '1000\n');
    }

    reset();
    await launch({ SIMULATE_DISCONNECT: 'already-removed' }, ['--managed']);
    assert.deepEqual(operations(), [...normal, 'LIST', ...completedSessions([74])]);
    assert.equal(delays(), '1000\n');

    reset();
    await launch({ SIMULATE_DISCONNECT: 'cleanup-throttled' }, ['--managed']);
    assert.deepEqual(operations(), [...normal, normal.at(-1), ...completedSessions([74])]);
    assert.equal(delays(), '1000\n90000\n');

    reset();
    const afterOutage = await launch({ SIMULATE_DISCONNECT: 'long-outage' }, ['--managed']);
    assert.equal(afterOutage.stdout.match(/Signed ping accepted/g)?.length, 9);
    assert.deepEqual(operations(), completedSessions([73, 74, 75, 76, 77, 78, 79, 80, 81]));
    assert.equal(delays(), standaloneDelays + '30000\n30000\n');

    reset();
    await launch({ SIMULATE_API_FAILURE: 'list-network' }, ['--managed']);
    assert.deepEqual(operations(), ['LIST', ...normal]);
    assert.equal(delays(), '1000\n');

    for (const failure of ['list-throttled-date', 'list-throttled-reset']) {
      reset();
      await launch({ SIMULATE_API_FAILURE: failure }, ['--managed']);
      assert.deepEqual(operations(), ['LIST', ...normal]);
      assert.equal(delays(), '120000\n');
    }

    reset();
    await launch({ SIMULATE_API_FAILURE: 'create-503' }, ['--managed']);
    assert.deepEqual(operations(), [...normal.slice(0, 2), ...normal]);
    assert.equal(delays(), '1000\n');

    reset();
    await launch({ SIMULATE_API_FAILURE: 'activate-503' }, ['--managed']);
    assert.deepEqual(operations(), [
      ...normal.filter((operation) => !operation.endsWith('/pings')),
      ...completedSessions([74]),
    ]);
    assert.equal(delays(), '1000\n');

    reset();
    await assert.rejects(
      launch({ SIMULATE_API_FAILURE: 'post-unconfirmed' }, ['--managed']),
      /webhook already exists/,
    );
    assert.deepEqual(operations(), ['LIST', 'POST repos/owner/repo/hooks', 'LIST']);
    assert.equal(delays(), '1000\n');

    reset();
    await assert.rejects(launch({ SIMULATE_API_FAILURE: 'denied' }, ['--managed']), (error) => {
      assert.match(error.stderr, /GitHub returned HTTP 403/);
      assert.doesNotMatch(error.stderr, /private failure details/);
      return true;
    });
    assert.deepEqual(operations(), ['LIST']);
    assert.equal(delays(), '');

    reset();
    await assert.rejects(
      launch({ SIMULATE_API_FAILURE: 'unauthenticated' }),
      /GitHub CLI authentication is unavailable/,
    );
    assert.deepEqual(operations(), ['LIST']);
    assert.equal(delays(), '');

    reset();
    const resumed = await launch({ SIMULATE_API_FAILURE: 'signin-resumed' }, ['--managed']);
    assert.match(resumed.stdout, /Signed ping accepted/);
    assert.deepEqual(operations(), ['LIST', ...normal]);
    assert.equal(delays(), '1000\n');

    writeFileSync(join(dir, 'operations'), '');
    await assert.rejects(
      launch({ SIMULATE_REFUSAL: '1' }, ['--managed']),
      /HTTP 403 for the signed ping/,
    );
    assert.deepEqual(operations(), normal);

    reset();
    rmSync(join(dir, '.env'));
    await assert.rejects(launch({ SIMULATE_DISCONNECT: 'repeat' }), /Retry limit reached/);
    assert.deepEqual(operations(), completedSessions([73, 74, 75, 76, 77, 78, 79]));
    assert.equal(delays(), standaloneDelays);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the launcher restarts a crashed API independently and stops on permanent configuration errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'launcher-recovery-'));
  const childDir = join(dir, 'backend/dist/src');
  const launch = (...services) =>
    exec(process.execPath, [resolve('scripts/start.cjs'), ...services], {
      cwd: dir,
      env: { PATH: process.env.PATH },
      timeout: 10000,
    });
  try {
    mkdirSync(childDir, { recursive: true });
    writeFileSync(
      join(childDir, 'worker.js'),
      `
      require('node:fs').appendFileSync('worker-starts', 'start\\n');
      setInterval(() => {}, 1000);
    `,
    );
    writeFileSync(
      join(childDir, 'server.js'),
      `
      const fs = require('node:fs');
      if (!fs.existsSync('api-restarts')) {
        fs.writeFileSync('api-restarts', 'crashed');
        process.kill(process.pid, 'SIGKILL');
      }
      fs.appendFileSync('api-restarts', '-recovered');
    `,
    );
    await launch();
    assert.equal(readFileSync(join(dir, 'api-restarts'), 'utf8'), 'crashed-recovered');
    assert.equal(readFileSync(join(dir, 'worker-starts'), 'utf8'), 'start\n');
    writeFileSync(
      join(childDir, 'server.js'),
      "require('node:fs').appendFileSync('config-attempts','1');process.exitCode=78;",
    );
    await assert.rejects(launch('server'), { code: 78 });
    assert.equal(readFileSync(join(dir, 'config-attempts'), 'utf8'), '1');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
