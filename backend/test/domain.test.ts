import test from 'node:test';
import assert from 'node:assert/strict';
import { CoverageCounts, eligible, FileCoverage, verifyGain } from '../src/domain/coverage';
import { Job, type JobRecord } from '../src/domain/job';
import { safePath } from '../src/domain/paths';
import { parseRepositoryId } from '../src/domain/repository-id';
import { requireCommitSha } from '../src/domain/commit-sha';
import { CoveragePull } from '../src/domain/pull-lifecycle';
import { RepositorySync } from '../src/domain/repository-sync';
import { parseMeasurement } from '../src/infrastructure/measurement-report';

const file = (covered: number, total: number): FileCoverage => ({
  path: 'src/a.ts',
  lines: { covered, total },
  uncovered: [],
});

test('domain values preserve exact targets and bound unsafe paths in failures', () => {
  const counts = new CoverageCounts(4, 5);
  assert.equal(counts.meets(80), true);
  assert.equal(counts.ratio(), 0.8);
  assert.equal(counts.gainOver(new CoverageCounts(2, 5)), 2);
  assert.equal(counts.gainOver(new CoverageCounts(2, 6)), null);
  assert.equal(new CoverageCounts(0, 0).ratio(), null);
  assert.throws(
    () => safePath('x'.repeat(5000)),
    (error: Error) => {
      assert.ok(error.message.length < 250);
      assert.match(error.message, /…/);
      return true;
    },
  );
  for (const character of ['\u202E', '\u2028'])
    assert.throws(
      () => safePath('src/a' + character + '.ts'),
      (error: Error) => {
        assert.ok(!error.message.includes(character));
        return true;
      },
    );
  assert.throws(() => requireCommitSha('branch'), { code: 'invalid' });
  assert.throws(() => counts.meets(101), { code: 'invalid' });
  assert.equal(requireCommitSha('a'.repeat(40)), 'a'.repeat(40));
  for (const subpage of ['wiki', 'releases', 'settings', 'commit/abc']) {
    assert.equal(parseRepositoryId('https://github.com/org/demo/' + subpage), 'org/demo');
  }
});
assert.throws(() => safePath('x'.repeat(197) + '\u202e'), /"x{197}…"/);
test('line policy uses exact counts, including the threshold and empty files', () => {
  assert.equal(eligible(file(4, 5), 80), false);
  assert.equal(eligible(file(7999, 10000), 80), true);
  assert.equal(eligible(file(0, 0), 80), false);
  assert.equal(eligible({ ...file(0, 0), lines: null }, 80), false);
  assert.doesNotThrow(() => verifyGain(file(3, 8), file(4, 8), true));
  assert.throws(() => verifyGain(file(3, 8), file(4, 7), true), /compared/);
  assert.throws(() => verifyGain(file(3, 8), file(3, 8), true), /no covered/);
  assert.throws(() => verifyGain(file(3, 8), file(4, 8), false), /did not execute/);
});
test('publication requires a verified artifact, a valid stage and a PR URL', () => {
  assert.throws(
    () => new Job({ stage: 'verifying' } as JobRecord).advance('publishing', {}, 0),
    /verified/,
  );
  assert.throws(
    () =>
      new Job({ stage: 'queued' } as JobRecord).advance(
        'PR opened',
        { url: 'https://example.test' },
        0,
      ),
    /transition/,
  );
  assert.throws(
    () => new Job({ stage: 'publishing' } as JobRecord).advance('PR opened', {}, 0),
    /URL/,
  );
  assert.throws(
    () =>
      new Job({ stage: 'preparing', kind: 'scan', artifact: {} } as JobRecord).advance(
        'publishing',
        {},
        0,
      ),
    /job type/,
  );
});
test('rejects unsafe paths and malformed report counts; absent files stay unmeasured', () => {
  for (const p of ['/etc/file', '../file', 'src/../../file', 'C:\\tmp', './a', 'x/.git/hooks/a'])
    assert.throws(() => safePath(p));
  const tree = new Map(
    ['src/a.ts', 'src/b.ts', 'src/a.d.ts', 'src/a.test.ts', 'dist/a.ts'].map((p) => [
      p,
      Buffer.from(''),
    ]),
  );
  const parse = (files: unknown[]) =>
    parseMeasurement(JSON.stringify({ files, passed: [] }), tree).files;
  assert.deepEqual(
    parse([file(0, 0)]).map((f) => f.lines),
    [{ covered: 0, total: 0 }, null],
  );
  assert.throws(() => parse([file(7, 6)]), /Invalid/);
  assert.throws(() => parse([file(2, 5), file(2, 5)]), /Invalid/);
  assert.throws(() => parseMeasurement('broken', tree), /Invalid/);
});

