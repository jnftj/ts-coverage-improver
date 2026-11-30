import { Problem } from './errors';

export function requireCommitSha(value: string) {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value))
    throw new Problem('invalid', 'Invalid Git commit SHA.');
  return value;
}
