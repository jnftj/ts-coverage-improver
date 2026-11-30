import { runningStages } from '../domain/job-stages';
import { CoverageRepository } from '../domain/repository';
import { Job as JobAggregate, type JobRecord as Job } from '../domain/job';
import { decodeJob, decodeRepository } from './sqlite-rows';
import { prepare } from './sqlite-statements';
import type { Stage } from '../domain/job-stages';
import { ImprovementInProgress, Problem } from '../domain/errors';
import { JobRequest } from '../application/ports';
import { SavedRepository } from '../application/repositories';
import type { SqliteConnection } from './sqlite-connection';
import { active, running, dueReconciliation } from './sqlite-queries';
import type {
  JobQueue,
  PullRegistry,
  RepositoryCatalog,
  SnapshotStore,
  SyncState,
  WorkScheduler,
} from '../application/ports';
import type { JobRecordStore } from './sqlite-job-records';

export class SqliteJobQueue implements Omit<JobQueue, 'get' | 'update'>, WorkScheduler {
  constructor(
    private readonly storage: SqliteConnection,
    private readonly records: JobRecordStore,
    private readonly repositories: Pick<RepositoryCatalog, 'repository' | 'setGitHubConnection'>,
    private readonly preview: {
      snapshots: Pick<SnapshotStore, 'latestScan'>;
      pulls: Pick<PullRegistry, 'filePulls'>;
      sync: SyncState;
    },
  ) {}

  private get db() {
    return this.storage.db;
  }

