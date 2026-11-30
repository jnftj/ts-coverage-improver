import { Problem } from '../domain/errors';
import type { OperationalLogger } from './operational-log';
import type { PullInspector, ReconciliationStore, SourceHost, SyncRecord } from './ports';
import { pullSynchronizer } from './synchronize-pulls';

type Remote = Pick<SourceHost, 'head'> & Partial<PullInspector>;

export class RepositoryReconciler {
  private readonly now: () => number;
  private readonly intervalMs: number;
  private readonly startedAt: number;
  private readonly logger?: OperationalLogger;

  constructor(
    private readonly store: ReconciliationStore,
    private readonly remote: (repo: string) => Remote,
    options: { intervalMs?: number; now?: () => number; logger?: OperationalLogger } = {},
  ) {
    this.intervalMs = options.intervalMs ?? 300000;
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    this.logger = options.logger;
  }

  dueWindow() {
    return { now: this.now(), startedAt: this.startedAt };
  }

  nextRepository(busyRepositories?: readonly string[]) {
    return this.store.nextSyncRepository(this.now(), this.startedAt, busyRepositories);
  }

  async tick(repo = this.nextRepository()): Promise<boolean> {
    if (!repo || !this.store.reserveReconciliation(repo)) return false;
    try {
      await this.reconcile(repo);
      return true;
    } finally {
      this.store.releaseReconciliation(repo);
    }
  }

  private async reconcile(repo: string) {
    const previous = this.store.readSync(repo);
    const checking: SyncRecord = {
      checkedAt: null,
      nextCheckAt: null,
      headSha: null,
      headBranch: null,
      jobId: null,
      failures: 0,
      ...previous,
      phase: 'checking',
      reason: null,
    };
    this.store.writeSync(repo, checking);
    try {
      const source = this.remote(repo);
      const revision = this.store.pullRevision(repo);
      const head = await source.head();
      // A closed unmerged PR changes eligibility even when the default branch is unchanged.
      await pullSynchronizer(source)(repo, this.store);
      const now = this.now();
      this.store.completeReconciliation(
        repo,
        {
          ...checking,
          phase: 'current',
          headSha: head.sha,
          headBranch: head.branch,
          checkedAt: new Date(now).toISOString(),
          failures: 0,
          nextCheckAt: new Date(now + this.intervalMs).toISOString(),
        },
        revision,
      );
      this.logger?.log('info', 'repository.reconciled', {
        repo,
        phase: this.store.readSync(repo)?.phase,
      });
    } catch (error) {
      if (this.store.isStorageError(error)) throw error;
      if (error instanceof Problem && error.code === 'github-auth') throw error;
      const failures = checking.failures + 1;
      const delay = Math.min(900000, 5000 * 2 ** Math.min(failures - 1, 8));
      const next = Math.max(
        this.now() + delay,
        error instanceof Problem ? (error.retryAt ?? 0) : 0,
      );
      this.store.writeSync(repo, {
        ...checking,
        phase: 'retrying',
        failures,
        nextCheckAt: new Date(next).toISOString(),
        reason: error instanceof Problem ? error.message : 'Repository check failed',
      });
      this.logger?.log(
        'warn',
        'repository.reconciliation_retry',
        { repo, failures, retryAt: next },
        error,
      );
    }
  }
}
