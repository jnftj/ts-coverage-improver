const { spawnSync } = require('node:child_process');
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} = require('node:fs');
const { dirname, isAbsolute, join, relative, resolve } = require('node:path');
const { homedir } = require('node:os');
const { createInterface } = require('node:readline/promises');
const { setTimeout: delay } = require('node:timers/promises');
const { parseEnv } = require('node:util');
const {
  authenticateGithub,
  withoutGitHubCredentials,
  withoutLocalProviderOverrides,
} = require('./github-cli.cjs');

const providers = {
  codex: {
    name: 'Codex',
    status: ['-c', 'cli_auth_credentials_store="file"', 'login', 'status'],
    login: ['-c', 'cli_auth_credentials_store="file"', 'login'],
  },
  claude: {
    name: 'Claude Code',
    status: ['auth', 'status'],
    login: ['auth', 'login'],
  },
};
const providerIds = Object.keys(providers);
const root = resolve(__dirname, '..');
const interactive = process.stdin.isTTY && process.stdout.isTTY;
const color = process.stdout.isTTY && !Object.hasOwn(process.env, 'NO_COLOR');

function paint(code, text) {
  return color ? '\x1b[' + code + 'm' + text + '\x1b[0m' : text;
}

function readCommand(bin, args, extraEnvironment) {
  const result = spawnSync(bin, args, {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...setupEnvironment(), ...extraEnvironment },
  });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

function setupEnvironment(startingService = false, current = process.env) {
  const env = withoutLocalProviderOverrides(withoutGitHubCredentials(current));
  if (!startingService) delete env.GITHUB_WEBHOOK_SECRET;
  env.BUILDKIT_PROGRESS ??= 'plain';
  return env;
}

function run(bin, args, message, startingService = false, extraEnvironment) {
  const result = spawnSync(bin, args, {
    stdio: 'inherit',
    env: { ...setupEnvironment(startingService), ...extraEnvironment },
  });
  if (result.status !== 0) throw new Error(message);
}

function versionAtLeast(version, minimum) {
  const parts = (value) => value.split('.').map(Number);
  const actual = parts(version ?? '');
  const expected = parts(minimum);
  for (const [index, part] of expected.entries()) {
    if (!Number.isInteger(actual[index])) return false;
    if (actual[index] !== part) return actual[index] > part;
  }
  return true;
}

function checkRequirements() {
  const requiredNode = readFileSync('.nvmrc', 'utf8').trim();
  const { node, sqlite } = process.versions;
  if (!versionAtLeast(node, requiredNode) || !versionAtLeast(sqlite, '3.51.3')) {
    throw new Error(
      'Use Node ' +
        requiredNode +
        ' or newer with a patched SQLite runtime. Found Node ' +
        node +
        '. Run nvm install && nvm use, or install it from https://nodejs.org/en/download.',
    );
  }
  const npm = readCommand('npm', ['--version']);
  if (!versionAtLeast(npm, '10.0.0')) throw new Error('Install npm 10 or newer with Node.');
  console.log('  Node %s · npm %s · SQLite %s', node, npm, sqlite);

  if (!readCommand('git', ['--version'])) throw new Error('Install Git and add it to PATH.');
  if (!readCommand('gh', ['--version']))
    throw new Error('Install GitHub CLI from https://cli.github.com.');
  if (
    process.platform === 'linux' &&
    !['bwrap', 'rootlesskit', 'slirp4netns'].every((tool) => readCommand(tool, ['--version']))
  )
    throw new Error(
      'Install Bubblewrap, RootlessKit and slirp4netns with unprivileged namespaces enabled.',
    );
  const docker = readCommand('docker', ['info', '--format', '{{.OSType}} {{.ServerVersion}}']);
  if (!docker?.startsWith('linux ')) {
    throw new Error('Start Docker Desktop or Docker Engine with Linux containers enabled.');
  }
  console.log(
    '  Git · GitHub CLI · Docker Engine %s (Linux containers)',
    docker.slice('linux '.length),
  );
}

async function chooseProvider(installed, requested, saved, ask) {
  if (requested && !providerIds.includes(requested)) {
    throw new Error('Choose AI_PROVIDER=codex or AI_PROVIDER=claude.');
  }
  if (requested) {
    if (!installed.includes(requested))
      throw new Error(providers[requested].name + ' is unavailable on PATH.');
    return requested;
  }
  if (!installed.length) {
    throw new Error(
      'Install an AI CLI, then rerun make setup. Codex: https://developers.openai.com/codex/cli/ · ' +
        'Claude Code: https://code.claude.com/docs/en/setup',
    );
  }
  if (installed.includes(saved)) return saved;
  if (!ask) {
    if (saved && providerIds.includes(saved)) {
      throw new Error(
        providers[saved].name +
          ' was selected previously and is unavailable. Choose an installed AI_PROVIDER.',
      );
    }
    if (installed.length === 1) return installed[0];
    throw new Error(
      'Both CLIs are available. Run make setup in a terminal or specify AI_PROVIDER=codex or AI_PROVIDER=claude.',
    );
  }
  const options = installed.map((id, index) => '  ' + (index + 1) + '. ' + providers[id].name);
  console.log(options.join('\n'));
  for (;;) {
    const response = (await ask('  Which CLI should generate tests? [1] ')).trim();
    const choice = response === '' ? 1 : Number(response);
    if (Number.isInteger(choice) && installed[choice - 1]) return installed[choice - 1];
    console.log('  Enter a number from the list.');
  }
}

