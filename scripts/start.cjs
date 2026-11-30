const { spawn } = require('node:child_process');
const { join } = require('node:path');
const { withoutGitHubCredentials, withoutLocalProviderOverrides } = require('./github-cli.cjs');
const { readGeneratedWebhookSecret } = require('./webhook-secret.cjs');
const { existsSync } = require('node:fs');
if (existsSync('.env')) process.loadEnvFile('.env');
const serviceEnv = withoutLocalProviderOverrides(withoutGitHubCredentials(process.env));
const apiEnv = { ...serviceEnv };
const workerEnv = { ...serviceEnv };
delete workerEnv.GITHUB_WEBHOOK_SECRET;
const managed = process.argv.length === 3 && process.argv[2] === '--managed-service';
const names = managed ? [] : process.argv.slice(2);
if (names.some((name) => !['server', 'worker'].includes(name))) throw Error('Unknown service');
if ((!names.length || names.includes('server')) && apiEnv.GITHUB_WEBHOOK_SECRET === undefined) {
  const generatedSecret = readGeneratedWebhookSecret();
  if (generatedSecret) apiEnv.GITHUB_WEBHOOK_SECRET = generatedSecret;
}
const services = names.length ? names : ['server', 'worker'];
const manageRelays = !names.length && Boolean(apiEnv.GITHUB_WEBHOOK_SECRET);
if (services.some((name) => !existsSync('backend/dist/src/' + name + '.js'))) {
  console.error(
    managed
      ? 'Run make setup before starting the app.'
      : 'Build the app with npm run build before starting it.',
  );
  process.exit(78);
}
const children = new Set();
const timers = new Set();
const relays = new Map();
let stopping = false;
let dashboardUrl;
let workerReady = false;

function status() {
  const state = stopping ? 'stopping' : dashboardUrl && workerReady ? 'running' : 'starting';
  return { state, url: dashboardUrl, exitCode: stopping ? process.exitCode : undefined };
}

function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const timer of timers) clearTimeout(timer);
  for (const child of children) child.kill('SIGTERM');
  const grace = setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
  }, 20000);
  grace.unref();
}

function start(name, previousFailures = 0) {
  const started = Date.now();
  const useIpc = managed || (manageRelays && name === 'server');
  const args = managed ? ['--require', join(__dirname, 'managed-child.cjs')] : [];
  args.push('backend/dist/src/' + name + '.js');
  const child = spawn(process.execPath, args, {
    stdio: useIpc ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
    env: name === 'server' ? apiEnv : workerEnv,
  });
  children.add(child);
  if (useIpc) {
    child.on('message', (message) => {
      if (stopping) return;
      if (name === 'worker') {
        if (message?.type === 'worker-ready') workerReady = true;
        return;
      }
      if (managed && message?.type === 'dashboard-ready' && typeof message.url === 'string')
        dashboardUrl = message.url;
      if (manageRelays && message?.type === 'github-repository' && typeof message.repo === 'string')
        startRelay(message.repo);
      if (
        manageRelays &&
        message?.type === 'github-repository-removed' &&
        typeof message.repo === 'string'
      )
        stopRelay(message.repo);
    });
  }
  child.once('error', () => {
    console.error('Unable to launch the %s process.', name);
    stop(1);
  });
  child.once('exit', (code, signal) => {
    children.delete(child);
    if (name === 'server') dashboardUrl = undefined;
    else workerReady = false;
    if (stopping) return;
    // Deliberate shutdown and permanent startup errors are operator decisions.
    if (code === 0 || code === 78) return stop(code);
    const failures = Date.now() - started >= 60000 ? 0 : previousFailures;
    const delay = Math.min(30000, 1000 * 2 ** failures);
    console.error('%s exited (%s). Restarting in %s seconds.', name, signal ?? code, delay / 1000);
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!stopping) start(name, Math.min(failures + 1, 5));
    }, delay);
    timers.add(timer);
  });
}

function startRelay(name) {
  const repo = name.toLowerCase();
  if (!/^[a-z0-9-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/.test(repo) || relays.has(repo)) return;
  const env = { REPO: repo };
  if (apiEnv.GITHUB_WEBHOOK_SECRET !== undefined)
    env.GITHUB_WEBHOOK_SECRET = apiEnv.GITHUB_WEBHOOK_SECRET;
  for (const key of ['PATH', 'HOME', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'WEBHOOK_PORT']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const child = spawn(process.execPath, ['scripts/github-webhook.cjs', '--managed'], {
    stdio: managed ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
    env,
  });
  children.add(child);
  relays.set(repo, child);
  child.once('error', () => {
    children.delete(child);
    if (relays.get(repo) === child) relays.delete(repo);
    console.error('Unable to launch the webhook relay for %s.', repo);
  });
  child.once('exit', (code, signal) => {
    children.delete(child);
    if (relays.get(repo) === child) {
      relays.delete(repo);
      if (!stopping) console.error('Webhook relay for %s exited (%s).', repo, signal ?? code);
    }
  });
}

function stopRelay(name) {
  const repo = name.toLowerCase();
  const child = relays.get(repo);
  if (!child) return;
  relays.delete(repo);
  child.kill('SIGTERM');
}

async function main() {
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  if (managed) {
    const { listenForControl, LOCK_BUSY_EXIT } = require('./service.cjs');
    if (!(await listenForControl(status, stop))) return stop(LOCK_BUSY_EXIT);
  }
  if (stopping) return;
  for (const name of services) start(name);
}

main().catch((error) => {
  console.error(error.message);
  stop(1);
});
