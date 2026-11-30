import { resolve } from 'node:path';
import { githubRepository, SavedRepository } from '../application/repositories';
import { isCoverageTarget } from '../domain/coverage';

export function dataDirectory(env: NodeJS.ProcessEnv = process.env) {
  const directory = resolve(env.DATA_DIR ?? 'data');
  if (directory.includes(','))
    throw new Error('Choose a DATA_DIR without commas for Docker mounts.');
  return directory;
}

function integers(env: NodeJS.ProcessEnv) {
  return (name: string, fallback: number, min: number, max: number, message?: string) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isInteger(value) || value < min || value > max)
      throw Error(message ?? `Choose ${name} from ${min} to ${max}`);
    return value;
  };
}

function boolean(env: NodeJS.ProcessEnv, name: string) {
  const value = env[name] ?? 'false';
  if (value !== 'true' && value !== 'false') throw Error(`${name} must be true or false`);
  return value === 'true';
}

export function runnerConfig(env: NodeJS.ProcessEnv = process.env) {
  const integer = integers(env);
  return {
    installTimeoutMs: integer('RUNNER_INSTALL_TIMEOUT_SECONDS', 90, 1, 3600) * 1000,
    suiteTimeoutMs: integer('RUNNER_SUITE_TIMEOUT_SECONDS', 110, 1, 3600) * 1000,
    discoveryTimeoutMs: integer('RUNNER_DISCOVERY_TIMEOUT_SECONDS', 30, 1, 3600) * 1000,
    downloadTimeoutMs: integer('RUNNER_DOWNLOAD_TIMEOUT_SECONDS', 120, 1, 3600) * 1000,
    pids: integer('RUNNER_PIDS_LIMIT', 192, 32, 4096),
    cpus: integer('RUNNER_CPUS', 2, 1, 64),
    memoryMiB: integer('RUNNER_MEMORY_MIB', 1536, 128, 131072),
    tmpfsMiB: integer('RUNNER_TMPFS_MIB', 1024, 128, 131072),
    jestWorkers: integer('RUNNER_JEST_WORKERS', 1, 1, 64),
    packageCacheMiB: integer('RUNNER_PACKAGE_CACHE_MIB', 512, 0, 32768),
  };
}

export function config(env: NodeJS.ProcessEnv = process.env) {
  const integer = integers(env);
  const repo = env.GITHUB_REPOSITORY;
  const threshold = Number(env.COVERAGE_THRESHOLD ?? 80);
  const initial: SavedRepository | undefined = repo
    ? { id: githubRepository(repo), mode: 'github' }
    : undefined;
  if (!isCoverageTarget(threshold)) throw Error('Choose an integer threshold from 1 to 100');
  const port = integer('PORT', 4317, 1, 65535, 'Invalid port');
  const webhookError = 'Choose a valid WEBHOOK_PORT separate from PORT';
  const webhookPort = env.GITHUB_WEBHOOK_SECRET
    ? integer('WEBHOOK_PORT', 4318, 1, 65535, webhookError)
    : Number(env.WEBHOOK_PORT ?? 4318);
  if (env.GITHUB_WEBHOOK_SECRET && webhookPort === port) throw Error(webhookError);
  const intervalSeconds = integer('RECONCILE_INTERVAL_SECONDS', 300, 5, 86400);
  const repairRounds = integer('AI_REPAIR_ROUNDS', 2, 0, 5);
  const workerConcurrency = integer('WORKER_CONCURRENCY', 2, 1, 4);
  return {
    initial,
    requireExistingDatabase: boolean(env, 'REQUIRE_EXISTING_DATABASE'),
    workerConcurrency,
    repairRounds,
    reconcileIntervalMs: intervalSeconds * 1000,
    threshold,
    port,
    webhookPort,
    runner: runnerConfig(env),
    root: process.cwd(),
    dir: dataDirectory(env),
  };
}