function updateSetting(original, key, value) {
  const assignment = key + '=' + value;
  const lines = original.split('\n');
  const isAssignment = new RegExp('^[ \\t]*(?:export[ \\t]+)?' + key + '[ \\t]*=');
  // Ask Node's dotenv parser which line sets the value, including when another value spans lines.
  const probe = '__tscoverage_setup_provider__';
  const index = lines.findLastIndex((line, position) => {
    if (!isAssignment.test(line)) return false;
    const trial = lines.with(position, key + '=' + probe);
    return parseEnv(trial.join('\n'))[key] === probe;
  });
  if (index === -1) {
    while (lines.at(-1) === '') lines.pop();
    lines.push(assignment);
  } else {
    lines[index] = assignment;
  }
  return lines.join('\n');
}

function saveProvider(file, original, provider, version, customProfile) {
  let updated = updateSetting(original, 'AI_PROVIDER', provider);
  if (version) updated = updateSetting(updated, 'AI_CLI_VERSION', version);
  if (customProfile)
    updated = updateSetting(updated, customProfile.key, JSON.stringify(customProfile.location));
  const contents = updated.endsWith('\n') ? updated : updated + '\n';
  if (existsSync(file) && contents === original) return;
  const temporary = mkdtempSync(join(dirname(file), '.setup-env-'));
  try {
    const draft = join(temporary, 'env');
    writeFileSync(draft, contents, { mode: 0o600 });
    renameSync(draft, file);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function connectGithub() {
  const account = authenticateGithub(interactive);
  if (!account) throw new Error('GitHub sign-in failed. Run make auth-github and rerun setup.');
  console.log('  GitHub connected as %s', account);
}

function dedicatedProviderProfile(id) {
  const key = id === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR';
  const custom = Boolean(process.env[key]);
  const directory = resolve(root, process.env.DATA_DIR ?? 'data');
  if (directory.includes(','))
    throw new Error('Choose a DATA_DIR without commas for Docker mounts.');
  const path = resolve(process.env[key] || join(directory, 'ai-profile', id));
  const home = homedir();
  const profiles = [join(home, '.codex'), join(home, '.claude')];
  const canonical = (value) => (existsSync(value) ? realpathSync(value) : value);
  const contains = (parent, candidate) => {
    const suffix = relative(parent, candidate);
    return !suffix || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('../'));
  };
  const validate = (candidate) => {
    if (
      contains(candidate, home) ||
      [...profiles, ...profiles.map(canonical)].some(
        (profile) => contains(profile, candidate) || contains(candidate, profile),
      )
    )
      throw new Error(
        'Set ' + key + ' to a dedicated directory outside your everyday AI profiles.',
      );
  };
  validate(path);
  mkdirSync(path, { mode: 0o700, recursive: true });
  const location = canonical(path);
  validate(location);
  process.env[key] = location;
  const privateHome = join(location, 'setup-home');
  mkdirSync(privateHome, { mode: 0o700, recursive: true });
  return { key, location, custom, privateHome };
}

function connectProvider(id) {
  const profile = providers[id];
  const selected = dedicatedProviderProfile(id);
  const environment = { HOME: selected.privateHome };
  const authenticated = () => {
    const status = readCommand(id, profile.status, environment);
    if (id === 'codex') return status !== undefined;
    try {
      return JSON.parse(status).loggedIn === true;
    } catch {
      return false;
    }
  };
  if (!authenticated() && interactive) {
    console.log('  Complete %s sign-in using the CLI or browser.', profile.name);
    run(id, profile.login, profile.name + ' sign-in did not complete.', false, environment);
  }
  if (!authenticated()) {
    throw new Error(
      profile.name +
        ' sign-in is required. Run ' +
        [
          'HOME=' + JSON.stringify(selected.privateHome),
          selected.key + '=' + JSON.stringify(selected.location),
          id,
          ...profile.login,
        ].join(' ') +
        ' and rerun setup.',
    );
  }
  console.log('  %s profile connected', profile.name);
  return selected;
}

async function confirmDashboard() {
  const { serviceStatus } = require('./service.cjs');
  const service = await serviceStatus();
  if (service.state !== 'running' || !service.url)
    throw new Error('The service is unavailable. Check make logs.');
  const end = Date.now() + 25_000;
  do {
    const result = await fetch(new URL('/api/github/connection', service.url), {
      signal: AbortSignal.timeout(2000),
    })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
    if (result?.state === 'connected') return service.url;
    if (result?.state === 'sign-in-required')
      throw new Error('The worker could not sign in to GitHub. Check make logs.');
    await delay(400);
  } while (Date.now() < end);
  throw new Error('The worker did not become ready. Check make status and make logs.');
}

async function setup() {
  process.chdir(root);
  let stage = 0;
  const step = async (title, action) => {
    console.log(paint('36;1', '\n[' + ++stage + '/8] ' + title));
    const result = await action();
    console.log(paint('32', '  ✓ ' + title));
    return result;
  };
  console.log(paint('1', 'TS Coverage Improver setup'));

  await step('Check prerequisites', checkRequirements);
  const envFile = resolve('.env');
  const requested = process.env.AI_PROVIDER;
  const settings = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
  for (const name of [
    'DATA_DIR',
    'CODEX_HOME',
    'CLAUDE_CONFIG_DIR',
    'GH_CONFIG_DIR',
    'XDG_CONFIG_HOME',
  ]) {
    if (settings[name] && process.env[name] === undefined) process.env[name] = settings[name];
  }
  const provider = await step('Choose an AI CLI', async () => {
    const versions = new Map(providerIds.map((id) => [id, readCommand(id, ['--version'])]));
    for (const [id, version] of versions) {
      console.log('  %s: %s', providers[id].name, version?.split('\n')[0] || 'unavailable');
    }
    const terminal = interactive
      ? createInterface({ input: process.stdin, output: process.stdout })
      : undefined;
    try {
      const id = await chooseProvider(
        providerIds.filter((id) => versions.get(id)),
        requested,
        settings.AI_PROVIDER,
        terminal && ((question) => terminal.question(question)),
      );
      console.log('  Selected %s', providers[id].name);
      return id;
    } finally {
      terminal?.close();
    }
  });
  const selectedProfile = await step('Connect GitHub and the AI CLI', () => {
    connectGithub();
    return connectProvider(provider);
  });
  await step('Install dependencies and build the app', () => {
    run(
      'npm',
      ['ci', '--no-audit', '--no-fund'],
      'Dependency installation failed. Check npm and network access.',
    );
    run('npm', ['run', 'build'], 'The app build failed. Review the output above.');
  });
  await step('Build the offline Jest runner', () => {
    run(
      'npm',
      ['run', 'images:runner'],
      'The Jest image build failed. Check Docker and registry access.',
    );
  });
  const version = await step('Verify test generation', async () => {
    const {
      createLocalGenerator,
      localGeneratorVersion,
    } = require('../backend/dist/src/infrastructure/local-generator.js');
    const { Problem } = require('../backend/dist/src/domain/errors.js');
    const { diagnostic } = require('../backend/dist/src/application/text.js');
    try {
      const version = await localGeneratorVersion(provider);
      const test = await createLocalGenerator(provider).generate({
        path: 'src/readiness.ts',
        destination: 'src/readiness.test.ts',
        source: 'export const ready = () => true;',
        examples: '',
        uncovered: [1],
      });
      if (!/\b(?:test|it)\s*\(/.test(test) || !/\bexpect\s*\(/.test(test))
        throw new Error(providers[provider].name + ' did not return the expected Jest test.');
      return version;
    } catch (error) {
      if (!(error instanceof Problem) || !error.detail) throw error;
      const detail = diagnostic(error.detail, 1500);
      if (!detail) throw error;
      throw new Error(error.message + '\n  ' + detail.replace(/\n/g, '\n  '), { cause: error });
    }
  });
  await step('Save local settings and webhook secret', () => {
    saveProvider(
      envFile,
      existsSync(envFile) ? readFileSync(envFile, 'utf8') : '',
      provider,
      version,
      selectedProfile.custom ? selectedProfile : undefined,
    );
    process.env.AI_PROVIDER = provider;
    process.env.AI_CLI_VERSION = version;
    run(
      process.execPath,
      ['scripts/webhook-secret.cjs'],
      'Could not prepare the local webhook signing secret.',
    );
  });
  const url = await step('Start the dashboard and check the worker', async () => {
    run(
      process.execPath,
      ['scripts/service.cjs', 'restart'],
      'The dashboard could not start. Check make logs.',
      true,
    );
    return confirmDashboard();
  });
  console.log('\n' + paint('32;1', 'Ready') + '  ' + url);
  console.log('  Add a GitHub repository in the dashboard to begin.');
  console.log('  make status · make logs · make stop');
}

if (require.main === module) {
  setup().catch((error) => {
    console.error(paint('31;1', '\nSetup failed') + '  ' + error.message);
    process.exitCode = 1;
  });
}

module.exports = { chooseProvider, saveProvider, setupEnvironment, versionAtLeast };
