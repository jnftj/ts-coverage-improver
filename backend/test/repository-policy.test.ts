import assert from 'node:assert/strict';
import test from 'node:test';
import type { SyncRecord } from '@tscoverage/contract';
import type { JobRecord } from '../src/domain/job';
import { CoveragePull } from '../src/domain/pull-lifecycle';
import { CoverageRepository } from '../src/domain/repository';
import { RepositorySync } from '../src/domain/repository-sync';

const repository = new CoverageRepository({ id: 'org/project', mode: 'github' });
const state: SyncRecord = {
  phase: 'current',
  checkedAt: null,
  nextCheckAt: '2026-11-30',
  reason: null,
  headSha: 'head',
  headBranch: 'main',
  jobId: null,
  failures: 0,
};
const open = new CoveragePull({
  headSha: 'head',
  baseBranch: 'main',
  state: 'open',
  webhookRevision: 4,
});

test('webhook delivery policy preserves retry and merge state', () => {
  assert.deepEqual(new RepositorySync(state).requestedCheck(true), {
    ...state,
    phase: 'checking',
    nextCheckAt: null,
  });
  assert.equal(new RepositorySync({ ...state, phase: 'retrying' }).requestedCheck(true), undefined);
  assert.deepEqual(new CoveragePull().closure(false, false), { refresh: false, state: undefined });
  assert.deepEqual(new CoveragePull().closure(true, false), { refresh: true, state: undefined });
  assert.deepEqual(open.closure(true, false), { refresh: true, state: 'merging' });
  assert.deepEqual(
    new CoveragePull({
      headSha: 'head',
      baseBranch: 'main',
      state: 'merging',
      webhookRevision: 4,
    }).closure(false, false),
    { refresh: true, state: undefined },
  );
  assert.equal(open.canInvalidate(false), true);
  assert.equal(new CoveragePull().canInvalidate(false), false);
  assert.equal(new CoveragePull().canInvalidate(true), true);
});

test('open pull list compares URLs without case sensitivity', () => {
  assert.deepEqual(CoveragePull.missingFromOpenList([{ url: 'A' }, { url: 'B' }], [{ url: 'a' }]), [
    { url: 'B' },
  ]);
});

test('preview and removal preconditions use repository state', () => {
  const file = { path: 'src/example.ts', lines: { covered: 1, total: 2 }, uncovered: [2] };
  const preview: JobRecord = {
    id: 'job',
    repo: 'org/project',
    stage: 'preview ready',
    kind: 'improvement',
    attempts: 1,
    createdAt: '',
    updatedAt: '',
    reason: null,
    url: null,
    dryRun: true,
    scanId: 'scan',
    target: file.path,
    artifact: {
      path: 'test/example.test.ts',
      content: 'test()',
      sha: 'head',
      branch: 'main',
      before: file,
      after: { ...file, lines: { covered: 2, total: 2 }, uncovered: [] },
      threshold: 80,
    },
  };
  const base = { id: 'scan', repo: preview.repo, sha: 'head', branch: 'main', measuredAt: '' };
  assert.ok(repository.isPublishablePreview(preview));
  assert.doesNotThrow(() => repository.assertPreviewBase(preview, base, state));
  assert.throws(
    () => repository.assertPreviewBase(preview, { ...base, sha: 'moved' }, state),
    /base is stale/,
  );
  assert.throws(
    () => repository.assertFileAvailable('merging'),
    /already has an open or recently merged/,
  );
  assert.throws(
    () => repository.canRemove({ checking: false, running: true, pendingPublication: false }),
    /active job/,
  );
  assert.equal(
    repository.canRemove({ checking: false, running: false, pendingPublication: false }),
    true,
  );
});
