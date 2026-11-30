import type { WorkerScratchSpace } from './resources';
import { createHash } from 'node:crypto';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Problem } from '../domain/errors';
import { Tree } from '../application/ports';

type Platform = { os: string; cpu: string; libc: string };
type LockDependency = {
  version?: unknown;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  inBundle?: boolean;
  optional?: boolean;
  os?: string | string[];
  cpu?: string | string[];
  libc?: string | string[];
};
type Integrity = { algorithm: 'sha512' | 'sha256'; digest: string; name: string };
type PackageDownload = { url: string; integrity: Integrity };

const downloadLimit = 250_000_000;

function registryIntegrity(integrity: unknown): Integrity {
  if (typeof integrity !== 'string') throw Error();
  // An npm lock may list multiple SRI hashes. Use a supported hash of the strongest listed kind.
  for (const [algorithm, size] of [
    ['sha512', 64],
    ['sha256', 32],
  ] as const) {
    for (const entry of integrity.split(/\s+/)) {
      if (!entry.startsWith(algorithm + '-')) continue;
      const digest = entry.slice(algorithm.length + 1);
      const bytes = Buffer.from(digest, 'base64');
      if (bytes.length === size && bytes.toString('base64') === digest)
        return { algorithm, digest, name: algorithm + '-' + bytes.toString('hex') + '.tgz' };
    }
  }
  throw Error();
}

function supports(values: string | string[] | undefined, current: string) {
  if (!values) return true;
  const list = typeof values === 'string' ? [values] : values;
  if (list.length === 1 && list[0] === 'any') return true;
  return (
    !list.includes('!' + current) &&
    (list.includes(current) || list.every((value) => value.startsWith('!')))
  );
}

function compatible(dep: LockDependency, platform: Platform) {
  return (
    dep.optional !== true ||
    (supports(dep.os, platform.os) &&
      supports(dep.cpu, platform.cpu) &&
      supports(dep.libc, platform.libc))
  );
}

type VersionCore = readonly [major: number, minor: number, patch: number];
type Semver = { core: VersionCore; prerelease: boolean };

function parseSemver(value: unknown): Semver | undefined {
  if (typeof value !== 'string') return;
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.exec(
      value,
    );
  if (match)
    return { core: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease: !!match[4] };
}

function atLeast(version: Semver, minimum: VersionCore) {
  for (const [index, value] of minimum.entries()) {
    const current = version.core[index]!;
    if (current !== value) return current > value;
  }
  return !version.prerelease;
}

function supportsAssertionCounts(pkg: { version?: unknown } | undefined) {
  const version = parseSemver(pkg?.version);
  return version !== undefined && atLeast(version, [29, 5, 0]);
}

function readManifest(pkg: Buffer | undefined, tree: Tree) {
  if (!pkg) throw new Problem('execution', 'Missing package.json at the repository root');
  if (tree.has('.npmrc'))
    throw new Problem('execution', 'Repository .npmrc files are unsupported by the offline runner');
  if (tree.has('npm-shrinkwrap.json'))
    throw new Problem('execution', 'npm-shrinkwrap.json is unsupported. Use package-lock.json');
  let manifest;
  try {
    manifest = JSON.parse(pkg.toString());
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw Error();
  } catch {
    throw new Problem('execution', 'Invalid package.json');
  }
  return manifest as { workspaces?: unknown };
}

function readLockfile(lock: Buffer | undefined) {
  if (!lock)
    throw new Problem(
      'execution',
      'Missing package-lock.json at the repository root. Use npm with a v2 or v3 lockfile',
    );
  let parsed;
  try {
    parsed = JSON.parse(lock.toString());
  } catch {
    throw new Problem('execution', 'Invalid package-lock.json');
  }
  if (
    ![2, 3].includes(parsed?.lockfileVersion) ||
    !parsed.packages ||
    typeof parsed.packages !== 'object' ||
    Array.isArray(parsed.packages)
  )
    throw new Problem('execution', 'Use a v2 or v3 package-lock.json');
  return parsed.packages as Record<string, LockDependency>;
}

function assertJestSupport(packages: Record<string, LockDependency>) {
  const jest = packages['node_modules/jest'];
  if (!jest) throw new Problem('execution', 'The root package must have Jest in package-lock.json');
  if (!supportsAssertionCounts(jest))
    throw new Problem(
      'execution',
      'The runner requires Jest 29.5.0 or later to confirm passing assertions',
    );
  const circus = Object.entries(packages).filter(([path]) =>
    /(?:^|\/)node_modules\/jest-circus$/.test(path),
  );
  if (!circus.length || circus.some(([, entry]) => !supportsAssertionCounts(entry)))
    throw new Problem(
      'execution',
      'The runner requires jest-circus 29.5.0 or later to confirm passing assertions',
    );
}

function validPlatformValues(values: unknown) {
  return (
    values === undefined ||
    typeof values === 'string' ||
    (Array.isArray(values) && values.every((value) => typeof value === 'string'))
  );
}

function lockedDownload(path: string, dep: LockDependency): PackageDownload | null {
  if (!path) return null;
  try {
    if (!path.startsWith('node_modules/') || !dep || dep.link) throw Error();
    if (dep.inBundle === true) return null;
    if (![dep.os, dep.cpu, dep.libc].every(validPlatformValues)) throw Error();
    const url = new URL(dep.resolved ?? '');
    if (
      url.origin !== 'https://registry.npmjs.org' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !url.pathname.endsWith('.tgz')
    )
      throw Error();
    return { url: url.href, integrity: registryIntegrity(dep.integrity) };
  } catch {
    throw new Problem(
      'execution',
      'Locked dependencies must be npm registry tarballs with valid integrity hashes',
    );
  }
}

