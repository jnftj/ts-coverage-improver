export function label(value: string) {
  const upper = value.trim().toUpperCase();
  if (!upper) {
    return 'UNKNOWN';
  }
  return upper;
}
