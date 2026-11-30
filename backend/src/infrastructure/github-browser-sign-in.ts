import { spawn } from 'node:child_process';
import { GitHubSignIn, GitHubSignInState } from '../application/github-sign-in';

const signInTimeoutMs = 15 * 60 * 1000;
function signInFailure(output: string) {
  if (/keyring|keychain|credential store/i.test(output))
    return 'GitHub CLI could not access the credential store. Check your local login and try again.';
  if (/connection|network|timed out|no such host/i.test(output))
    return 'GitHub sign-in could not reach GitHub. Check the connection and try again.';
  if (/unknown (?:flag|option)/i.test(output))
    return 'The installed GitHub CLI does not support this sign-in flow. Update gh and try again.';
  return 'GitHub sign-in ended before it completed. Try again.';
}

const allowedEnv = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'SYSTEMROOT',
  'TMPDIR',
  'GH_CONFIG_DIR',
  'XDG_CONFIG_HOME',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
];

export class GitHubBrowserSignIn implements GitHubSignIn {
  private state: GitHubSignInState = { state: 'idle' };
  private process?: ReturnType<typeof spawn>;
  private completeUntil = 0;

  status(): GitHubSignInState {
    if (this.state.state === 'complete' && Date.now() >= this.completeUntil)
      return { state: 'idle' };
    return this.state;
  }

  start(): GitHubSignInState {
    if (this.process || Date.now() < this.completeUntil) return this.status();
    this.state = { state: 'starting' };
    const env: NodeJS.ProcessEnv = {
      NO_COLOR: '1',
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
    };
    for (const key of allowedEnv) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }

    const child = spawn(
      'gh',
      [
        'auth',
        'login',
        '--hostname',
        'github.com',
        '--git-protocol',
        'https',
        '--web',
        '--clipboard=false',
      ],
      {
        env,
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: signInTimeoutMs,
        killSignal: 'SIGKILL',
      },
    );
    this.process = child;
    let output = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      output = (output + chunk).slice(-4096);
      if (this.state.state !== 'starting') return;
      // Only the display code leaves this adapter. gh stores the OAuth credential itself.
      const code = /\bone-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(output)?.[1];
      if (code) {
        this.state = { state: 'ready', code };
        output = '';
      }
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      this.state = {
        state: 'failed',
        message:
          error.code === 'ENOENT'
            ? 'Install GitHub CLI on this machine, then try again.'
            : 'Could not start GitHub sign-in. Try again.',
      };
    });
    child.once('close', (code) => {
      this.process = undefined;
      if (this.state.state === 'failed') return;
      if (code === 0) this.completeUntil = Date.now() + 15000;
      this.state =
        code === 0 ? { state: 'complete' } : { state: 'failed', message: signInFailure(output) };
    });
    return this.state;
  }

  close() {
    this.process?.kill('SIGKILL');
  }
}
