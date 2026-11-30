import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { prepare } from './sqlite-statements';
import { sqliteCode } from './sqlite-errors';
import type {
  PullClosureRecord,
  ReconciliationStore,
  RepositoryStore,
  Store,
  WorkScheduler,
} from '../application/ports';
import { JobRecords } from './sqlite-job-records';
import { PullRecords } from './sqlite-pull-records';
import { RepositoryRecords } from './sqlite-repository-records';
import { SyncRecords } from './sqlite-sync-records';
import { SqliteConnection } from './sqlite-connection';
import { active } from './sqlite-queries';
import { SqliteRepositories } from './sqlite-repositories';
import { SqliteJobQueue } from './sqlite-jobs';
import { SqlitePulls } from './sqlite-pulls';
import { SnapshotRecords, SqliteSnapshots } from './sqlite-snapshots';
import { SqliteSync } from './sqlite-sync';
import { SqliteCoverageReadModel } from './sqlite-read-model';
import type { StorageLifecycle } from './storage-lifecycle';

export class SqliteStore
  implements Store, RepositoryStore, ReconciliationStore, WorkScheduler, StorageLifecycle
{
  private readonly storage: SqliteConnection;
  private workerLocked = false;

  constructor(
    readonly dir: string,
    expectedIdentity?: string,
    requireExisting = false,
    options: { worker?: boolean } = {},
  ) {
    this.storage = new SqliteConnection(dir, expectedIdentity, requireExisting, options);
    const repositoryRecords = new RepositoryRecords(this.storage);
    const jobRecords = new JobRecords(this.storage);
    const pullRecords = new PullRecords(this.storage);
    const snapshotRecords = new SnapshotRecords(this.storage);
    const syncRecords = new SyncRecords(this.storage);

    const repositories = new SqliteRepositories(
      this.storage,
      repositoryRecords,
      jobRecords,
      syncRecords,
    );
    const jobs = new SqliteJobQueue(this.storage, jobRecords, repositoryRecords, {
      snapshots: snapshotRecords,
      pulls: pullRecords,
      sync: syncRecords,
    });
    const pulls = new SqlitePulls(
      this.storage,
      pullRecords,
      repositoryRecords,
      syncRecords,
      jobRecords,
    );
    const sync = new SqliteSync(this.storage, syncRecords, pullRecords, jobRecords);
    const snapshots = new SqliteSnapshots(this.storage, snapshotRecords, jobRecords, syncRecords);
    const readModel = new SqliteCoverageReadModel(this.storage, repositories, syncRecords);
    this.pulls = pulls;
    this.recoverRunningJobs = jobs.recoverRunningJobs.bind(jobs);
    this.repositories = repositories.repositories.bind(repositories);
    this.repository = repositoryRecords.repository.bind(repositoryRecords);
    this.register = repositories.register.bind(repositories);
    this.seedRepository = repositories.seedRepository.bind(repositories);
    this.coverageTarget = repositories.coverageTarget.bind(repositories);
    this.setCoverageTarget = repositories.setCoverageTarget.bind(repositories);
    this.githubConnection = repositories.githubConnection.bind(repositories);
    this.setGitHubConnection = repositoryRecords.setGitHubConnection.bind(repositoryRecords);
    this.requestBranchCheck = repositories.requestBranchCheck.bind(repositories);
    this.cleanRemovedRepository = repositories.cleanRemovedRepository.bind(repositories);
    this.nextRepository = jobs.nextRepository.bind(jobs);
    this.enqueue = jobs.enqueue.bind(jobs);
    this.get = jobRecords.get.bind(jobRecords);
    this.claim = jobs.claim.bind(jobs);
    this.cancelQueued = jobs.cancelQueued.bind(jobs);
    this.requestCancellation = jobs.requestCancellation.bind(jobs);
    this.cancellationRequested = jobs.cancellationRequested.bind(jobs);
    this.finishCancellation = jobs.finishCancellation.bind(jobs);
    this.publishPreview = jobs.publishPreview.bind(jobs);
    this.update = jobRecords.update.bind(jobRecords);
    this.retry = jobs.retry.bind(jobs);
    this.deferForGitHubLogin = jobs.deferForGitHubLogin.bind(jobs);
    this.recoverAfterInterruption = jobs.recoverAfterInterruption.bind(jobs);
    this.openPulls = pulls.openPulls.bind(pulls);
    this.filePulls = pullRecords.filePulls.bind(pullRecords);
    this.pullProposal = pulls.pullProposal.bind(pulls);
    this.pullRevision = pullRecords.pullRevision.bind(pullRecords);
    this.recordPullInspection = pulls.recordPullInspection.bind(pulls);
    this.saveVerifiedHead = pulls.saveVerifiedHead.bind(pulls);
    this.finishPublication = pulls.finishPublication.bind(pulls);
    this.finishResolution = pulls.finishResolution.bind(pulls);
    this.replaceOpenPulls = pulls.replaceOpenPulls.bind(pulls);
    this.invalidatePullRevision = pulls.invalidatePullRevision.bind(pulls);
    this.latestScan = snapshotRecords.latestScan.bind(snapshotRecords);
    this.scanBaseline = snapshots.scanBaseline.bind(snapshots);
    this.scanFile = snapshots.scanFile.bind(snapshots);
    this.finishScan = snapshots.finishScan.bind(snapshots);
    this.reserveReconciliation = sync.reserveReconciliation.bind(sync);
    this.releaseReconciliation = sync.releaseReconciliation.bind(sync);
    this.readSync = syncRecords.readSync.bind(syncRecords);
    this.writeSync = syncRecords.writeSync.bind(syncRecords);
    this.nextSyncRepository = sync.nextSyncRepository.bind(sync);
    this.completeReconciliation = sync.completeReconciliation.bind(sync);
    this.testGuidance = readModel.testGuidance.bind(readModel);
    this.saveTestGuidance = readModel.saveTestGuidance.bind(readModel);
    this.readStatus = readModel.readStatus.bind(readModel);
    this.activity = readModel.activity.bind(readModel);
    this.removeRepository = (repo) => {
      const removed = repositories.removeRepository(repo);
      if (removed) readModel.forgetRepository(repo);
      return removed;
    };
  }

  get identity() {
    return this.storage.identity;
  }

  get db(): DatabaseSync {
    return this.storage.db;
  }

  checkIdentity() {
    this.storage.checkIdentity();
  }

  close() {
    this.storage.close();
  }

  isStorageError(error: unknown) {
    return this.storage.isStorageError(error);
  }

  readonly repositories: SqliteRepositories['repositories'];
  readonly repository: RepositoryRecords['repository'];
  readonly register: SqliteRepositories['register'];
  readonly seedRepository: SqliteRepositories['seedRepository'];
  readonly coverageTarget: SqliteRepositories['coverageTarget'];
  readonly setCoverageTarget: SqliteRepositories['setCoverageTarget'];
  readonly githubConnection: SqliteRepositories['githubConnection'];
  readonly setGitHubConnection: RepositoryRecords['setGitHubConnection'];
  readonly requestBranchCheck: SqliteRepositories['requestBranchCheck'];
  readonly removeRepository: SqliteRepositories['removeRepository'];
  readonly cleanRemovedRepository: SqliteRepositories['cleanRemovedRepository'];
  readonly recoverRunningJobs: WorkScheduler['recoverRunningJobs'];
  readonly nextRepository: SqliteJobQueue['nextRepository'];
  readonly enqueue: SqliteJobQueue['enqueue'];
  readonly get: JobRecords['get'];
  readonly claim: SqliteJobQueue['claim'];
  readonly cancelQueued: SqliteJobQueue['cancelQueued'];
  readonly requestCancellation: SqliteJobQueue['requestCancellation'];
  readonly cancellationRequested: SqliteJobQueue['cancellationRequested'];
  readonly finishCancellation: SqliteJobQueue['finishCancellation'];
  readonly publishPreview: SqliteJobQueue['publishPreview'];
  readonly update: JobRecords['update'];
  readonly retry: SqliteJobQueue['retry'];
  readonly deferForGitHubLogin: SqliteJobQueue['deferForGitHubLogin'];
  readonly recoverAfterInterruption: SqliteJobQueue['recoverAfterInterruption'];
  readonly openPulls: SqlitePulls['openPulls'];
  readonly filePulls: PullRecords['filePulls'];
  readonly pullProposal: SqlitePulls['pullProposal'];
  readonly pullRevision: PullRecords['pullRevision'];
  readonly recordPullInspection: SqlitePulls['recordPullInspection'];
  readonly saveVerifiedHead: SqlitePulls['saveVerifiedHead'];
  readonly finishPublication: SqlitePulls['finishPublication'];
  readonly finishResolution: SqlitePulls['finishResolution'];
  readonly replaceOpenPulls: SqlitePulls['replaceOpenPulls'];
  readonly invalidatePullRevision: SqlitePulls['invalidatePullRevision'];
  private readonly pulls: SqlitePulls;
  receivePullClosure(
    ...args:
      | [PullClosureRecord]
      | [
          repository: string,
          delivery: string,
          url: string,
          mergedIntoDefault: boolean,
          sourceJob?: string,
          headSha?: string | null,
          baseBranch?: string | null,
        ]
  ) {
    if (args.length === 1) return this.pulls.receivePullClosure(args[0]);
    const [repository, delivery, url, mergedIntoDefault, sourceJob, headSha, baseBranch] = args;
    return this.pulls.receivePullClosure({
      repository,
      delivery,
      url,
      mergedIntoDefault,
      sourceJob,
      headSha,
      baseBranch,
    });
  }
  readonly latestScan: SnapshotRecords['latestScan'];
  readonly scanBaseline: SqliteSnapshots['scanBaseline'];
  readonly scanFile: SqliteSnapshots['scanFile'];
  readonly finishScan: SqliteSnapshots['finishScan'];
  readonly reserveReconciliation: SqliteSync['reserveReconciliation'];
  readonly releaseReconciliation: SqliteSync['releaseReconciliation'];
  readonly readSync: SyncRecords['readSync'];
  readonly writeSync: SyncRecords['writeSync'];
  readonly nextSyncRepository: SqliteSync['nextSyncRepository'];
  readonly completeReconciliation: SqliteSync['completeReconciliation'];
  readonly testGuidance: SqliteCoverageReadModel['testGuidance'];
  readonly saveTestGuidance: SqliteCoverageReadModel['saveTestGuidance'];
  readonly readStatus: SqliteCoverageReadModel['readStatus'];
  readonly activity: SqliteCoverageReadModel['activity'];
  maintainStorage(now = Date.now()) {
    if (!this.workerLocked) throw new Error('Storage maintenance requires the worker lock');
    this.storage.tx(() => {
      // Retain scan headers for historical job references and activity. Heavy file rows
      // are needed only for recent snapshots or a job or PR that can still use them.
      const expiredScans = `
        WITH ranked AS (
          SELECT id,ROW_NUMBER() OVER (PARTITION BY repo ORDER BY rowid DESC) AS position FROM scans
        ), expired AS (
          SELECT id FROM ranked s WHERE position>10
            AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.scanId=s.id AND j.stage IN (${active}))
            AND NOT EXISTS (
              SELECT 1 FROM jobs j JOIN coverage_pulls p ON p.repo=j.repo AND p.jobId=j.id
              WHERE j.scanId=s.id AND p.state IN ('open','merging')
            )
        )
        SELECT id FROM expired`;
      prepare(this.db, `DELETE FROM files WHERE scanId IN (${expiredScans})`).run();
      prepare(
        this.db,
        `
        UPDATE scans SET baseline=NULL WHERE baseline IS NOT NULL AND id IN (${expiredScans})
      `,
      ).run();
      // Preserve each repository's rowid high-water mark and therefore its pull revision.
      prepare(
        this.db,
        `
        DELETE FROM webhook_deliveries WHERE receivedAt<?
        AND rowid<(SELECT max(newest.rowid) FROM webhook_deliveries newest
                   WHERE newest.repo=webhook_deliveries.repo)
      `,
      ).run(now - 30 * 24 * 60 * 60 * 1000);
    });
    this.db.exec('PRAGMA incremental_vacuum(256); PRAGMA wal_checkpoint(PASSIVE);');
  }
  lockWorker(recoveringStorage = false) {
    // A separate database lets this process hold an OS-backed lock across slow external calls.
    const lock = new DatabaseSync(join(this.dir, 'worker.lock.sqlite'));
    try {
      lock.exec('BEGIN EXCLUSIVE');
    } catch (error) {
      lock.close();
      if (((sqliteCode(error) ?? 0) & 255) === 5)
        throw new Error('Could not acquire the worker lock', { cause: error });
      throw error;
    }
    try {
      this.recoverRunningJobs(recoveringStorage);
      this.workerLocked = true;
      return () => {
        this.workerLocked = false;
        lock.close();
      };
    } catch (error) {
      lock.close();
      throw error;
    }
  }
}
