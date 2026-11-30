import { constants } from 'node:fs';
import { access, realpath } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Problem } from '../domain/errors';
import { dataDirectory } from './config';

export type Provider = 'codex' | 'claude';
export type Command = readonly [binary: string, args: readonly string[]];

async function existing(path: string) {
  return realpath(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
}

async function findBinary(name: string, env: NodeJS.ProcessEnv) {
  for (const dir of env.PATH?.split(delimiter) ?? []) {
    if (!isAbsolute(dir)) continue;
    const path = join(dir, name);
    if (
      await access(path, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return realpath(path);
  }
  return undefined;
}

function npmPackage(binary: string) {
  const index = binary.lastIndexOf('/node_modules/');
  if (index < 0) return undefined;
  const root = binary.slice(0, index + '/node_modules'.length);
  const [scope, name] = binary.slice(root.length + 1).split('/');
  if (!scope) return undefined;
  return scope.startsWith('@') && name ? join(root, scope, name) : join(root, scope);
}

function contains(parent: string, candidate: string) {
  const path = relative(parent, candidate);
  return !path || (!isAbsolute(path) && path !== '..' && !path.startsWith('../'));
}

function parentDirectories(path: string) {
  const parents: string[] = [];
  while (dirname(path) !== path) {
    path = dirname(path);
    parents.push(path);
  }
  return parents;
}

function profileSetting(provider: Provider) {
  return provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR';
}

export async function isolatedGeneratorCommand(
  provider: Provider,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<Command> {
  const binary = await findBinary(provider, env);
  if (!binary)
    throw new Problem(
      'execution',
      `Install ${provider} and make it available on PATH. Run make setup.`,
    );
  const home = resolve(env.HOME || homedir());
  const { homedir: nativeHome, uid } = userInfo();
  const setting = profileSetting(provider);
  const selected = process.env[setting] || join(dataDirectory(), 'ai-profile', provider);
  const providerDir = await existing(selected);
  const homeDirs = await Promise.all([home, nativeHome].map(existing));
  const everydayDirs = homeDirs
    .filter((path): path is string => !!path)
    .flatMap((path) => ['.codex', '.claude'].map((name) => join(path, name)));
  const everydayCanonical = await Promise.all(everydayDirs.map(existing));
  if (
    !providerDir ||
    homeDirs.some((path) => path && contains(providerDir, path)) ||
    [...everydayDirs, ...everydayCanonical].some(
      (path) => path && (contains(path, providerDir) || contains(providerDir, path)),
    )
  )
    throw new Problem(
      'execution',
      'Run make setup with a dedicated AI CLI profile outside your everyday profiles.',
    );
  env[setting] = providerDir;
  const node = await findBinary('node', env);
  const nodeHost = await realpath(process.execPath);
  const location = await realpath(cwd);
  const packageDir = npmPackage(binary);
  const installedFiles = new Set([binary, nodeHost, ...(node ? [node] : [])]);
  const installedDirs = new Set(packageDir ? [packageDir] : []);
  // The npm Codex shim locates a platform package next to the installed package.
  if (packageDir && provider === 'codex') {
    const platform = `codex-${process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch}`;
    for (const scope of [dirname(packageDir), join(packageDir, 'node_modules', '@openai')]) {
      const companion = await existing(join(scope, platform));
      if (companion) installedDirs.add(companion);
    }
  }

  const rules: string[] = [];
  if (provider === 'codex') {
    for (const name of ['AGENTS.override.md', 'AGENTS.md']) {
      const rule = await existing(join(providerDir, name));
      if (rule) rules.push(rule);
    }
  }
  env.HOME = location;

  const paths = { binary, location, providerDir, installedFiles, installedDirs, rules };
  if (process.platform === 'darwin')
    return macosSandboxCommand(paths, provider, args, env, { nativeHome, uid });
  if (process.platform === 'linux') return linuxSandboxCommand(paths, args, env);
  throw new Problem(
    'execution',
    'Local AI generation requires macOS sandbox-exec or Linux Bubblewrap.',
  );
}

interface SandboxPaths {
  binary: string;
  location: string;
  providerDir: string;
  installedFiles: Set<string>;
  installedDirs: Set<string>;
  rules: string[];
}

function macosSandboxCommand(
  { binary, location, providerDir, installedFiles, installedDirs, rules }: SandboxPaths,
  provider: Provider,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  { nativeHome, uid }: { nativeHome: string; uid: number },
): Command {
  const filter = (kind: string, path: string) => '(' + kind + ' ' + JSON.stringify(path) + ')';
  const literal = (path: string) => filter('literal', path);
  const subpath = (path: string) => filter('subpath', path);
  const denyOutside = (op: string, allowed: string[]) =>
    `(deny ${op} (with no-log) (require-all (regex #"^/") (require-not (require-any ${allowed.join(' ')}))))`;
  const systemDirs = [
    '/System',
    '/usr/bin',
    '/usr/lib',
    '/usr/share',
    '/bin',
    '/sbin',
    '/Library/Apple',
    '/Library/Preferences',
    '/private/etc',
    '/private/var/db/dyld',
    '/private/var/db/timezone',
    '/private/var/db/DetachedSignatures',
    '/opt/homebrew/Cellar',
    '/opt/homebrew/opt',
    '/usr/local/Cellar',
    '/usr/local/opt',
  ];
  const write = [subpath(location), subpath(providerDir), literal('/dev/null')];
  const dnsSocket = literal('/private/var/run/mDNSResponder');
  // The Security framework brokers Claude's dedicated saved login.
  const loginKeychain = join(nativeHome, 'Library', 'Keychains', 'login.keychain-db');
  const read = [
    ...write,
    ...systemDirs.map(subpath),
    literal('/'),
    literal('/dev/null'),
    literal('/dev/urandom'),
    literal('/dev/random'),
    dnsSocket,
    ...(provider === 'claude' ? [literal(loginKeychain)] : []),
    ...[...installedFiles].map(literal),
    ...[...installedDirs].map(subpath),
  ];
  const denyRules = rules.length
    ? `(deny file-read-data (with no-log) ${rules.map(literal).join(' ')})`
    : '';
  const ancestors = new Set([
    '/etc',
    '/var',
    '/tmp',
    ...[location, providerDir, ...installedDirs, ...installedFiles].flatMap(parentDirectories),
  ]);
  const profileText = [
    '(version 1)(deny default)',
    '(allow sysctl-read process-fork)',
    '(allow signal (target self))',
    '(allow process-exec ' +
      [...installedFiles]
        .map(literal)
        .concat([...installedDirs].map(subpath))
        .join(' ') +
      ')',
    '(allow process-exec (literal "/usr/bin/env"))',
    '(allow file-read-metadata ' + [...read, ...[...ancestors].map(literal)].join(' ') + ')',
    '(allow file-read-data ' + read.join(' ') + ')',
    '(allow file-write* ' + write.join(' ') + ')',
    '(allow network-outbound (remote ip))',
    '(deny network-outbound (remote ip "localhost:*"))',
    '(deny network-outbound (remote unix-socket))',
    '(allow network-outbound ' + dnsSocket + ')',
    '(allow ipc-posix-shm-read-data (ipc-posix-name "apple.shm.notification_center"))',
    // Codex synchronizes macOS managed preferences even when user config is disabled.
    ...(provider === 'codex'
      ? [
          '(allow ipc-posix-shm-read-data (ipc-posix-name "apple.cfprefs.daemonv1")' +
            ' (ipc-posix-name "apple.cfprefs.' +
            uid +
            'v1"))',
        ]
      : []),
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo")' +
      ' (global-name "com.apple.system.notification_center") (global-name "com.apple.mDNSResponder")' +
      ' (global-name "com.apple.SystemConfiguration.DNSConfiguration")' +
      ' (global-name "com.apple.SystemConfiguration.configd")' +
      ' (global-name "com.apple.trustd") (global-name "com.apple.trustd.agent")' +
      ' (global-name "com.apple.SecurityServer")' +
      ' (global-name "com.apple.securityd") (global-name "com.apple.cfprefsd.daemon")' +
      ' (global-name "com.apple.cfprefsd.agent"))',
    denyOutside('file-write*', write),
    denyRules,
  ].join('\n');
  env.TMPDIR = location;
  return ['/usr/bin/sandbox-exec', ['-p', profileText, binary, ...args]];
}

async function linuxSandboxCommand(
  { binary, location, providerDir, installedFiles, installedDirs, rules }: SandboxPaths,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<Command> {
  // A fresh mount namespace exposes system libraries, network configuration, and the selected profile.
  // Keep the profile writable so credential refresh can update the saved login atomically.
  if (rules.length)
    throw new Problem(
      'execution',
      'Use an instruction-free CODEX_HOME for the worker. Sign into that profile with codex login.',
    );
  const bwrap = await findBinary('bwrap', env);
  const rootlesskit = await findBinary('rootlesskit', env);
  if (!bwrap || !rootlesskit)
    throw new Problem(
      'execution',
      'Install Bubblewrap, RootlessKit and slirp4netns with unprivileged namespaces enabled, then rerun make setup.',
    );
  const system = [
    '/usr',
    '/bin',
    '/sbin',
    '/lib',
    '/lib64',
    '/etc/ld.so.cache',
    '/etc/nsswitch.conf',
    '/etc/passwd',
    '/etc/group',
    '/etc/resolv.conf',
    '/etc/hosts',
    '/etc/ssl',
    '/etc/pki',
    '/etc/localtime',
  ];
  return [
    rootlesskit,
    [
      '--net=slirp4netns',
      '--disable-host-loopback',
      '--copy-up=/etc',
      bwrap,
      '--unshare-all',
      // Share only RootlessKit's private namespace so the provider remains reachable.
      '--share-net',
      '--die-with-parent',
      '--new-session',
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--tmpfs',
      '/tmp',
      ...system.flatMap((path) => ['--ro-bind-try', path, path]),
      ...[...installedDirs, ...installedFiles].flatMap((path) => ['--ro-bind', path, path]),
      '--bind',
      providerDir,
      providerDir,
      '--bind',
      location,
      location,
      '--chdir',
      location,
      '--setenv',
      'TMPDIR',
      '/tmp',
      '--',
      binary,
      ...args,
    ],
  ];
}
