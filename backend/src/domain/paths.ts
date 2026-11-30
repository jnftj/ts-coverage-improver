import { Problem } from './errors';

const misleadingCharacters = /[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

function quotedPath(path: string) {
  if (typeof path !== 'string') return '[expected a string]';
  let escaped = '';
  for (const char of path) {
    const fragment = /[\p{Cf}\p{Zl}\p{Zp}]/u.test(char)
      ? '\\u{' + char.codePointAt(0)!.toString(16) + '}'
      : JSON.stringify(char).slice(1, -1);
    if (escaped.length + fragment.length > 200) return '"' + escaped + '…"';
    escaped += fragment;
  }
  return '"' + escaped + '"';
}

export function safePath(path: string) {
  if (
    typeof path !== 'string' ||
    path.length > 512 ||
    misleadingCharacters.test(path) ||
    path
      .split('/')
      .some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
  ) {
    throw new Problem('invalid', 'Unsupported repository path: ' + quotedPath(path));
  }
  return path;
}
export function isSource(path: string) {
  return (
    /\.tsx?$/.test(path) &&
    !/\.(d|test|spec|generated)\.tsx?$/.test(path) &&
    !/(^|\/)(__tests__|__mocks__|tests?|node_modules|generated|dist|build|coverage|\.next)(\/|$)/.test(
      path,
    ) &&
    !/\.config\.tsx?$/.test(path)
  );
}
