import test from 'node:test';
import assert from 'node:assert/strict';
import {
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { LocalCodexGenerator } from '../src/infrastructure/local-codex';
import { createCheckedLocalGenerator } from '../src/infrastructure/local-generator';
import { Problem } from '../src/domain/errors';

test('local Codex uses an empty workdir, selected context and the CLI login environment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-double-'));
  const profile = join(dir, 'operator-profile');
  const record = join(profile, 'call.json');
  const home = join(dir, 'home');
  const original = { ...process.env };
  const input = {
    path: 'src/rate.ts',
    destination: 'tests/rate.spec.ts',
    source: 'example',
    examples: '',
    uncovered: [3],
  };
  const testText = "test('a rate', () => expect(2).toBe(2));\n";
  try {
    mkdirSync(profile);
    mkdirSync(home);
    process.env.HOME = home;
    writeFileSync(join(home, 'private-canary'), 'outside the profile');
    process.env.CODEX_HOME = profile;
    if (process.platform === 'darwin') {
      const rules = join(dir, 'shared-rules.md');
      writeFileSync(rules, 'private operator instructions');
      symlinkSync(rules, join(profile, 'AGENTS.md'));
    }
    writeFileSync(
      join(dir, 'codex'),
      [
        '#!' + process.execPath,
        "if (process.argv[2] === '--version') { console.log('codex-cli 1.2.3'); process.exit(0); }",
        "const fs = require('node:fs');",
        "const prompt = fs.readFileSync(0, 'utf8');",
        'let seesLocalRules = false;',
        "const seesCanary = fs.existsSync(process.env.HOME + '/private-canary') && (() => { try { fs.readFileSync(process.env.HOME + '/private-canary'); return true } catch { return false } })();",
        "try { seesLocalRules = !!fs.readFileSync(process.env.CODEX_HOME + '/AGENTS.md', 'utf8') } catch {}",
        "fs.writeFileSync(process.env.CODEX_HOME + '/call.json', JSON.stringify({ keys: Object.keys(process.env), cwd: process.cwd(), seesLocalRules, seesCanary,",
        "files: fs.readdirSync('.'), args: process.argv.slice(2), prompt }));",
        `process.stdout.write(${JSON.stringify(testText)});`,
      ].join('\n'),
      { mode: 0o700 },
    );
    process.env.PATH = [dir, original.PATH].join(delimiter);
    for (const key of [
      'GITHUB_TOKEN',
      'GH_TOKEN',
      'CODEX_API_KEY',
      'OPENAI_API_KEY',
      'GITHUB_WEBHOOK_SECRET',
    ]) {
      process.env[key] = 'synthetic-secret';
    }
    assert.equal(await new LocalCodexGenerator().generate(input), testText);
    const { keys, cwd, files, args, prompt, seesLocalRules, seesCanary } = JSON.parse(
      readFileSync(record, 'utf8'),
    );
    assert.equal(seesLocalRules, false);
    assert.equal(seesCanary, false);
    assert.ok(args.includes('skills.include_instructions=false'));
    assert.ok(args.includes('tools.experimental_request_user_input.enabled=false'));
    assert.deepEqual(files, []);
    assert.equal(existsSync(cwd), false);
    assert.ok(keys.includes('HOME'));
    assert.ok(!keys.some((k: string) => /token|secret|api_key/i.test(k)));
    assert.ok(!JSON.stringify({ args, prompt }).includes('synthetic-secret'));
    assert.ok(!args.includes(input.source));
    assert.ok(prompt.includes('"../src/rate"'));
    assert.deepEqual(JSON.parse(prompt.split('\n').pop()!), input);
    for (const flag of ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--no-daemon'])
      assert.ok(args.includes(flag));
    assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
    for (const feature of [
      'shell_tool',
      'apps',
      'plugins',
      'hooks',
      'view_image',
      'multi_agent',
      'computer_use',
    ]) {
      assert.equal(args[args.indexOf(feature) - 1], '--disable');
    }
    const checked = await createCheckedLocalGenerator('codex', undefined);
    const replaceCodex = (version: string) => {
      writeFileSync(
        join(dir, 'codex'),
        [
          '#!' + process.execPath,
          `if (process.argv[2] === '--version') { console.log('codex-cli ${version}'); process.exit(0); }`,
          'process.stderr.write("early output\\n" + "x".repeat(5000) + ' +
            '"\\n\\u001b[31mTransport configuration is corrupt\\u001b[0m\\ntoken: synthetic-secret' +
            '[rootlesskit:child ] error: command [codex exec] exited: exit status 3\\n' +
            '[rootlesskit:parent] error: child exited: exit status 3\\n");',
          'process.exit(3);',
        ].join('\n'),
        { mode: 0o700 },
      );
    };
    replaceCodex('1.2.3');
    await assert.rejects(
      () => checked.generate(input),
      (error) =>
        error instanceof Problem &&
        error.message.includes('codex login status') &&
        /Transport configuration is corrupt\n\[redacted\]$/.test(error.detail ?? '') &&
        !/early output|synthetic-secret|\x1b/.test(error.detail ?? '') &&
        Buffer.byteLength(error.detail ?? '') <= 4096,
    );

    replaceCodex('1.2.4');
    await assert.rejects(
      () => checked.generate(input),
      (error) =>
        error instanceof Problem &&
        error.message.includes('AI CLI version changed') &&
        error.detail === 'Expected codex:1.2.3, found codex:1.2.4',
    );
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
    rmSync(dir, { recursive: true, force: true });
  }
});
