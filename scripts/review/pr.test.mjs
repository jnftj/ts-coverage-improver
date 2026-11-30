import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const review = fileURLToPath(new URL('./pr.mjs', import.meta.url));

test('on-demand review checks the index and applies rubrics to the entire PR diff', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'tscoverage-pr-review-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  const write = (path, content) => {
    const file = join(repo, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const run = (...args) =>
    execFileSync(process.execPath, [review, ...args], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  git('init', '-b', 'main');
  git('config', 'user.name', 'Review Fixture');
  git('config', 'user.email', 'fixture@example.test');
  git('config', 'core.hooksPath', join(repo, 'empty-hooks'));
  const skill = 'review-fixture';
  write('docs/reviews/requirements.md', '[Fixture](../../.agents/skills/' + skill + '/SKILL.md)');
  write('.agents/skills/' + skill + '/SKILL.md', '# Fixture requirement');
  write(
    'scripts/review/run.mjs',
    `
    import assert from 'node:assert/strict';
    import { readFileSync, existsSync } from 'node:fs';
    assert.equal(readFileSync('staged.ts', 'utf8'), 'staged content');
    assert.equal(existsSync('unstaged.ts'), false);
    console.log('Executable checks ran');
  `,
  );
  write(
    'scripts/review/agent.mjs',
    `
    import assert from 'node:assert/strict';
    export function reviewWithCodex({ changedPaths, names }) {
      assert.deepEqual(changedPaths.sort(), ['first.ts', 'second.ts', 'staged.ts']);
      assert.deepEqual(names, ['review-fixture']);
      console.log('Rubrics ran');
      return [{ skill: names[0], verdict: 'pass', evidence: 'Fixture rubric applied.' }];
    }
  `,
  );
  git('add', '.');
  git('commit', '-m', 'Base');
  git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
  git('switch', '-c', 'improvement');
  for (const path of ['first.ts', 'second.ts']) {
    write(path, 'committed content');
    git('add', path);
    git('commit', '-m', 'Add ' + path);
  }
  write('staged.ts', 'staged content');
  git('add', 'staged.ts');
  write('staged.ts', 'unstaged edit');
  write('unstaged.ts', 'untracked content');

  const tree = git('write-tree');
  const receipt = join(repo, '.git', 'tscoverage-reviews', tree + '.json');
  assert.deepEqual(run('--list').trim().split('\n'), [tree, skill]);
  assert.match(run('--checks-only'), /Executable checks ran/);
  assert.throws(() => readFileSync(receipt), { code: 'ENOENT' });
  assert.match(run(), /Executable checks ran[\s\S]*Rubrics ran/);
  assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).tree, tree);
  assert.doesNotMatch(run(), /Rubrics ran/);
});
