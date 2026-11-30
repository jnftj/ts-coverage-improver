export function zone(code: string) {
  return code.startsWith('GB') ? 'domestic' : 'international';
}
