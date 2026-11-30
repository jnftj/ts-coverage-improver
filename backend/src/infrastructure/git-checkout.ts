import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { Checkout } from '../application/ports';
import { githubSignInRequired, Problem } from '../domain/errors';
import { safePath } from '../domain/paths';
import type { WorkerScratchSpace } from './resources';
import { requireCommitSha } from '../domain/commit-sha';

const exec = promisify(execFile);
const options = {
  env: {
    PATH: process.env.PATH,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  },
  timeout: 180_000,
};
export async function fetchGitHubTree(
  repo: string,
  sha: string,
  token?: string,
  resources?: WorkerScratchSpace,
): Promise<Checkout> {
  const revision = requireCommitSha(sha);
  const directory =
    resources?.checkout() ?? (await mkdtemp(join(tmpdir(), 'tscoverage-checkout-')));
  try {
    await exec('git', ['init', '--bare', '--template='], { ...options, cwd: directory });
    const env = {
      ...options.env,
      GIT_CONFIG_COUNT: token ? '1' : '0',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader',
      GIT_CONFIG_VALUE_0: token
        ? 'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64')
        : '',
    };
    try {
      await exec(
        'git',
        [
          '-c',
          'protocol.allow=never',
          '-c',
          'protocol.https.allow=always',
          '-c',
          'http.followRedirects=false',
          '-c',
          'fetch.fsckObjects=true',
          'fetch',
          '--depth=1',
          '--no-tags',
          '--no-recurse-submodules',
          'https://github.com/' + repo + '.git',
          revision,
        ],
        { ...options, env, cwd: directory },
      );
    } catch (error) {
      const { stderr } = error as { stderr?: string };
      if (stderr && /authentication failed|http[^\n]*401/i.test(stderr))
        throw new Problem('github-auth', githubSignInRequired);
      if (stderr && /repository not found|couldn.t find remote ref|not our ref/i.test(stderr))
        throw new Problem(
          'execution',
          'GitHub could not provide the requested commit. Check repository access and rescan.',
        );
      throw new Problem(
        'transient',
        'Could not fetch the pinned GitHub commit. Check GitHub connectivity.',
      );
    }
    const { stdout } = await exec('git', ['rev-parse', 'FETCH_HEAD'], {
      ...options,
      cwd: directory,
    });
    if (stdout.trim() !== sha)
      throw new Problem('execution', 'Git fetched a different commit than requested.');
    return await readGitCommit(directory, sha, () =>
      rm(directory, { recursive: true, force: true }),
    );
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    if (error instanceof Problem) throw error;
    throw new Problem(
      'execution',
      'Could not prepare the Git checkout. Check Git and available disk space.',
    );
  }
}

/** Read exact committed bytes, including files marked export-ignore or export-subst. */
export async function readGitCommit(
  directory: string,
  sha: string,
  close?: Checkout['close'],
): Promise<Checkout> {
  const revision = requireCommitSha(sha);
  const { stdout } = await exec('git', ['ls-tree', '-rz', revision], {
    ...options,
    cwd: directory,
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
  });
  const entries = new TextDecoder('utf-8', { fatal: true }).decode(stdout);
  if (!entries.length) return Object.assign(new Map<string, Buffer>(), { close });
  const paths = new Set<string>();
  const files = entries
    .slice(0, -1)
    .split('\0')
    .map((entry) => {
      const [, mode, oid, rawPath] =
        /^(100644|100755) blob ([0-9a-f]{40})\t(.+)$/s.exec(entry) ?? [];
      if (!oid || !rawPath)
        throw new Problem(
          'execution',
          'The commit contains a symbolic link, submodule or unsupported Git entry.',
        );
      const path = safePath(rawPath);
      const key = path.toLowerCase();
      if (paths.has(key) || path.split('/').includes('node_modules'))
        throw new Problem(
          'execution',
          'The commit contains colliding paths or vendored node_modules.',
        );
      paths.add(key);
      return { path, oid, executable: mode === '100755' };
    });

  const snapshot = await mkdtemp(join(directory, 'snapshot-'));
  // A single Git process serves all blobs using the indexed local pack.
  const child = spawn('git', ['cat-file', '--batch'], {
    ...options,
    cwd: directory,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  try {
    const completed = new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) =>
        code === 0 ? resolve() : reject(Error('Git could not read the object pack')),
      );
    });
    const requests = pipeline(Readable.from(objectRequests(files)), child.stdin);
    const contents = writeBlobs(child.stdout, files, snapshot);
    await Promise.all([completed, requests, contents]);
    const index = new Map(
      files.map((file, position) => [
        file.path,
        {
          filename: join(snapshot, String(position)),
          executable: file.executable,
        },
      ]),
    );
    return {
      get(path) {
        const file = index.get(path);
        return file && readFileSync(file.filename);
      },
      keys: () => index.keys(),
      has: (path) => index.has(path),
      executable: (path) => !!index.get(path)?.executable,
      *[Symbol.iterator]() {
        for (const [path, file] of index) yield [path, readFileSync(file.filename)];
      },
      close: close ?? (() => rm(snapshot, { recursive: true, force: true })),
    };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

function* objectRequests(files: { oid: string }[]) {
  for (const { oid } of files) yield oid + '\n';
}

async function writeBlobs(stream: Readable, files: { oid: string }[], directory: string) {
  const chunks = stream[Symbol.asyncIterator]();
  let pending = Buffer.alloc(0);
  async function nextChunk() {
    const chunk = await chunks.next();
    if (chunk.done) throw Error('Git object stream ended early');
    pending = chunk.value;
  }
  for (const [index, { oid }] of files.entries()) {
    if (!pending.length) await nextChunk();
    let end = pending.indexOf(10);
    let header = '';
    while (end === -1) {
      header += pending.toString('ascii');
      if (header.length > 128) throw Error('Invalid Git object header');
      await nextChunk();
      end = pending.indexOf(10);
    }
    header += pending.toString('ascii', 0, end);
    pending = pending.subarray(end + 1);
    const match = /^([0-9a-f]{40}) blob (\d+)$/.exec(header);
    if (match?.[1] !== oid) throw Error('Unexpected Git blob');
    const size = Number(match[2]);
    if (!Number.isSafeInteger(size)) throw Error('Invalid Git blob size');
    const output = await open(join(directory, String(index)), 'wx');
    try {
      for (let remaining = size; remaining > 0;) {
        if (!pending.length) await nextChunk();
        const length = Math.min(remaining, pending.length);
        const { bytesWritten } = await output.write(pending, 0, length);
        if (!bytesWritten) throw Error('Could not write Git blob');
        remaining -= bytesWritten;
        pending = pending.subarray(bytesWritten);
      }
    } finally {
      await output.close();
    }
    if (!pending.length) await nextChunk();
    if (pending[0] !== 10) throw Error('Invalid Git blob terminator');
    pending = pending.subarray(1);
  }
  if (pending.length || !(await chunks.next()).done) throw Error('Git returned unexpected objects');
}
