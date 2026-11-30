import assert from 'node:assert/strict';
import test from 'node:test';
import { formatCoverage } from '../src/lib/coverage.ts';

test('coverage formats use the same count and percentage notation for both metrics', () => {
  assert.equal(formatCoverage('lines', { covered: 4, total: 10 }), 'Lines 40% (4/10)');
  assert.equal(formatCoverage('branches', { covered: 2, total: 6 }), 'Branches 33.3% (2/6)');
  assert.equal(
    formatCoverage('lines', { covered: 4, total: 4 }, { covered: 0, total: 4 }),
    'Lines 0% → 100% (4/4)',
  );
  assert.equal(
    formatCoverage('branches', { covered: 2, total: 2 }, { covered: 0, total: 2 }),
    'Branches 0% → 100% (2/2)',
  );
});

test('coverage format preserves missing and zero-branch semantics', () => {
  assert.equal(formatCoverage('lines'), 'Unmeasured');
  assert.equal(formatCoverage('branches', { covered: 0, total: 0 }), 'No branches');
  assert.equal(
    formatCoverage('branches', { covered: 2, total: 2 }, null),
    'Branches Unmeasured → 100% (2/2)',
  );
  assert.equal(
    formatCoverage('lines', { covered: 24002, total: 30004 }),
    'Lines <80% (24002/30004)',
  );
});
