import test from 'node:test';
import assert from 'node:assert/strict';
import { DockerRunner } from '../src/infrastructure/docker';
import { Fixture } from './fixture';

test('offline Jest distinguishes configured exclusions, Istanbul comments and missing measurements', async () => {
  const fixture = new Fixture(process.cwd());
  const tree = await fixture.checkout((await fixture.head()).sha);
  const pkg = JSON.parse(tree.get('package.json')!.toString());
  pkg.jest.roots = ['<rootDir>/src'];
  pkg.jest.collectCoverageFrom = [
    'src/**/*.ts',
    '!src/drop*.ts',
    'src/drop-keep.ts',
    'other/uncrawled.ts',
  ];
  pkg.jest.coveragePathIgnorePatterns = ['<rootDir>/src/ignored-by-path'];
  tree.set('package.json', Buffer.from(JSON.stringify(pkg)));
  for (const path of ['drop', 'drop-keep', 'ignored-by-path']) {
    tree.set('src/' + path + '.ts', Buffer.from('export const value = 1;'));
  }
  tree.set('other/uncrawled.ts', Buffer.from('export const missing = 1;'));
  tree.set('outside.ts', Buffer.from('export const outside = 1;'));
  tree.set('src/directive.ts', Buffer.from('/* istanbul ignore file */\nexport const value = 1;'));
  tree.set('src/literal.ts', Buffer.from("export const text = '/* istanbul ignore file */';"));
  const configured = await new DockerRunner(process.env.REVIEW_RUNNER_IMAGE).measure(tree);
  const rows = new Map(configured.files.map((f) => [f.path, f]));
  for (const path of ['src/drop.ts', 'src/ignored-by-path.ts', 'outside.ts']) {
    assert.equal(rows.get(path)?.excludedBy, 'Jest coverage rules', path);
    assert.equal(rows.get(path)?.lines, null);
  }
  assert.deepEqual(rows.get('other/uncrawled.ts'), {
    path: 'other/uncrawled.ts',
    lines: null,
    uncovered: [],
  });
  assert.equal(rows.get('src/directive.ts')?.excludedBy, 'istanbul ignore file');
  for (const path of ['src/drop-keep.ts', 'src/literal.ts']) {
    assert.deepEqual(rows.get(path)?.lines, { covered: 0, total: 1 }, path);
  }
});
