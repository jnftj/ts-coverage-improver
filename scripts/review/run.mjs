// Used by npm test, CI and the staged export. All external publication tests use doubles.
import { run } from 'node:test';
import { appendFileSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const verdictFile = process.argv[2];
const verdicts = verdictFile ? JSON.parse(readFileSync(verdictFile, 'utf8')) : [];
const results = new Map();
const tests = {
  githuboauth: 'GitHub OAuth detects invalid credentials and checks the new saved login',
  oauthui:
    'browser explains GitHub sign-in and resumes the same verified improvement after reconnecting',
  relaysecret: 'setup generates one private signing secret and preserves it across runs',
  crashrestart:
    'the launcher restarts a crashed API independently and stops on permanent configuration errors',
  outagebrowser:
    'two dashboards preserve coverage through an outage and catch up to the same revision',
  coldstart:
    'strict cold startup keeps static UI available and restores both services when the data volume returns',
  dboutage:
    'dashboard serves 503 during a missing volume, retains data and refuses an empty replacement',
  workeroutage: 'worker resumes the same interrupted claim without consuming its retry budget',
  missedchanges:
    'a missed merge at restart and a later push during a running scan converge in queue order',
  syncretry:
    'GitHub outage keeps its last good snapshot and retry deadline across restart, then catches up',
  budget:
    'offline Jest measures gains below repository coverage budgets and still rejects failing tests',
  dockerretry:
    'an unavailable Docker engine preserves cleanup receipts and the live API until interrupted work resumes',
  checkpoint:
    'the verified test survives a failed PR lookup and worker restart without another model call',
  stageclaims: 'SQLite job indexes enforce the domain file and repository claims for every stage',
  collision: 'simultaneous improvement requests create one job and return its ID on conflict',
  sharedwindows:
    'two dashboard windows see shared imports, targets, improvement progress and merged coverage',
  busyqueue: 'two windows show a busy repository queue, collision feedback and a failed job',
  stalequeue: 'two stale windows cannot enqueue an improvement for a file already running',
  localapi: 'the loopback dashboard serves clients without login and rejects cross-origin writes',
  browser: 'browser Improve shows progress and opens the verified test from the same file row',
  relaystart:
    'the combined GitHub launcher isolates webhook relay credentials and shuts relays down with the app',
  relay: 'GitHub CLI relay preserves signed webhook bytes and only deletes the hook it created',
  webhook: 'signed merge deliveries coalesce durably and schedule a follow-up to an in-flight scan',
  mergeoutcomes: 'post-merge file actions use the new measured coverage and latest scan',
  specsuffix: 'the worker discovers a generated test with a spec-only Jest configuration',
  testdirectory: 'the worker discovers a generated test with a directory-only Jest configuration',
  prheadretry:
    'a moved PR recovered after a restart keeps its URL and historical evidence without reopening or regenerating',
  prheadsync:
    'an update to a tracked PR invalidates in-flight lists and polling can confirm a restored head on unchanged main',
  prheadbrowser: 'browser hides stale PR coverage and restores it after one Resolve action',
  dashboardpages:
    'dashboard pages preserve global totals and complete PR history across large result sets',
  cursorui: 'dashboard pages files and activity independently and resets a stale file cursor',
  meteredge: 'coverage bars use the last fill colour at a 100% target',
  resolve: 'resolution updates the same PR branch and recovers without a second push',
  resolvejest: 'Resolve replaces a failing generated assertion and remeasures with offline Jest',
  mergebrowser:
    'a signed merge updates measured coverage in the open browser without a manual scan',
  routing: 'automatic review applies every rubric and routes a change to staged area context',
  policy: 'line policy uses exact counts, including the threshold and empty files',
  lifecycle: 'publication requires a verified artifact, a valid stage and a PR URL',
  scope:
    'offline Jest distinguishes configured exclusions, Istanbul comments and missing measurements',
  filterstates:
    'coverage states render separately and only measured percentages match the numeric filter',
  reports: 'rejects unsafe paths and malformed report counts; absent files stay unmeasured',
  branchcounts: 'branch reports preserve measured zeros and accept older runner output',
  branchupgrade: 'a branch-capable runner fills legacy snapshots at the same revision',
  branchretry: 'branch measurements can be retried while the saved line scan is current',
  openpr: 'an open coverage PR blocks the same file across scans and releases it after closure',
  prbrowser: 'browser imports, retries and refreshes coverage automatically after GitHub changes',
  publication: 'publishes the measured tree and recovers a lost PR response without a duplicate',
  checkout: 'downloads the pinned revision and preserves the committed bytes and mode',
  e2e: 'HTTP queues a scan and improvement, the worker runs real offline Jest and saves the exact test',
  recovery:
    'SQLite serializes claims; an interrupted publisher resumes its saved artifact after restart',
  failures: 'failed baseline, failed generator, non-execution and zero gain stop before publishing',
  rate: 'GitHub rate limits retain the provider retry deadline',
  backoff: 'transient failures retry after a delay and stop on the third attempt',
  serialization: 'two SQLite connections serialize distinct queued jobs for one repository',
  persistence:
    'snapshot and completion roll back together and distinct line values survive reopening',
  dashboard:
    'built React dashboard sends the selected scan and displays persisted progress and the PR',
  pendingbar: 'pending coverage follows the verified default commit through staleness and merge',
  localauth: 'local Codex uses an empty workdir, selected context and the CLI login environment',
  claudeauth: 'local Claude generates from selected stdin context with its saved login profile',
  setupchoice:
    'setup offers installed providers and persists a deterministic noninteractive choice',
  setupenv: 'setup preserves existing environment settings when saving the selected provider',
  setupcredentials:
    'setup subprocesses use saved profiles and keep the webhook secret with the service',
  service:
    'the lifecycle shares one supervisor between starts, reports readiness, and waits for graceful shutdown',
  serviceownership:
    'the lifecycle clears stale control state and rejects another listener on the configured port',
  servicecrash:
    'a killed supervisor releases both the dashboard port and worker lock for the next start',
  relaydisconnect: 'a managed relay removes its own webhook when its supervisor channel closes',
  credentials:
    'individual service launchers strip ambient credentials and give the webhook secret only to the API',
  isolation: 'repository tests run non-root and offline without credentials or a Docker socket',
  cleanup: 'worker restart reconciles a labeled container and its recorded scratch directory',
  layers: 'core TypeScript dependencies point inward',
  quality: 'both workspaces build with strict TypeScript and the declared runtime',
  documentation:
    'documented launch commands, assets and sample settings resolve in a clean checkout',
  disclosure: 'the operator materials disclose development AI, fixture mode and credential use',
};
const ids = new Map(Object.entries(tests).map(([id, name]) => [name, id]));
const command = (bin, args, opts = {}) =>
  execFileSync(bin, args, { stdio: 'inherit', timeout: 300000, ...opts });
function runnerImage() {
  const built = command('docker', ['build', '-q', '--target', 'runner', 'sandbox'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
  assert.match(built, /^sha256:[a-f0-9]{64}$/);
  return built;
}
console.log('Building and testing both workspaces');
if (verdictFile) command('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund']);
command('npm', ['run', 'build']);
results.set('stack', true);
process.env.REVIEW_RUNNER_IMAGE = runnerImage();

const files = ['backend/dist/test', 'frontend/test', 'scripts/review'].flatMap((dir) =>
  readdirSync(dir)
    .filter((name) => /\.test\.(?:mjs|js)$/.test(name))
    .map((name) => resolve(dir, name)),
);
const lineCoverageFloor = 70;
let passed = 0;
let failed = 0;
let coverageReported = false;
for await (const { type, data } of run({
  files,
  concurrency: 1,
  coverage: true,
  coverageIncludeGlobs: ['backend/dist/src/**/*.js', 'packages/contract/dist/**/*.js'],
  lineCoverage: lineCoverageFloor,
})) {
  if (type === 'test:diagnostic') console.log(data.message);
  if (type === 'test:coverage') {
    coverageReported = true;
    const totals = data.summary.totals;
    const percent = (value) => value.toFixed(2) + '%';
    const summary = [
      'Backend and shared contract coverage',
      `Lines ${percent(totals.coveredLinePercent)} (minimum ${lineCoverageFloor}%)`,
      `Branches ${percent(totals.coveredBranchPercent)}`,
      `Functions ${percent(totals.coveredFunctionPercent)}`,
    ];
    console.log(summary.join(' · '));
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        '### ' +
          summary[0] +
          '\n\n' +
          summary
            .slice(1)
            .map((line) => '- ' + line)
            .join('\n') +
          '\n',
      );
    if (totals.totalLineCount === 0 || totals.coveredLinePercent < lineCoverageFloor) {
      console.error('Backend and shared contract line coverage did not meet its floor.');
      process.exitCode = 1;
    }
  }
  if (type !== 'test:pass' && type !== 'test:fail') continue;
  const ok = type === 'test:pass' && !data.skip && !data.todo;
  const id = ids.get(data.name);
  if (id) results.set(id, ok && results.get(id) !== false);
  if (ok) {
    passed++;
    console.log('Pass · ' + data.name);
  } else {
    failed++;
    console.error(data.name, data.details?.error?.cause ?? data.details?.error ?? 'skipped');
    process.exitCode = 1;
  }
}
if (!coverageReported) {
  console.error('The test runner did not report coverage.');
  process.exitCode = 1;
}

console.log(`Tests: ${passed} passed, ${failed} failed or skipped.`);

const skills = readdirSync('.agents/skills').sort();
for (const name of skills) {
  const file = '.agents/skills/' + name + '/SKILL.md';
  assert.equal(realpathSync('.claude/skills/' + name + '/SKILL.md'), realpathSync(file));
  const content = readFileSync(file, 'utf8'),
    header = content.split('---')[1] ?? '';
  assert.ok(header.includes('name: ' + name + '\n'), file);
  const checks = /^ {2}checks: "([a-z0-9- ]+)"$/m.exec(header)?.[1].split(' ');
  assert.ok(checks?.length, 'Missing executable evidence for ' + name);
  const missing = checks.filter((key) => !results.get(key));
  const note = verdicts.find((r) => r.skill === name);
  const verdict = missing.length ? 'FAIL' : (note?.verdict ?? 'checks passed / rubric unrecorded');
  console.log(verdict.padEnd(18), name, '[' + checks.join(', ') + ']');
  if (missing.length) {
    console.error('Missing or failed evidence: ' + missing.join(', '));
    process.exitCode = 1;
  }
}
