export function postage(weight: number) {
  if (weight <= 0) {
    throw new RangeError('Weight must be positive');
  }
  if (weight > 2) {
    return 8;
  }
  return 4;
}
