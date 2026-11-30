import assert from 'node:assert/strict';
import { DockerRunner } from '../src/infrastructure/docker';
import { Fixture } from './fixture';

async function main() {
  const fixture = new Fixture(process.cwd());
  const tree = await fixture.checkout((await fixture.head()).sha);
  const result = await new DockerRunner().measure(tree);
  console.table(
    result.files.map((f) => ({ path: f.path, ...f.lines, uncovered: f.uncovered.join(', ') })),
  );
  assert.ok(result.passed.includes('src/parcel.test.ts'));
  assert.ok(result.files.every((f) => f.lines));
  assert.deepEqual(result.files.find((f) => f.path === 'src/zone.ts')?.lines?.covered, 0);
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
