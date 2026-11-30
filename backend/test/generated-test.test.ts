import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertMeaningfulGeneratedTest,
  generatedTestInspector,
} from '../src/infrastructure/generated-test';

const candidate = (source: string) =>
  assertMeaningfulGeneratedTest(source, 'src/postage.ts', 'test/postage.test.ts');

test('generated tests import the measured target at runtime', () => {
  assert.doesNotThrow(() =>
    candidate(`
    import { postage as price } from '../src/postage.js';
    test.each([[2, 5]])('calculates postage', (weight, rate) => expect(price(weight)).toBe(rate));
  `),
  );
  assert.doesNotThrow(() =>
    candidate(`
    import * as parcel from '../src/postage';
    import { it as example } from '@jest/globals';
    example('calculates postage', () => expect(parcel.postage(2)).toBe(5));
  `),
  );
  assert.doesNotThrow(() =>
    candidate(`
    const { postage } = require('../src/postage');
    it('calculates postage', () => expect(postage(2)).toBe(5));
  `),
  );
  assert.doesNotThrow(() =>
    candidate(`
    it('loads an export', async () => {
      const { postage } = await import('../src/postage');
      expect(postage(2)).toBe(5);
    });
  `),
  );
  assert.doesNotThrow(() =>
    candidate(`
    import { Svc } from '../src/postage';
    describe('service', () => {
      let s: Svc;
      beforeEach(() => { s = new Svc(); });
      it('runs', () => expect(s.run()).toBe(1));
    });
  `),
  );
  assert.doesNotThrow(() =>
    candidate(`
    import { postage } from '../src/postage';
    describe('parcel', () => {
      const invoke = (weight: number) => postage(weight);
      it('calculates postage', () => expect(invoke(2)).toBe(5));
    });
  `),
  );
  for (const source of [
    "import type { Svc } from '../src/postage';",
    "import { type Svc } from '../src/postage';",
    "import { postage } from '../src/other';",
    "const require = (path: string) => path; require('../src/postage');",
  ])
    assert.throws(() => candidate(source), /must import the target file at runtime/);
  assert.doesNotThrow(() => candidate("import '../src/postage';"));
});

test('the runtime import check accepts common Jest integration and helper patterns', () => {
  const sources = [
    "import { Svc } from '../src/postage'; beforeEach(async () => { const moduleRef = await Test.createTestingModule({ providers: [Svc] }).compile(); svc = moduleRef.get(Svc); }); it('runs', () => { expect(svc.run()).toBe(1); });",
    "import { Button } from '../src/postage'; test('renders', () => { render(<Button label=\"x\" />); expect(screen.getByText('x')).toBeTruthy(); });",
    "import { app } from '../src/postage'; test('GET /', async () => { const res = await request(app).get('/'); expect(res.status).toBe(200); });",
    "import { reducer } from '../src/postage'; test('reduce', () => { expect([1, 2].reduce(reducer, 0)).toBe(3); });",
    "import { Svc } from '../src/postage'; describe('helpers', () => { const svc = new Svc(); const act = () => svc.run(); it('runs', () => { expect(act()).toBe(1); }); });",
    "import { Svc } from '../src/postage'; test('prototype', () => { const spy = jest.spyOn(Svc.prototype, 'run').mockReturnValue(2); expect(spy).toBeDefined(); });",
  ];
  for (const source of sources)
    assert.doesNotThrow(() =>
      assertMeaningfulGeneratedTest(source, 'src/postage.ts', 'test/postage.test.tsx'),
    );
});

test('generated tests may not disable Istanbul instrumentation or mock the measured file', () => {
  const generated =
    "import { postage } from '../src/postage'; test('postage', () => expect(postage(2)).toBe(5));";
  assert.throws(() => candidate('/* istanbul ignore next */\n' + generated), /Istanbul ignore/);
  assert.throws(() => candidate(generated + ' // istanbul ignore next'), /Istanbul ignore/);
  assert.throws(() => candidate("jest.mock('../src/postage.js');\n" + generated), /may not mock/);
  assert.throws(
    () =>
      candidate(
        "import { jest as j } from '@jest/globals'; j.mock('../src/postage');\n" + generated,
      ),
    /may not mock/,
  );
  assert.doesNotThrow(() => candidate("jest.mock('../src/collaborator');\n" + generated));
  assert.doesNotThrow(() => candidate("const text = 'istanbul ignore next';\n" + generated));
});

test('directory imports and mocks resolve to index targets', () => {
  const source = "import { f } from '..'; it('runs', () => expect(f()).toBe(1));";
  assert.doesNotThrow(() =>
    assertMeaningfulGeneratedTest(source, 'src/foo/index.ts', 'src/foo/test/index.test.ts'),
  );
  assert.doesNotThrow(() =>
    assertMeaningfulGeneratedTest(
      source.replace("'..'", "'./foo'"),
      'src/foo/index.tsx',
      'src/index.test.ts',
    ),
  );
  assert.throws(
    () =>
      assertMeaningfulGeneratedTest(
        "jest.mock('.'); " + source.replace("'..'", "'.'"),
        'src/foo/index.ts',
        'src/foo/index.test.ts',
      ),
    /may not mock/,
  );
});

test('measured gain includes a line in a function body', () => {
  const source = 'export const outside = 2;\nexport function value() {\n  return 7;\n}';
  const before = { path: 'src/postage.ts', lines: { covered: 0, total: 2 }, uncovered: [1, 3] };
  const after = { ...before, lines: { covered: 1, total: 2 } };
  assert.throws(
    () => generatedTestInspector.assertFunctionGain(source, before, { ...after, uncovered: [3] }),
    /no covered lines inside a target function/,
  );
  assert.doesNotThrow(() =>
    generatedTestInspector.assertFunctionGain(source, before, { ...after, uncovered: [1] }),
  );
});

test('property and static initializers count as executable bodies', () => {
  for (const [source, line] of [
    ['export class Example {\n  value = compute();\n}', 2],
    ['export class Example {\n  static {\n    compute();\n  }\n}', 3],
  ] as const) {
    const before = { path: 'example.ts', lines: { covered: 0, total: 1 }, uncovered: [line] };
    const after = { ...before, lines: { covered: 1, total: 1 }, uncovered: [] };
    assert.doesNotThrow(() => generatedTestInspector.assertFunctionGain(source, before, after));
  }
});

test('top-level coverage can increase when no body lines were uncovered', () => {
  const before = { path: 'example.ts', lines: { covered: 0, total: 1 }, uncovered: [1] };
  const after = { ...before, lines: { covered: 1, total: 1 }, uncovered: [] };
  assert.doesNotThrow(() =>
    generatedTestInspector.assertFunctionGain('export const value = compute();', before, after),
  );
});