  isStorageError(error: unknown) {
    return this.storage.isStorageError(error);
  }
  nextRepository(
    mode?: SavedRepository['mode'],
    busyRepositories: readonly string[] = [],
    reconciliation?: { now: number; startedAt: number },
  ) {
    const dueFilter = reconciliation
      ? `AND NOT EXISTS (
          SELECT 1 FROM repositories r LEFT JOIN repository_sync y ON y.repo=r.id
          WHERE r.id=j.repo AND r.mode='github' AND ${dueReconciliation}
        )`
      : '';
    const row = prepare(
      this.db,
      `
      SELECT r0.id,r0.mode FROM jobs j JOIN repositories r0 ON r0.id=j.repo
      WHERE r0.removing=0 AND j.stage='queued' AND j.available<=? AND (? IS NULL OR r0.mode=?)
        AND j.repo NOT IN (SELECT value FROM json_each(?))
        AND NOT EXISTS(SELECT 1 FROM jobs r WHERE r.repo=j.repo AND r.stage IN (${running}))
        ${dueFilter}
      ORDER BY j.rowid LIMIT 1
    `,
    );
    const bindings = [Date.now(), mode ?? null, mode ?? null, JSON.stringify(busyRepositories)];
    const candidate = reconciliation
      ? row.get(
          {
            now: new Date(reconciliation.now).toISOString(),
            startedAt: new Date(reconciliation.startedAt).toISOString(),
          },
          ...bindings,
        )
      : row.get(...bindings);
    return decodeRepository(candidate);
  }
  enqueue(repo: string, kind: Job['kind'], request: JobRequest = {}, validateNew?: () => void) {
    return this.storage.tx(() => {
      const scan = kind === 'scan';
      if (prepare(this.db, 'SELECT 1 FROM repositories WHERE id=? AND removing=1').get(repo))
        throw new Problem(
          'conflict',
          'Repository removal is still in progress. Try again shortly.',
        );
      const existing = decodeJob(
        prepare(
          this.db,
          `SELECT * FROM jobs WHERE repo=? AND ${scan ? "kind='scan'" : "kind IN ('improvement','resolution') AND target IS ?"}
          AND stage IN (${active}) ${scan ? "ORDER BY (stage='queued') DESC, rowid" : 'ORDER BY rowid'} LIMIT 1`,
        ).get(repo, ...(scan ? [] : [request.target ?? null])),
      );
      if (existing) {
        if (!scan) throw new ImprovementInProgress(existing);
        if (request.force && existing.stage === 'queued' && !existing.force) {
          prepare(this.db, 'UPDATE jobs SET force=1 WHERE id=?').run(existing.id);
          existing.force = true;
        }
        if (!request.force || existing.force) return existing;
        // An unforced running scan may reuse the current measurement. Queue a forced follow-up.
      }
      // Read the latest snapshot and PR state under the same write lock used to claim the file.
      validateNew?.();
      prepare(this.db, 'INSERT OR IGNORE INTO repositories(id) VALUES (?)').run(repo);
      const job = this.records.insertJob(repo, kind, request);
      if (kind === 'scan') {
        prepare(
          this.db,
          `
          UPDATE repository_sync SET phase='pending',reason=NULL,jobId=? WHERE repo=? AND phase='scan-failed'
        `,
        ).run(job.id, repo);
      }
      return job;
    });
  }
  claim(repo: string) {
    return this.storage.tx(() => {
      if (!this.repositories.repository(repo)) return;
      const now = Date.now();
      const job = decodeJob(
        prepare(
          this.db,
          `
        SELECT * FROM jobs WHERE repo=? AND stage='queued' AND available<=?
          AND NOT EXISTS(SELECT 1 FROM jobs WHERE repo=? AND stage IN (${running}))
        ORDER BY rowid LIMIT 1
      `,
        ).get(repo, now, repo),
      );
      if (!job) return;
      const { available: _available, ...claimed } = new JobAggregate(job).claim(now).toRecord();
      this.persistLifecycle(job, { ...claimed, available: 0 });
      return claimed;
    });
  }
  cancelQueued(id: string) {
    return this.storage.tx(() => {
      const job = this.records.get(id);
      if (!job || job.stage !== 'queued') return false;
      this.persistCancellation(job);
      return true;
    });
  }
  requestCancellation(id: string) {
    return this.storage.tx(() => {
      const job = this.records.get(id);
      if (!job) return false;
      if (job.stage === 'queued') {
        this.persistCancellation(job);
        return true;
      }
      if (!(runningStages as readonly Stage[]).includes(job.stage)) return false;
      if (job.stage === 'publishing' || job.artifact)
        throw new Problem(
          'conflict',
          'Publication may have started. Let the worker reconcile the pull request.',
        );
      prepare(this.db, 'UPDATE jobs SET cancelRequested=1 WHERE id=?').run(id);
      return true;
    });
  }
  cancellationRequested(job: Job): boolean {
    return (
      prepare(this.db, 'SELECT cancelRequested FROM jobs WHERE id=? AND attempts=?').get(
        job.id,
        job.attempts,
      )?.cancelRequested === 1
    );
  }
  finishCancellation(job: Job) {
    const finished = { ...job };
    this.storage.tx(() => this.persistCancellation(finished, true));
    Object.assign(job, finished);
  }
  private persistCancellation(job: Job, expectedCancellation = false) {
    const marked = expectedCancellation ? { ...job, cancelRequested: true } : job;
    this.persistLifecycle(
      job,
      new JobAggregate(marked).cancel(Date.now()).toRecord(),
      expectedCancellation,
    );
    prepare(
      this.db,
      `
      UPDATE repository_sync SET phase='scan-failed',reason=?
      WHERE repo=? AND jobId=?
    `,
    ).run(job.reason, job.repo, job.id);
  }
  publishPreview(id: string) {
    return this.storage.tx(() => {
      const job = this.records.get(id);
      const repository = new CoverageRepository(job && this.repositories.repository(job.repo));
      if (!repository.isPublishablePreview(job)) return false;
      repository.assertPreviewBase(
        job,
        this.preview.snapshots.latestScan(job.repo),
        this.preview.sync.readSync(job.repo),
      );
      const [pull] = this.preview.pulls.filePulls(job.repo, job.target);
      const competing = decodeJob(
        prepare(
          this.db,
          `
        SELECT * FROM jobs WHERE repo=? AND target=?
        AND kind IN ('improvement','resolution') AND stage IN (${active}) LIMIT 1
      `,
        ).get(job.repo, job.target),
      );
      repository.assertFileAvailable(pull?.state, competing);
      this.persistLifecycle(job, new JobAggregate(job).approvePreview(Date.now()).toRecord());
      return true;
    });
  }
  private persistLifecycle(
    job: Job,
    next: Job & { available: number },
    expectedCancellation = false,
  ) {
    const result = prepare(
      this.db,
      `
      UPDATE jobs SET stage=?,reason=?,available=?,attempts=?,updatedAt=?,detail=?,cancelRequested=0
      WHERE id=? AND stage=? AND attempts=? AND cancelRequested=?
    `,
    ).run(
      next.stage,
      next.reason,
      next.available,
      next.attempts,
      next.updatedAt,
      next.detail ?? null,
      job.id,
      job.stage,
      job.attempts,
      Number(expectedCancellation),
    );
    if (!result.changes) throw new Error('Job claim lost');
    const { available: _available, ...updated } = next;
    Object.assign(job, updated);
  }
  retry(job: Job, reason: string, retryAt = 0, detail?: string) {
    const next = new JobAggregate(job).retry(reason, Date.now(), retryAt).toRecord();
    this.persistLifecycle(job, { ...next, detail: detail ?? job.detail });
  }
  deferForGitHubLogin(job: Job, reason: string) {
    const deferred = { ...job };
    this.storage.tx(() => {
      this.repositories.setGitHubConnection('sign-in-required');
      this.persistLifecycle(
        deferred,
        new JobAggregate(job).deferForSignIn(reason, Date.now()).toRecord(),
      );
    });
    Object.assign(job, deferred);
  }
  recoverAfterInterruption(job: Job) {
    this.storage.tx(() => {
      if (this.cancellationRequested(job)) this.persistCancellation(job, true);
      else
        this.persistLifecycle(
          job,
          new JobAggregate(job).recoverAfterInterruption(Date.now(), true).toRecord(),
        );
    });
  }
  recoverRunningJobs(recoveringStorage: boolean) {
    this.storage.tx(() => {
      const now = Date.now();
      this.db.exec('DELETE FROM active_reconciliation');
      const rows = prepare(this.db, `SELECT * FROM jobs WHERE stage IN (${running})`).all();
      for (const row of rows) {
        const job = decodeJob(row)!;
        if (row.cancelRequested === 1) {
          this.persistCancellation(job, true);
          continue;
        }
        this.persistLifecycle(
          job,
          new JobAggregate(job).recoverAfterInterruption(now, recoveringStorage).toRecord(),
        );
        if (job.kind === 'scan' && job.stage === 'failed') {
          prepare(
            this.db,
            `
              UPDATE repository_sync SET phase='scan-failed',reason=? WHERE repo=? AND jobId=?
            `,
          ).run(job.reason, job.repo, job.id);
        }
      }
    });
  }
}
