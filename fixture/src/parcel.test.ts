import { postage } from './postage';
import { label } from './label';

test('charges the standard rate for a small parcel', () => {
  expect(postage(1)).toBe(4);
});

test('normalizes a shipping label', () => {
  expect(label(' ab ')).toBe('AB');
});
