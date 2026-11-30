import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diagnostic } from '../application/text';
import { Problem } from '../domain/errors';
import { isolatedGeneratorCommand, Provider } from './local-generator-sandbox';

const outputLimit = 64000;
const timeoutMs = 180000;

export async function runLocalGenerator({
  provider,
  args,
  profileEnv,
  prompt,
  failureMessage,
  timeout = timeoutMs,
  signal,
}: {
  provider: Provider;
  args: readonly string[];
  profileEnv: readonly string[];
  prompt: string;
  failureMessage: string;
  timeout?: number;
  signal?: AbortSignal;
}): Promise<string> {
  let cwd: string | undefined;
  let stderr = Buffer.alloc(0);
  let detail: string | undefined;
  let cleanup: (() => void) | undefined;
  try {
    signal?.throwIfAborted();
    cwd = await mkdtemp(join(tmpdir(), 'tscoverage-' + provider + '-'));
    const env: NodeJS.ProcessEnv = {};
    for (const name of ['PATH', 'HOME', 'TMPDIR', 'SystemRoot', ...profileEnv]) {
      if (process.env[name]) env[name] = process.env[name];
    }
    const [binary, commandArgs] = await isolatedGeneratorCommand(provider, args, cwd, env);
    signal?.throwIfAborted();
    const child = spawn(binary, commandArgs, {
      cwd,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stop = () => {
      if (child.pid === undefined) return;
      try {
        // Stop subprocesses as well so they cannot hold the output pipes or workdir open.
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer = setTimeout(stop, timeout);
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    };
    const chunks: Buffer[] = [];
    let bytes = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= outputLimit) chunks.push(chunk);
      else stop();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = Buffer.concat([stderr, chunk.subarray(-8192)]).subarray(-8192);
    });
    // An early CLI exit can close stdin before it drains.
    child.stdin.on('error', () => {});
    let spawnError: Error | undefined;
    const exit = new Promise<number | null>((resolve) => {
      child.once('error', (error) => {
        spawnError = error;
      });
      child.once('close', resolve);
    });
    child.stdin.end(prompt);
    const code = await exit;
    signal?.throwIfAborted();
    if (spawnError) throw spawnError;
    if (code !== 0 || bytes > outputLimit) {
      detail =
        bytes > outputLimit
          ? 'The CLI exceeded the response size limit'
          : code === null
            ? 'The CLI was terminated or exceeded its time limit'
            : undefined;
      throw Error();
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Problem) throw error;
    throw new Problem(
      'execution',
      failureMessage,
      undefined,
      detail ?? safeDiagnostic(stderr, args),
    );
  } finally {
    cleanup?.();
    if (cwd) await rm(cwd, { recursive: true, force: true });
  }
}

// RootlessKit can append the entire launcher command on a normal nonzero CLI exit.
const rootlessExit =
  /\[rootlesskit:(?:child|parent)[ \t]*\] error: (?:command \[[^\r\n]*\] exited: |child exited: )?exit status \d+[ \t]*(?:\r?\n|$)/g;

// Prefer actionable categories. Scrub unexpected stderr before it becomes job detail.
function safeDiagnostic(stderr: Buffer, args: readonly string[]) {
  const tail = stderr.toString('utf8').replace(rootlessExit, '');
  const rejectedOption = tail
    .split(/\r?\n/)
    .find((line) =>
      /unknown (?:argument|option)|unexpected argument|unrecognized (?:argument|option)/i.test(
        line,
      ),
    );
  if (rejectedOption) {
    const flag = args.find((arg) => /^--[a-z-]+$/.test(arg) && rejectedOption.includes(arg));
    return flag
      ? 'The installed CLI rejected ' + flag + '. Run make setup.'
      : 'The installed CLI rejected its options. Run make setup.';
  }
  if (
    /(?:not logged in|login required|authentication (?:failed|required)|unauthorized|HTTP 401)/i.test(
      tail,
    )
  )
    return 'The CLI reported an authentication error';
  if (/(?:rate limit|HTTP 429)/i.test(tail)) return 'The CLI reported a rate limit';
  if (/(?:failed to connect|connection refused|network error|timed out)/i.test(tail))
    return 'The CLI reported a connection error';
  if (/^(?:bwrap|sandbox-exec):/m.test(tail))
    return 'The operating-system sandbox could not launch the CLI';
  return diagnostic(tail, 4096) || undefined;
}
