import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { reviewWithCodex } from './agent.mjs';

test('automatic review applies every rubric and routes a change to staged area context', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-routing-'));
  try {
    const snapshot = join(dir, 'snapshot'),
      names = ['review-ddd', 'review-dashboard'];
    const tracked = [
      'backend/src/domain/model.ts',
      'backend/src/domain/policy.ts',
      'frontend/src/app/main.tsx',
      ...names.map((name) => '.agents/skills/' + name + '/SKILL.md'),
    ];
    for (const path of tracked) {
      const file = join(snapshot, path);
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, 'staged ' + path);
    }
    // A CLI protocol double checks the packet without sending any code or using an account.
    writeFileSync(
      join(dir, 'codex'),
      `#!/usr/bin/env node
const fs=require('node:fs'), assert=require('node:assert/strict');
const input=fs.readFileSync(0,'utf8'), packet=JSON.parse(input.split('\\n').at(-1));
assert.deepEqual(packet.skills,['review-ddd','review-dashboard']);
assert.deepEqual(packet.files.map(f=>f.path),${JSON.stringify(tracked.filter((p) => !p.startsWith('frontend')))});
assert.equal(packet.parentEvidence.tree,'parent');
const output=process.argv[process.argv.indexOf('--output-last-message')+1];
fs.writeFileSync(output,JSON.stringify({reviews:packet.skills.map(skill=>({skill,verdict:'pass',evidence:'test fixture'}))}));`,
      { mode: 0o755 },
    );
    const reviews = reviewWithCodex({
      dir,
      snapshot,
      tracked,
      changes: 'M backend/src/domain/model.ts',
      changedPaths: [tracked[0]],
      previous: { tree: 'parent', reviews: [] },
      names,
      env: { PATH: dir + delimiter + process.env.PATH },
    });
    assert.deepEqual(
      reviews.map((r) => r.skill),
      names,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