test('branch reports preserve measured zeros and accept older runner output', () => {
  const tree = new Map([
    ['src/a.ts', Buffer.from('')],
    ['src/missing.ts', Buffer.from('')],
  ]);
  const parse = (files: unknown[], hasBranchCoverage?: true) =>
    parseMeasurement(JSON.stringify({ files, passed: [], hasBranchCoverage }), tree);
  const legacy = parse([file(1, 1)]);
  assert.equal(legacy.hasBranchCoverage, undefined);
  const [legacyFile] = legacy.files;
  assert.ok(legacyFile);
  assert.equal(legacyFile.branches, undefined);
  const measured = parse([{ ...file(1, 1), branches: { covered: 0, total: 0 } }], true);
  assert.equal(measured.hasBranchCoverage, true);
  const [measuredFile, missingFile] = measured.files;
  assert.ok(measuredFile && missingFile);
  assert.deepEqual(measuredFile.branches, { covered: 0, total: 0 });
  assert.equal(missingFile.branches, undefined);
  assert.equal(parse([], true).hasBranchCoverage, true);
  assert.throws(() => parse([file(1, 1)], true), /Invalid/);
  assert.throws(() => parse([{ ...file(1, 1), branches: null }], true), /Invalid/);
  assert.throws(
    () => parse([{ ...file(1, 1), branches: { covered: 2, total: 1 } }], true),
    /Invalid/,
  );
});

test('explicit exclusions stay distinct from absent reports and cannot qualify for improvement', () => {
  const tree = new Map(['src/a.ts', 'src/b.ts'].map((path) => [path, Buffer.from('')]));
  const ignored = [['src/a.ts', 'Jest coverage rules']];
  const parse = (files: unknown[], exclusions: unknown[]) =>
    parseMeasurement(JSON.stringify({ files, ignored: exclusions, passed: [] }), tree).files;
  const [excluded, missing] = parse([], ignored);
  assert.ok(excluded && missing);
  assert.equal(excluded.excludedBy, 'Jest coverage rules');
  assert.equal(missing.excludedBy, undefined);
  assert.equal(excluded.lines, null);
  assert.equal(missing.lines, null);
  assert.equal(eligible(excluded, 100), false);
  assert.throws(() => verifyGain(excluded, file(1, 2), true), /compared/);
  assert.throws(() => parse([file(0, 2)], ignored), /Invalid/);
  assert.throws(() => parse([], [['src/a.ts', 'unknown']]), /Invalid/);
});

const lifecycleJob: JobRecord = {
  id: 'job',
  repo: 'org/demo',
  kind: 'improvement',
  stage: 'queued',
  scanId: 'scan',
  target: 'src/a.ts',
  createdAt: '2026-10-01',
  updatedAt: '2026-10-01',
  attempts: 0,
  reason: null,
  url: null,
  artifact: null,
};

test('job lifecycle guards claim, retry, cancellation and interrupted recovery', () => {
  const claimed = new Job(lifecycleJob).claim(0).toRecord();
  assert.equal(claimed.stage, 'preparing');
  assert.equal(claimed.attempts, 1);
  assert.equal(new Job(claimed).retry('later', 0, 10_000).toRecord().available, 10_000);
  assert.throws(() => new Job(lifecycleJob).retry('later', 0), /Invalid job transition/);
  assert.equal(new Job(lifecycleJob).cancel(0).toRecord().stage, 'cancelled');
  assert.throws(() => new Job(claimed).cancel(0), /Invalid job transition/);
  const interrupted = { ...claimed, attempts: 3 };
  assert.equal(new Job(interrupted).recoverAfterInterruption(0, false).toRecord().stage, 'failed');
  const recovered = new Job(interrupted).recoverAfterInterruption(0, true).toRecord();
  assert.equal(recovered.stage, 'queued');
  assert.equal(recovered.attempts, 2);
});

test('published pull supersession and sync settlement use the latest observed head', () => {
  const job: JobRecord = {
    ...lifecycleJob,
    verifiedHeadSha: 'verified',
    artifact: {
      path: 'src/a.test.ts',
      content: 'test()',
      before: file(1, 2),
      after: file(2, 2),
      sha: 'base',
      branch: 'main',
      threshold: 80,
    },
  };
  const observed = { state: 'open' as const, headSha: 'verified', baseBranch: 'main' };
  const pull = new CoveragePull({ ...observed, headSha: 'new', webhookRevision: 2 });
  assert.match(pull.publication(job, observed, 1).reason ?? '', /differs/);
  assert.equal(pull.publication(job, observed, 1).superseded, true);
  assert.equal(pull.publication(job, observed, 2).reason, undefined);
  const sync = new RepositorySync({
    phase: 'pending',
    headSha: 'new-base',
    headBranch: 'main',
    jobId: job.id,
    checkedAt: null,
    nextCheckAt: null,
    reason: null,
    failures: 0,
  });
  assert.equal(sync.completedScan(job, { sha: 'old-base', branch: 'main' })?.phase, 'checking');
  assert.equal(sync.completedScan(job, { sha: 'new-base', branch: 'main' })?.phase, 'current');
  assert.equal(CoveragePull.settleMerge('refresh', 'other', 'preparing'), false);
  assert.equal(CoveragePull.settleMerge('refresh', 'other', 'failed'), true);
});
