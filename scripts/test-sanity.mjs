import { spawnSync } from 'node:child_process';

const flags = process.argv.slice(2);
if (!(flags.length === 0 || (flags.length === 1 && flags[0] === '--browser'))) {
  console.error('Use npm run test:sanity or npm run test:sanity -- --browser');
  process.exit(2);
}

function test(files, pattern) {
  const args = ['--test', '--test-concurrency=3'];
  if (pattern) args.push('--test-name-pattern=' + pattern);
  const result = spawnSync(process.execPath, [...args, ...files], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

test([
  ...[
    'domain',
    'repository-policy',
    'storage',
    'worker-runtime',
    'reconciliation',
    'webhook',
    'http-boundary',
    'dashboard-origin',
    'dashboard-pages',
    'dashboard-events',
    'database-availability',
    'github',
    'local-codex',
    'local-claude',
    'generator-isolation',
    'generated-test',
    'review-improvements',
    'test-guidance',
    'markdown-test-guidance',
  ].map((name) => `backend/dist/test/${name}.test.js`),
  'frontend/test/dashboard.test.mjs',
  'frontend/test/coverage-format.test.mjs',
  'scripts/review/launcher-webhooks.test.mjs',
  'scripts/review/setup.test.mjs',
  'scripts/review/service.test.mjs',
]);
test(
  ['backend/dist/test/worker.test.js'],
  '^(the verified test survives|failed baseline|transient failures retry|an open coverage PR blocks|a branch-capable runner|repository guidance refreshes)',
);

if (flags.includes('--browser')) {
  test(
    [
      'frontend/test/improve.browser.test.mjs',
      'frontend/test/recovery.browser.test.mjs',
      'frontend/test/github-connection.browser.test.mjs',
      'frontend/test/coverage-meter.browser.test.mjs',
      'frontend/test/coverage-controls.browser.test.mjs',
      'frontend/test/coverage-row.browser.test.mjs',
      'frontend/test/shared.browser.test.mjs',
      'frontend/test/activity-scroll.browser.test.mjs',
      'frontend/test/queue.browser.test.mjs',
      'frontend/test/dashboard-interaction.browser.test.mjs',
    ],
    '^(browser (Improve|imports, retries|hides stale PR coverage|explains GitHub|returns focus|replaces removed|coverage row holds)|post-merge file actions|two dashboards preserve|coverage (bars use|controls share)|job activity scrolls|two dashboard windows see|two windows show a busy repository queue|two stale windows cannot enqueue)',
  );
}