export function npmDependencies(tree: Tree) {
  const manifest = tree.get('package.json');
  const lock = tree.get('package-lock.json');
  const { workspaces } = readManifest(manifest, tree);
  if (workspaces)
    throw new Problem('execution', 'npm workspaces are unsupported. Use a single package');
  const packages = readLockfile(lock);
  assertJestSupport(packages);

  const entries: Array<{ dep: LockDependency; download: PackageDownload }> = [];
  for (const [path, dep] of Object.entries(packages)) {
    const download = lockedDownload(path, dep);
    if (download) entries.push({ dep, download });
  }
  return (platform: Platform) =>
    entries.filter(({ dep }) => compatible(dep, platform)).map(({ download }) => download);
}

function verify(bytes: Buffer, { algorithm, digest }: Integrity) {
  return createHash(algorithm).update(bytes).digest('base64') === digest;
}

async function evict(dir: string, limit: number) {
  const names = (await readdir(dir)).filter((name) =>
    /^sha(?:256-[a-f\d]{64}|512-[a-f\d]{128})\.tgz$/.test(name),
  );
  const entries = (
    await Promise.all(
      names.map(async (name) => {
        const path = join(dir, name);
        const info = await stat(path).catch(() => undefined);
        return info?.isFile() ? { path, size: info.size, used: info.mtimeMs } : undefined;
      }),
    )
  ).filter((entry) => entry !== undefined);
  let size = entries.reduce((sum, entry) => sum + entry.size, 0);
  for (const entry of entries.sort((a, b) => a.used - b.used)) {
    if (size <= limit) break;
    await rm(entry.path, { force: true });
    size -= entry.size;
  }
}

export async function fetchPackages(
  entries: PackageDownload[],
  { downloadTimeoutMs, packageCacheMiB }: { downloadTimeoutMs: number; packageCacheMiB: number },
  resources?: WorkerScratchSpace,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const unique = new Map<string, PackageDownload>();
  for (const entry of entries) {
    const old = unique.get(entry.url);
    if (old && old.integrity.name !== entry.integrity.name)
      throw new Problem('execution', 'One locked package URL has conflicting integrity hashes');
    unique.set(entry.url, entry);
  }
  const downloads = [...unique.values()];
  if (downloads.length > 1500)
    throw new Problem('execution', 'Dependency count exceeds the runner limit');
  const dir = resources?.packages() ?? (await mkdtemp(join(tmpdir(), 'tscoverage-packages-')));
  const cacheLimit = packageCacheMiB * 1024 * 1024;
  const cache =
    resources && cacheLimit ? join(dirname(resources.dir), 'npm-package-cache') : undefined;
  if (cache) await mkdir(cache, { recursive: true, mode: 0o700 }).catch(() => {});
  let total = 0;
  const controller = new AbortController();
  const transfer = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), downloadTimeoutMs);
  function count(length: number) {
    total += length;
    if (total > downloadLimit)
      throw new Problem('execution', 'Locked npm tarballs exceed the runner limit of 250 MB');
  }
  async function download() {
    for (let entry = downloads.pop(); entry; entry = downloads.pop()) {
      transfer.throwIfAborted();
      const { url, integrity } = entry;
      const destination = join(dir, createHash('sha256').update(url).digest('hex') + '.tgz');
      const cached = cache && join(cache, integrity.name);
      if (cached) {
        const bytes = await readFile(cached, { signal: transfer }).catch(() => undefined);
        if (bytes && verify(bytes, integrity)) {
          count(bytes.length);
          // The cache and scratch directory normally share a filesystem.
          await link(cached, destination).catch(() =>
            writeFile(destination, bytes, { mode: 0o444, signal: transfer }),
          );
          const now = new Date();
          await utimes(cached, now, now).catch(() => {});
          continue;
        }
        if (bytes) await rm(cached, { force: true }).catch(() => {});
      }
      const response = await fetch(url, { redirect: 'error', signal: transfer });
      if (
        response.status >= 400 &&
        response.status < 500 &&
        response.status !== 408 &&
        response.status !== 429
      )
        throw new Problem(
          'execution',
          'A locked npm tarball could not be fetched (HTTP ' + response.status + ')',
        );
      if (!response.ok || !response.body) throw Error();
      const chunks: Buffer[] = [];
      for await (const bytes of response.body as unknown as AsyncIterable<Uint8Array>) {
        count(bytes.byteLength);
        chunks.push(Buffer.from(bytes));
      }
      const bytes = Buffer.concat(chunks);
      if (!verify(bytes, integrity))
        throw new Problem('execution', 'An npm tarball did not match its lockfile integrity hash');
      await writeFile(destination, bytes, { mode: 0o444, signal: transfer });
      if (cached && bytes.length <= cacheLimit) await link(destination, cached).catch(() => {});
    }
  }
  const pending = Array.from({ length: 8 }, () => download());
  try {
    await Promise.all(pending);
    await chmod(dir, 0o755);
    signal?.throwIfAborted();
    return dir;
  } catch (error) {
    controller.abort();
    await Promise.allSettled(pending);
    await rm(dir, { recursive: true, force: true });
    signal?.throwIfAborted();
    if (error instanceof Problem) throw error;
    throw new Problem('transient', 'Could not fetch locked npm packages within the runner limits');
  } finally {
    clearTimeout(timer);
    if (cache) await evict(cache, cacheLimit).catch(() => {});
  }
}
