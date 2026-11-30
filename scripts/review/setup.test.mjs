import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import setup from '../setup.cjs';

test('the setup launcher uses the installed nvm pin before the active Node and falls back to PATH', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-setup-node-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const launcher = fileURLToPath(new URL('../with-node.sh', import.meta.url));
  const version = readFileSync(new URL('../../.nvmrc', import.meta.url), 'utf8').trim();
  const home = join(dir, 'test home');
  const nvm = join(dir, 'custom nvm');
  const activeBin = join(dir, 'active');
  const customBin = join(nvm, 'versions', 'node', 'v' + version, 'bin');
  const defaultBin = join(home, '.nvm', 'versions', 'node', 'v' + version, 'bin');
  for (const bin of [activeBin, customBin, defaultBin]) {
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, 'node'),
      '#!/bin/sh\nif [ "$1" = --version ]; then echo v' +
        version +
        '; exit; fi\nprintf "%s\\n" "$0" "$PATH" "$@"\n',
      {
        mode: 0o755,
      },
    );
  }
  const path = [activeBin, '/usr/bin', '/bin'].join(':');
  const launch = (nvmDir) =>
    execFileSync('sh', [launcher, 'path with spaces.cjs', 'status'], {
      env: { HOME: home, NVM_DIR: nvmDir, PATH: path },
      encoding: 'utf8',
    })
      .trimEnd()
      .split('\n');
  const args = ['path with spaces.cjs', 'status'];
  assert.deepEqual(launch(nvm), [join(customBin, 'node'), customBin + ':' + path, ...args]);
  assert.deepEqual(launch(''), [join(defaultBin, 'node'), defaultBin + ':' + path, ...args]);
  assert.deepEqual(launch(join(dir, 'missing')), [join(activeBin, 'node'), path, ...args]);
  writeFileSync(join(activeBin, 'node'), '#!/bin/sh\necho v20.0.0\n', { mode: 0o755 });
  assert.throws(
    () => launch(join(dir, 'missing')),
    (error) => String(error.stderr).includes('Use Node ' + version + ' or newer. Found v20.0.0.'),
  );
});

test('setup offers installed providers and persists a deterministic noninteractive choice', async () => {
  let prompts = 0;
  const ask = async () => ['9', '2'][prompts++];
  assert.equal(
    await setup.chooseProvider(['codex', 'claude'], undefined, undefined, ask),
    'claude',
  );
  assert.equal(prompts, 2);
  assert.equal(await setup.chooseProvider(['codex', 'claude'], 'codex', 'claude'), 'codex');
  assert.equal(await setup.chooseProvider(['codex', 'claude'], undefined, 'claude'), 'claude');
  assert.equal(await setup.chooseProvider(['codex']), 'codex');
  await assert.rejects(setup.chooseProvider([]), /Install an AI CLI/);
  await assert.rejects(setup.chooseProvider(['codex', 'claude']), /Both CLIs are available/);
  await assert.rejects(
    setup.chooseProvider(['codex'], undefined, 'claude'),
    /was selected previously/,
  );
  await assert.rejects(setup.chooseProvider(['codex'], 'claude'), /unavailable on PATH/);
  await assert.rejects(setup.chooseProvider(['codex'], 'unknown'), /AI_PROVIDER=codex/);
  assert.equal(setup.versionAtLeast('22.23.4', '22.23.5'), false);
  assert.equal(setup.versionAtLeast('22.23.5', '22.23.5'), true);
  assert.equal(setup.versionAtLeast('24.0.0', '22.23.5'), true);
});

test('setup preserves existing environment settings when saving the selected provider', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-setup-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, '.env');
  const original = [
    '# User configuration',
    'PORT=4321',
    'AI_PROVIDER=codex',
    'MULTILINE="Line 1',
    'AI_PROVIDER=inside-quoted-value',
    'Line 3"',
    'COVERAGE_THRESHOLD=90',
    '',
  ].join('\n');
  writeFileSync(file, original);
  setup.saveProvider(file, original, 'claude');
  const saved = readFileSync(file, 'utf8');
  assert.equal(saved, original.replace('AI_PROVIDER=codex', 'AI_PROVIDER=claude'));
  assert.equal(parseEnv(saved).AI_PROVIDER, 'claude');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const inode = statSync(file).ino;
  setup.saveProvider(file, saved, 'claude');
  assert.equal(statSync(file).ino, inode);
  const fresh = join(dir, '.env.new');
  setup.saveProvider(fresh, '', 'codex', 'codex:0.167.0');
  assert.equal(readFileSync(fresh, 'utf8'), 'AI_PROVIDER=codex\nAI_CLI_VERSION=codex:0.167.0\n');
});

test('setup subprocesses use saved profiles and keep the webhook secret with the service', () => {
  const env = {
    HOME: '/local/profile',
    CLAUDE_CONFIG_DIR: '/local/claude',
    CODEX_API_KEY: 'synthetic',
    OPENAI_API_KEY: 'synthetic',
    ANTHROPIC_API_KEY: 'synthetic',
    ANTHROPIC_AUTH_TOKEN: 'synthetic',
    CLAUDE_CODE_OAUTH_TOKEN: 'synthetic',
    GH_TOKEN: 'synthetic',
    GITHUB_WEBHOOK_SECRET: 'synthetic',
  };
  const expected = {
    HOME: '/local/profile',
    CLAUDE_CONFIG_DIR: '/local/claude',
    BUILDKIT_PROGRESS: 'plain',
  };
  assert.deepEqual(setup.setupEnvironment(false, env), expected);
  assert.deepEqual(setup.setupEnvironment(true, env), {
    ...expected,
    GITHUB_WEBHOOK_SECRET: 'synthetic',
  });
});
