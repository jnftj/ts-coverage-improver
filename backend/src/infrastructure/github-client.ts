import { githubSignInRequired, Problem } from '../domain/errors';
import { isRepositoryId } from '../domain/repository-id';

export type Ref = { object: { sha: string } };
export type Commit = { tree: { sha: string }; parents: { sha: string }[] };
export type Pull = {
  html_url: string;
  state: 'open' | 'closed';
  base: { ref: string };
  head: { sha: string; ref: string; repo: { full_name: string } | null };
};

export function retryTime(headers: Headers, now: number) {
  const after = headers.get('retry-after');
  const reset =
    headers.get('x-ratelimit-remaining') === '0'
      ? Number(headers.get('x-ratelimit-reset')) * 1000
      : 0;
  const afterTime =
    after && /^\d+$/.test(after) ? now + Number(after) * 1000 : Date.parse(after ?? '');
  return Math.max(
    Number.isSafeInteger(reset) ? reset : 0,
    Number.isSafeInteger(afterTime) ? afterTime : 0,
  );
}

export function classifyFailure(
  response: Pick<Response, 'status' | 'headers'>,
  method: string,
  path: string,
  body: unknown,
  now: number,
): Problem {
  if (response.status === 401) return new Problem('github-auth', githubSignInRequired);
  if (response.status === 409) {
    const error = body as { message?: unknown } | null;
    if (typeof error?.message === 'string' && /^Git Repository is empty\.?$/.test(error.message))
      return new Problem('execution', 'The GitHub repository is empty.');
  }
  const retryAt = retryTime(response.headers, now);
  const retry =
    (response.status === 403 && retryAt > 0) ||
    response.status >= 500 ||
    [408, 409, 429].includes(response.status) ||
    response.headers.get('x-ratelimit-remaining') === '0';
  if (
    !retry &&
    method !== 'GET' &&
    path.startsWith('/git/') &&
    [403, 404].includes(response.status)
  )
    return new Problem(
      'execution',
      'The connected GitHub account has no push access to this repository.',
    );
  if (!path && response.status === 404)
    return new Problem(
      'execution',
      'GitHub repository not found or the connected account has no access.',
    );
  return new Problem(
    retry ? 'transient' : 'execution',
    'GitHub request failed (HTTP ' + response.status + ')',
    retryAt,
  );
}

export class GitHubClient {
  constructor(
    readonly repo: string,
    private readonly token?: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    if (!isRepositoryId(repo)) throw Error('Invalid GitHub repository');
  }

  async request<T>(
    path: string,
    body?: unknown,
    optional = false,
    method = body === undefined ? 'GET' : 'POST',
  ): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher('https://api.github.com/repos/' + this.repo + path, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
        headers: {
          ...(this.token ? { Authorization: 'Bearer ' + this.token } : {}),
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Problem('transient', 'GitHub network request failed');
    }
    if (optional && response.status === 404) return null as T;
    if (method === 'DELETE' && (response.status === 204 || response.status === 422))
      return null as T;
    if (!response.ok || response.status === 401) {
      const body = response.status === 409 ? await response.json().catch(() => null) : null;
      throw classifyFailure(response, method, path, body, Date.now());
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new Problem('transient', 'GitHub returned an incomplete response');
    }
  }
  pullUrl(pull: Pull) {
    const prefix = 'https://github.com/' + this.repo.toLowerCase() + '/pull/';
    const url = pull.html_url;
    if (
      typeof url !== 'string' ||
      !url.toLowerCase().startsWith(prefix) ||
      !/^[1-9]\d*$/.test(url.slice(prefix.length))
    ) {
      throw new Problem('execution', 'GitHub returned an invalid pull request URL');
    }
    return url;
  }
  pullNumber(url: string) {
    const prefix = 'https://github.com/' + this.repo.toLowerCase() + '/pull/';
    const number = url.slice(prefix.length);
    if (!url.toLowerCase().startsWith(prefix) || !/^[1-9]\d*$/.test(number))
      throw new Problem('execution', 'Invalid tracked GitHub pull request URL');
    return number;
  }
}
