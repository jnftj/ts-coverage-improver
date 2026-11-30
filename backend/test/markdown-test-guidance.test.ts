import assert from 'node:assert/strict';
import test from 'node:test';
import { markdownTestGuidance } from '../src/application/markdown-test-guidance';

test('finds guidance beyond introductory prose and follows Markdown section boundaries', () => {
  const markdown = [
    '# Welcome',
    'The application processes purchase orders. '.repeat(65),
    '',
    'Quality and testing',
    '-------------------',
    '',
    '### Layout',
    '- Keep scenarios beside the implementation.',
    '- Prefer the shared builder from the support directory.',
    '',
    '## Production deploys',
    'Use the dedicated release account.',
    '',
    'Keep database snapshots in the backup bucket.',
    '',
    'Unit tests use the Node runner and follow the public interface.',
    '',
    'Name new files `*.spec.ts`.',
  ].join('\n');

  assert.equal(
    markdownTestGuidance(markdown),
    [
      '- Keep scenarios beside the implementation.',
      '- Prefer the shared builder from the support directory.',
      'Unit tests use the Node runner and follow the public interface.',
      'Name new files `*.spec.ts`.',
    ].join('\n\n'),
  );
});

test('retains a recognizable test example and skips commands and metrics', () => {
  const markdown = [
    '## Running tests',
    '- Run `npm test` to run the whole suite.',
    '- `npm run test:watch`',
    '- Coverage is 98%.',
    '| tests | pass | fail |',
    '',
    '```bash',
    'npm run test',
    '```',
    '',
    '~~~ts',
    'test("uses the default tier", () => {',
    '  expect(tier()).toBe("free");',
    '});',
    '~~~',
  ].join('\n');

  assert.equal(
    markdownTestGuidance(markdown),
    [
      '~~~ts',
      'test("uses the default tier", () => {',
      '  expect(tier()).toBe("free");',
      '});',
      '~~~',
    ].join('\n'),
  );
});

test('caps the UTF-8 output without cutting excerpts or repeating conventions', () => {
  const first = `Use the ${'🙂'.repeat(400)} test fixture.`;
  const tooLong = `Use the ${'🙂'.repeat(150)} alternate test fixture.`;
  const last = 'Use fake timers for retries.';

  assert.equal(
    markdownTestGuidance([first, first, tooLong, last].join('\n\n')),
    [first, last].join('\n\n'),
  );
});
