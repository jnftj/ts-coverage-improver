// Retain complete Unicode code points within a UTF-8 byte budget.
export function tailUtf8(value: string, limit: number) {
  if (limit <= 0) return '';
  if (value.length * 3 <= limit) return value;
  const bytes = new TextEncoder().encode(value);
  if (bytes.length <= limit) return value;
  let start = bytes.length - limit;
  while (((bytes[start] ?? 0) & 0xc0) === 0x80) start++;
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(start));
}
