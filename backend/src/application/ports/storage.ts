import type {
  CoverageCounts,
  GitHubConnection,
  ListedRepository,
  SavedRepository,
  SyncRecord,
  TrackedPull,
} from '@tscoverage/contract';
export type { SyncRecord, TrackedPull } from '@tscoverage/contract';
import { Artifact, FileCoverage, ScanBaseline, Snapshot } from '../../domain/coverage';
import { JobRecord as Job } from '../../domain/job';
import { Stage } from '../../domain/job-stages';
import { ActivityRequest, FileCursor, FilePageRequest, JobSummary } from '../dashboard';
import type { RepositoryGuidance } from '../test-guidance';
import { OpenCoveragePull, PublishedPull, PullClosure, PullObservation } from './publication';

export interface JobRequest {
  scanId?: string;
  target?: string;
  url?: string;
  force?: boolean;
  dryRun?: boolean;
}
export interface CoverageReadModel {
  readStatus(
    repo: string,
    threshold: number,
    page: FilePageRequest,
  ): {
    threshold: number;
    scan?: Snapshot;
    filePage: { after?: FileCursor; next?: FileCursor };
    summary: {
      files: number;
      belowTarget: number;
      lines: CoverageCounts;
      branches?: CoverageCounts;
      pending: number;
    } | null;
    pulls: TrackedPull[];
    jobs: JobSummary[];
    sync: SyncRecord | null;
  };
  activity(repo: string, request: ActivityRequest): { entries: JobSummary[]; next: string | null };
}

export interface PullRegistry {
  openPulls(repo: string): OpenCoveragePull[];
  filePulls(repo: string, path?: string): TrackedPull[];
  pullProposal(repo: string, url: string): Job | undefined;
  pullRevision(repo: string): number;
  recordPullInspection(
    repo: string,
    url: string,
    observation: PullObservation,
    revision: number,
    scanJob?: string,
  ): void;
  replaceOpenPulls(repo: string, pulls: OpenCoveragePull[], revision?: number): void;
  saveVerifiedHead(job: Job, sha: string): void;
  finishPublication(job: Job, pull: PublishedPull, revision: number): void;
  finishResolution(job: Job, pull: PublishedPull, revision: number): void;
}

export interface JobQueue {
  requestCancellation(id: string): boolean;
  cancelQueued(id: string): boolean;
  publishPreview(id: string): boolean;
  deferForGitHubLogin(job: Job, reason: string): void;
  isStorageError(error: unknown): boolean;
  enqueue(repo: string, kind: Job['kind'], request?: JobRequest, validateNew?: () => void): Job;
  get(id: string): Job | undefined;
  claim(repo: string): Job | undefined;
  cancellationRequested(job: Job): boolean;
  finishCancellation(job: Job): void;
  update(
    job: Job,
    stage: Stage,
    changes?: {
      artifact?: Artifact;
      reason?: string;
      url?: string;
      retrySync?: boolean;
      detail?: string;
      repairRounds?: number;
    },
  ): void;
  retry(job: Job, reason: string, retryAt?: number, detail?: string): void;
  recoverAfterInterruption(job: Job): void;
}

export interface WorkScheduler {
  nextRepository(
    mode?: SavedRepository['mode'],
    busyRepositories?: readonly string[],
    reconciliation?: { now: number; startedAt: number },
  ): SavedRepository | undefined;
  recoverRunningJobs(recoveringStorage: boolean): void;
}

export interface SnapshotStore {
  latestScan(repo: string): Omit<Snapshot, 'files'> | undefined;
  scanFile(scanId: string, path: string): FileCoverage | undefined;
  scanBaseline(scanId: string): ScanBaseline | undefined;
  finishScan(job: Job, snapshot?: Snapshot, reason?: string): void;
}

export interface GuidanceStore {
  testGuidance(repo: string): (RepositoryGuidance & { sha: string }) | undefined;
  saveTestGuidance(repo: string, sha: string, guidance: RepositoryGuidance): void;
}

export interface SyncState {
  readSync(repo: string): SyncRecord | null;
}

export interface CoverageServiceStore
  extends
    CoverageReadModel,
    Pick<RepositoryCatalog, 'coverageTarget' | 'setCoverageTarget'>,
    SyncState,
    Pick<JobQueue, 'enqueue' | 'get'>,
    Pick<SnapshotStore, 'latestScan' | 'scanFile'>,
    Pick<PullRegistry, 'filePulls' | 'pullProposal'> {}

export type WorkerStore = JobQueue & PullRegistry & SnapshotStore & GuidanceStore;

export interface Store extends WorkerStore, CoverageReadModel, SyncState {}

export type PullSynchronizationStore = Pick<
  PullRegistry,
  'pullRevision' | 'openPulls' | 'recordPullInspection' | 'replaceOpenPulls'
> &
  Pick<JobQueue, 'get'>;

export interface SyncStore extends SyncState {
  reserveReconciliation(repo: string): boolean;
  releaseReconciliation(repo: string): void;
  writeSync(repo: string, record: SyncRecord): void;
  nextSyncRepository(
    now: number,
    startedAt: number,
    busyRepositories?: readonly string[],
  ): string | undefined;
  completeReconciliation(repo: string, record: SyncRecord, revision: number): void;
}

export type ReconciliationStore = SyncStore &
  PullSynchronizationStore &
  Pick<JobQueue, 'isStorageError'>;

export interface RepositoryCatalog {
  repositories(defaultThreshold?: number): ListedRepository[];
  repository(id: string): SavedRepository | undefined;
  register(repository: SavedRepository, firstScan?: boolean): SavedRepository;
  seedRepository(repository: SavedRepository): void;
  removeRepository(id: string): boolean;
  cleanRemovedRepository(): boolean;
  githubConnection(): GitHubConnection | null;
  setGitHubConnection(state: GitHubConnection): void;
  coverageTarget(repo: string): number | undefined;
  setCoverageTarget(repo: string, threshold: number): void;
}

export type PullClosureRecord = Omit<PullClosure, 'number'> & { url: string };

export interface WebhookInbox {
  requestBranchCheck(repo: string, delivery: string): boolean;
  invalidatePullRevision(repo: string, delivery: string, url: string, sourceJob?: string): boolean;
  receivePullClosure(closure: PullClosureRecord): string | undefined;
}

export type RepositoryStore = CoverageServiceStore &
  RepositoryCatalog &
  WebhookInbox &
  Pick<JobQueue, 'requestCancellation' | 'publishPreview'>;
