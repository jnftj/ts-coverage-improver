import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { GitHubCredentials, GitHubLoginState } from '../application/ports';

const exec = promisify(execFile);

async function savedGitHubToken() {
  const env = { ...process.env };
  for (const name of [
    'GITHUB_TOKEN',
    'GH_TOKEN',
    'GH_ENTERPRISE_TOKEN',
    'GITHUB_ENTERPRISE_TOKEN',
    'CODEX_API_KEY',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'GITHUB_WEBHOOK_SECRET',
    'GH_DEBUG',
  ])
    delete env[name];
  const { stdout } = await exec('gh', ['auth', 'token', '--hostname', 'github.com'], {
    env,
    timeout: 5000,
  });
  return stdout.trim();
}

export class GitHubLogin implements GitHubCredentials {
  private rejectedToken?: string;

  constructor(
    private readonly readToken = savedGitHubToken,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  reject(token?: string) {
    this.rejectedToken = token;
  }

  async check(): Promise<GitHubLoginState> {
    let token: string;
    try {
      token = await this.readToken();
    } catch {
      return { state: 'sign-in-required' } as const;
    }
    if (!token || token === this.rejectedToken) return { state: 'sign-in-required' } as const;
    try {
      const response = await this.fetcher('https://api.github.com/user', {
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) return { state: 'connected', token } as const;
      if (response.status === 401) {
        this.reject(token);
        return { state: 'sign-in-required' } as const;
      }
    } catch {
      // A temporary network failure does not require signing in again.
    }
    return { state: 'checking' } as const;
  }
}
