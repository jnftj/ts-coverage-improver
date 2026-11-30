import { setTimeout as delay } from 'node:timers/promises';
import type {
  Generator,
  GitHubCredentials,
  PublicationAdapter,
  ReconciliationStore,
  RepositoryCatalog,
  RunnerAdapter,
  SourceHost,
  WorkScheduler,
  WorkerStore,
} from '../application/ports';
import { RepositoryReconciler } from '../application/reconciliation';
import { Worker } from '../application/worker';
import { Problem } from '../domain/errors';
import type { config } from './config';
import { withWorkerDatabase } from './database-availability';
import { DockerRunner } from './docker';
import { generatedTestInspector } from './generated-test';
import { operationalLog } from './operational-log';
import { GitHub } from './github';
import { RepositoryWorkers } from './repository-workers';
import { WorkerResources } from './resources';
import type { StorageLifecycle } from './storage-lifecycle';

const idleMs = 400;
type RuntimeAdapters = {
  runner: (resources: WorkerResources) => RunnerAdapter;
  repository: (
    id: string,
    token: string,
    resources: WorkerResources,
  ) => SourceHost & PublicationAdapter;
};

type RuntimeStore = WorkerStore &
  ReconciliationStore &
  Pick<StorageLifecycle, 'maintainStorage'> &
  Pick<WorkScheduler, 'nextRepository'> &
  Pick<
    RepositoryCatalog,
    'githubConnection' | 'setGitHubConnection' | 'coverageTarget' | 'cleanRemovedRepository'
  >;

const maintenanceIntervalMs = 60 * 60 * 1000;

export class WorkerRuntime {
  constructor(
    private readonly settings: ReturnType<typeof config>,
    private readonly login: GitHubCredentials,
    private readonly generator: Generator,
    private readonly adapters?: RuntimeAdapters,
  ) {}

  run(signal: AbortSignal, onReady: () => void) {
    const { dir, requireExistingDatabase } = this.settings;
    return withWorkerDatabase(
      dir,
      signal,
      async (store) => {
        // Scratch recovery is exclusive to the owner of the SQLite worker lock.
        const resources = new WorkerResources(dir);
        await resources.recover();
        if (signal.aborted) return;
        store.setGitHubConnection('checking');
        onReady();
        const runner =
          this.adapters?.runner(resources) ??
          new DockerRunner(undefined, resources, this.settings.runner);
        const schedule = new WorkerSchedule(store, this.settings, this.login, {
          runner,
          generator: this.generator,
          repository: (id, credential) =>
            this.adapters?.repository(id, credential, resources) ??
            new GitHub(id, credential, undefined, resources),
        });
        await schedule.consume(signal);
      },
      requireExistingDatabase,
    );
  }
}

class WorkerSchedule {
  private readonly reconciler: RepositoryReconciler;
  private readonly workers: RepositoryWorkers;
  private token: string | undefined;
  private nextLoginCheck = 0;
  private nextMaintenance = 0;

  constructor(
    private readonly store: RuntimeStore,
    private readonly settings: ReturnType<typeof config>,
    private readonly login: GitHubCredentials,
    private readonly services: {
      runner: RunnerAdapter;
      generator: Generator;
      repository: (id: string, token: string) => SourceHost & PublicationAdapter;
    },
  ) {
    this.reconciler = new RepositoryReconciler(store, (id) => this.repository(id), {
      intervalMs: settings.reconcileIntervalMs,
      logger: operationalLog,
    });
    this.workers = new RepositoryWorkers((busy) =>
      store.nextRepository('github', busy, this.reconciler.dueWindow()),
    );
  }

  consume(signal: AbortSignal) {
    const turns = [
      (stopping: AbortSignal) => this.checkLogin(stopping),
      () => this.maintainStorage(),
      () => this.reconcile(),
      ...Array.from(
        { length: this.settings.workerConcurrency },
        () => (stopping: AbortSignal) => this.runJob(stopping),
      ),
    ];
    return runLanes(signal, turns);
  }

  private repository(id: string, credential = this.token) {
    if (!credential) throw new Problem('github-auth', 'Sign in to GitHub to continue.');
    return this.services.repository(id, credential);
  }

  private async checkLogin(stopping: AbortSignal) {
    if (Date.now() < this.nextLoginCheck) return false;
    const scheduled = this.nextLoginCheck;
    const connection = await this.login.check();
    if (stopping.aborted || scheduled !== this.nextLoginCheck) return false;
    if (connection.state !== 'checking' || this.store.githubConnection() !== 'sign-in-required')
      this.store.setGitHubConnection(connection.state);
    this.token = connection.state === 'connected' ? connection.token : undefined;
    this.nextLoginCheck = Date.now() + (this.token ? 30000 : 5000);
    return false;
  }

  private async maintainStorage() {
    try {
      this.store.cleanRemovedRepository();
      if (Date.now() >= this.nextMaintenance) {
        this.nextMaintenance = Date.now() + maintenanceIntervalMs;
        this.store.maintainStorage();
      }
    } catch (error) {
      operationalLog.log('warn', 'worker.storage_maintenance_failed', undefined, error);
    }
    return false;
  }

  private async reconcile() {
    const credential = this.token;
    if (!credential) return false;
    // A stale PR list from reconciliation must not overwrite a job's publication.
    await this.workers.tick(
      ({ id }) => this.withCredentials(credential, () => this.reconciler.tick(id)),
      (busy) => {
        const id = this.reconciler.nextRepository(busy);
        return id ? { id, mode: 'github' } : undefined;
      },
    );
    return false;
  }

  private async runJob(stopping: AbortSignal) {
    const credential = this.token;
    if (!credential) return false;
    return this.workers.tick(({ id }) =>
      this.withCredentials(credential, async () => {
        const source = this.repository(id, credential);
        const threshold = this.store.coverageTarget(id) ?? this.settings.threshold;
        const context = { repo: id, store: this.store, threshold };
        await new Worker(context, source, this.services.runner, this.services.generator, source, {
          logger: operationalLog,
          repairRounds: this.settings.repairRounds,
          candidateInspector: generatedTestInspector,
        }).tick(stopping);
      }),
    );
  }

  private async withCredentials(credential: string, run: () => Promise<unknown>) {
    try {
      await run();
    } catch (error) {
      if (!(error instanceof Problem) || error.code !== 'github-auth') throw error;
      if (this.token !== credential) return;
      this.store.setGitHubConnection('sign-in-required');
      this.login.reject(credential);
      this.token = undefined;
      this.nextLoginCheck = Date.now() + 5000;
    }
  }
}

type WorkerTurn = (signal: AbortSignal) => Promise<boolean>;

async function runLanes(signal: AbortSignal, turns: WorkerTurn[]) {
  const controller = new AbortController();
  const stopping = AbortSignal.any([signal, controller.signal]);
  let failure: { error: unknown } | undefined;
  await Promise.all(
    turns.map(async (turn) => {
      try {
        await runLane(turn, stopping);
      } catch (error) {
        failure ??= { error };
        controller.abort();
      }
    }),
  );
  if (failure) throw failure.error;
}

async function runLane(turn: WorkerTurn, stopping: AbortSignal) {
  while (!stopping.aborted) {
    if (await turn(stopping)) continue;
    await delay(idleMs, undefined, { signal: stopping }).catch((error) => {
      if (!stopping.aborted) throw error;
    });
  }
}
