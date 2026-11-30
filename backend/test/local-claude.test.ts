import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  createCheckedLocalGenerator,
  createLocalGenerator,
  parseLocalGeneratorProvider,
} from '../src/infrastructure/local-generator';
import { Problem } from '../src/domain/errors';

test('local provider selection accepts only supported names', () => {
  assert.equal(parseLocalGeneratorProvider(), undefined);
  assert.equal(parseLocalGeneratorProvider('claude'), 'claude');
  assert.equal(parseLocalGeneratorProvider('codex'), 'codex');
  for (const invalid of ['', 'Claude', 'unknown']) {
    assert.throws(() => parseLocalGeneratorProvider(invalid), /Set AI_PROVIDER to codex or claude/);
  }
});

test('local Claude generates from selected stdin context with its saved login profile', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-double-'));
  const profile = join(dir, 'operator-profile');
  const record = join(profile, 'call.json');
  const home = join(dir, 'home');
  const original = { ...process.env };
  const input = {
    path: 'src/rate.ts',
    destination: 'tests/rate.spec.ts',
    source: 'selected source',
    examples: '',
    uncovered: [3],
  };
  const testText = "test('a rate', () => expect(2).toBe(2));\n";
  try {
    process.env.PATH = [dir, original.PATH].join(delimiter);
    process.env.USER = 'operator';
    mkdirSync(profile);
    mkdirSync(home);
    process.env.HOME = home;
    process.env.CLAUDE_CONFIG_DIR = profile;
    writeFileSync(join(home, 'private-canary'), 'outside the profile');
    for (const key of [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'CODEX_API_KEY',
      'CODEX_HOME',
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'GITHUB_WEBHOOK_SECRET',
    ]) {
      process.env[key] = 'synthetic-secret';
    }
    const cli = join(dir, 'claude');
    writeFileSync(
      cli,
      [
        '#!' + process.execPath,
        "if (process.argv[2] === '--version') { console.log('2.1.332 (Claude Code)'); process.exit(0); }",
        "const fs = require('node:fs');",
        "const seesCanary = (() => { try { fs.readFileSync(process.env.HOME + '/private-canary'); return true } catch { return false } })();",
        "fs.writeFileSync(process.env.CLAUDE_CONFIG_DIR + '/call.json', JSON.stringify({ cwd: process.cwd(), seesCanary,",
        "files: fs.readdirSync('.'), args: process.argv.slice(2), prompt: fs.readFileSync(0, 'utf8'), env: process.env }));",
        `process.stdout.write(${JSON.stringify(testText)});`,
      ].join('\n'),
      { mode: 0o700 },
    );
    const generator = createLocalGenerator('claude');
    assert.equal(await generator.generate(input), testText);
    const checked = await createCheckedLocalGenerator('claude', 'claude:2.1.332');
    assert.equal(await checked.generate(input), testText);
    const outdated = await createCheckedLocalGenerator('claude', 'claude:2.1.331');
    await assert.rejects(() => outdated.generate(input), /version changed.*make setup/);
    const { cwd, files, args, prompt, env, seesCanary } = JSON.parse(readFileSync(record, 'utf8'));
    assert.deepEqual(files, []);
    assert.equal(seesCanary, false);
    assert.equal(existsSync(cwd), false);
    assert.equal(env.USER, 'operator');
    assert.equal(env.CLAUDE_CONFIG_DIR, realpathSync(profile));
    assert.ok(!JSON.stringify({ args, prompt, env }).includes('synthetic-secret'));
    assert.ok(!args.includes(input.source));
    assert.deepEqual(JSON.parse(prompt.split('\n').pop()!), input);
    for (const flag of [
      '--print',
      '--safe-mode',
      '--strict-mcp-config',
      '--no-chrome',
      '--disable-slash-commands',
      '--no-session-persistence',
    ]) {
      assert.ok(args.includes(flag));
    }
    for (const [flag, value] of [
      ['--setting-sources', ''],
      ['--tools', ''],
      ['--disallowed-tools', '*'],
      ['--permission-mode', 'dontAsk'],
      ['--output-format', 'text'],
    ]) {
      assert.notEqual(args.indexOf(flag), -1);
      assert.equal(args[args.indexOf(flag) + 1], value);
    }
    assert.deepEqual(JSON.parse(args[args.indexOf('--mcp-config') + 1]), { mcpServers: {} });
    assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]), {
      disableAllHooks: true,
      disableClaudeAiConnectors: true,
    });

    writeFileSync(cli, '#!' + process.execPath + '\nprocess.stdout.write("a".repeat(64001));');
    await assert.rejects(() => generator.generate(input), /claude auth status/);

    writeFileSync(
      cli,
      '#!' +
        process.execPath +
        '\nprocess.stderr.write("unknown option --no-chrome synthetic-secret' +
        '[rootlesskit:child ] error: command [claude --print --no-chrome] exited: exit status 3\\n' +
        '[rootlesskit:parent] error: child exited: exit status 3\\n");process.exit(3);',
    );
    await assert.rejects(
      () => generator.generate(input),
      (error) =>
        error instanceof Problem &&
        error.message.includes('claude auth status') &&
        error.detail === 'The installed CLI rejected --no-chrome. Run make setup.',
    );

    rmSync(record);
    writeFileSync(
      cli,
      [
        '#!' + process.execPath,
        "require('node:fs').writeFileSync(process.env.CLAUDE_CONFIG_DIR + '/call.json', process.cwd());",
        'setInterval(() => {}, 1000);',
      ].join('\n'),
    );
    const controller = new AbortController();
    const cancelled = assert.rejects(generator.generate(input, controller.signal), {
      name: 'AbortError',
    });
    void cancelled.catch(() => {});
    try {
      const end = Date.now() + 5000;
      while (!existsSync(record) && Date.now() < end) await delay(20);
      assert.ok(existsSync(record), 'The AI CLI never started');
    } finally {
      controller.abort();
      await cancelled;
    }
    assert.equal(existsSync(readFileSync(record, 'utf8')), false);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
    rmSync(dir, { recursive: true, force: true });
  }
});
