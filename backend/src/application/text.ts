import { tailUtf8 } from '@tscoverage/contract';

export function truncateUtf8(value: string, limit: number) {
  const bytes = Buffer.from(value);
  if (bytes.length <= limit) return value;
  let end = Math.max(0, limit);
  while (end && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString();
}

function sanitize(text: string, limit: number, redactKeys: boolean) {
  let clean = text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(
      /\b(?:github_pat_[\w]+|gh[pousr]_[\w]+|sk-[\w-]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g,
      '[redacted]',
    )
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[redacted]@')
    .replace(/[\p{Cc}]/gu, (char) => (char === '\n' || char === '\t' ? char : ''));
  if (redactKeys)
    clean = clean.replace(
      /\b(?:authorization|api[_-]?key|token|secret|password)['"]?\s*[:=]\s*[^\r\n]*/gi,
      '[redacted]',
    );
  return tailUtf8(clean.trim(), limit);
}

export function diagnostic(text: string, limit = 8192) {
  return sanitize(text, limit, true);
}

export function runnerDiagnostic(text: string, limit = 8192) {
  return sanitize(text, limit, false);
}
