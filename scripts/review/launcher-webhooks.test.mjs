import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv, promisify } from 'node:util';

const exec = promisify(execFile);
const secretSetup = resolve('scripts/webhook-secret.cjs');

test('setup generates one private signing secret and preserves it across runs', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'webhook-secret-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secretFile = join(dir, '.env.webhook');
  const configPath = join(dir, '.env');
  const config = 'GITHUB_WEBHOOK_SECRET=already-configured\n';
  writeFileSync(configPath, config);
  const setup = () => exec(process.execPath, [secretSetup], { cwd: dir });
  const output = await Promise.all([setup(), setup()]);
  const contents = readFileSync(secretFile, 'utf8');
  const { GITHUB_WEBHOOK_SECRET: secret } = parseEnv(contents);
  assert.ok(/^[0-9a-f]{64}$/.test(secret));
  for (const { stdout, stderr } of output) {
    assert.equal(stdout.includes(secret) || stderr.includes(secret), false);
  }
  if (process.platform !== 'win32') assert.equal(statSync(secretFile).mode & 0o777, 0o600);
  await setup();
  assert.equal(readFileSync(secretFile, 'utf8') === contents, true);
  assert.equal(readFileSync(configPath, 'utf8'), config);
});

test('the combined GitHub launcher isolates webhook relay credentials and shuts relays down with the app', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'launcher-webhooks-'));
  let child;
  let closed;
  try {
    mkdirSync(join(dir, 'backend/dist/src'), { recursive: true });
    mkdirSync(join(dir, 'scripts'));
    writeFileSync(
      join(dir, '.env'),
      [
        'WEBHOOK_PORT=5444',
        'GITHUB_TOKEN=test-worker-token',
        'GH_TOKEN=test-environment-token',
        'CODEX_API_KEY=test-provider-key',
        '',
      ].join('\n'),
    );
    await exec(process.execPath, [secretSetup], { cwd: dir });
    const install = (file, name, prelude = '') =>
      writeFileSync(
        join(dir, file),
        [
          'const fs = require("node:fs");',
          'const assert = require("node:assert/strict");',
          'const name = ' + name + ';',
          prelude,
          'process.on("SIGTERM", () => { fs.appendFileSync("stopped", name + "\\n"); process.exit(0); });',
          'fs.appendFileSync("started", name + "\\n");',
          'setInterval(() => {}, 1000);',
        ].join('\n'),
      );
    for (const service of ['server', 'worker']) {
      install(
        'backend/dist/src/' + service + '.js',
        JSON.stringify(service),
        service === 'server'
          ? [
              'assert.ok(fs.readFileSync(".env.webhook", "utf8") === "GITHUB_WEBHOOK_SECRET=" + process.env.GITHUB_WEBHOOK_SECRET + "\\n");',
              'const notify = (repo) => process.send({ type: "github-repository", repo });',
              'notify("Owner/Working");',
              'notify("owner/broken");',
              'notify("owner/working");',
              'const imports = setInterval(() => {',
              '  if (!fs.existsSync("imported")) return;',
              '  clearInterval(imports);',
              '  notify("Owner/Imported");',
              '  notify("owner/imported");',
              '  notify("owner/../invalid");',
              '}, 10);',
            ].join('\n')
          : 'assert.equal(process.env.GITHUB_WEBHOOK_SECRET, undefined);',
      );
    }
    install(
      'scripts/github-webhook.cjs',
      'process.env.REPO',
      [
        'assert.deepEqual(process.argv.slice(2), ["--managed"]);',
        'const keys = Object.keys(process.env).filter(key => key !== "__CF_USER_TEXT_ENCODING" && key !== "NODE_V8_COVERAGE");',
        'assert.deepEqual(keys.sort(),',
        '  ["GH_CONFIG_DIR", "GITHUB_WEBHOOK_SECRET", "HOME", "PATH", "REPO", "WEBHOOK_PORT", "XDG_CONFIG_HOME"]);',
        'assert.ok(fs.readFileSync(".env.webhook", "utf8") === "GITHUB_WEBHOOK_SECRET=" + process.env.GITHUB_WEBHOOK_SECRET + "\\n");',
        'assert.equal(process.env.WEBHOOK_PORT, "5444");',
        'if (name === "owner/broken") process.exit(9);',
      ].join('\n'),
    );

    child = spawn(process.execPath, [resolve('scripts/start.cjs')], {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        GH_CONFIG_DIR: join(dir, 'gh'),
        XDG_CONFIG_HOME: join(dir, 'config'),
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    closed = once(child, 'close');
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
    });
    const started = () =>
      existsSync(join(dir, 'started'))
        ? readFileSync(join(dir, 'started'), 'utf8').trim().split('\n').sort()
        : [];
    const deadline = Date.now() + 5000;
    const expected = ['owner/working', 'server', 'worker'];
    const failedRelay = 'Webhook relay for owner/broken exited (9).';
    while (
      child.exitCode === null &&
      Date.now() < deadline &&
      (started().length < expected.length || !stderr.includes(failedRelay))
    ) {
      await delay(10);
    }
    assert.deepEqual(started(), expected, stderr);
    assert.ok(stderr.includes(failedRelay), stderr);
    assert.equal(child.exitCode, null);
    writeFileSync(join(dir, 'imported'), '');
    const withImport = ['owner/imported', ...expected];
    while (
      child.exitCode === null &&
      Date.now() < deadline &&
      started().length < withImport.length
    ) {
      await delay(10);
    }
    assert.deepEqual(started(), withImport, stderr);

    child.kill('SIGTERM');
    assert.deepEqual(await closed, [0, null]);
    assert.deepEqual(
      readFileSync(join(dir, 'stopped'), 'utf8').trim().split('\n').sort(),
      withImport,
    );
  } finally {
    if (child?.exitCode === null) child.kill('SIGTERM');
    await closed;
    rmSync(dir, { recursive: true, force: true });
  }
});
