import { Problem } from './errors';

const identity = /^([a-z\d-]+)\/([a-z\d_.-]+)$/i;

export function isRepositoryId(value: string) {
  const match = identity.exec(value);
  return !!match && match[2] !== '.' && match[2] !== '..';
}

export function parseRepositoryId(input: unknown) {
  if (typeof input === 'string') {
    const name = repositoryPath(input.trim())
      .replace(/\/$/, '')
      .replace(/\.git$/i, '');
    if (isRepositoryId(name)) return name;
  }
  throw new Problem('invalid', 'Enter a GitHub repository URL or owner/repository.');
}

function repositoryPath(input: string) {
  if (/^git@github\.com:/i.test(input)) return input.slice('git@github.com:'.length);
  if (!/^(?:https?:\/\/|(?:www\.)?github\.com\/)/i.test(input)) return input;

  try {
    const url = new URL(/^https?:\/\//i.test(input) ? input : 'https://' + input);
    if (
      !['github.com', 'www.github.com'].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.port
    )
      return '';
    const [, owner, name] = url.pathname.split('/');
    return owner && name ? owner + '/' + name : '';
  } catch {
    return '';
  }
}
