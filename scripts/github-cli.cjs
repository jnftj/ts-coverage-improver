const { spawnSync } = require('node:child_process');

function withoutGitHubCredentials(env) {
  const clean = { ...env };
  for (const key of [
    'GITHUB_TOKEN',
    'GH_TOKEN',
    'GH_ENTERPRISE_TOKEN',
    'GITHUB_ENTERPRISE_TOKEN',
  ]) {
    delete clean[key];
  }
  return clean;
}

function withoutLocalProviderOverrides(env) {
  const clean = { ...env };
  for (const key of [
    'CODEX_API_KEY',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'CLAUDE_CODE_OAUTH_TOKEN',
  ])
    delete clean[key];
  return clean;
}

function cliEnvironment() {
  const env = withoutLocalProviderOverrides(withoutGitHubCredentials(process.env));
  for (const key of ['GITHUB_WEBHOOK_SECRET', 'GH_DEBUG']) delete env[key];
  return env;
}

function githubResult(args, { input, interactive = false } = {}) {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    env: cliEnvironment(),
    input,
    stdio: interactive ? 'inherit' : [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
    timeout: interactive ? undefined : 10000,
  });
  if (result.error?.code === 'ENOENT')
    throw new Error('Install GitHub CLI first (on macOS, brew install gh).');
  return result;
}

function github(args, options) {
  const result = githubResult(args, options);
  if (result.status !== 0) return undefined;
  return result.stdout ?? '';
}

function githubToken() {
  return github(['auth', 'token', '--hostname', 'github.com'])?.trim();
}

function authenticateGithub(interactive = Boolean(process.stdin.isTTY)) {
  const user = ['api', '--hostname', 'github.com', 'user', '--jq', '.login'];
  let login = github(user)?.trim();
  if (!login && interactive) {
    console.error('Complete GitHub sign-in in your browser.');
    github(['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'], {
      interactive: true,
    });
    login = github(user)?.trim();
  }
  return login;
}

if (require.main === module) {
  try {
    const login = authenticateGithub(true);
    if (!login) throw new Error('GitHub CLI authentication is unavailable.');
    console.log('Authenticated as %s', login);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  authenticateGithub,
  githubResult,
  githubToken,
  withoutGitHubCredentials,
  withoutLocalProviderOverrides,
};
