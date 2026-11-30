import type { Stage } from './job-stages';

export interface CoverageCounts {
  readonly covered: number;
  readonly total: number;
}

export type CoverageExclusion = 'Jest coverage rules' | 'istanbul ignore file';
export type RepositoryMode = 'github' | 'fixture';
export type PullState = 'open' | 'merging' | 'merged' | 'closed';

export interface PullRevision {
  headSha: string | null;
  baseBranch: string | null;
}

export interface TrackedPull extends PullRevision {
  jobId?: string;
  target: string;
  url: string;
  state: PullState;
  hasPreviousPull?: true;
  before: CoverageCounts | null;
  after: CoverageCounts | null;
  baseSha: string | null;
  verifiedHeadSha: string | null;
  verifiedBaseBranch: string | null;
}

export interface JobResult {
  path: string;
  sha: string;
  before: CoverageCounts | null;
  after: CoverageCounts | null;
  beforeBranches?: CoverageCounts;
  afterBranches?: CoverageCounts;
  threshold: number;
}

export interface PreviewFileCoverage {
  path: string;
  lines: CoverageCounts | null;
  branches?: CoverageCounts;
  uncovered: number[];
  excludedBy?: CoverageExclusion;
}

export interface VerifiedTestPreview {
  path: string;
  content: string;
  before: PreviewFileCoverage;
  after: PreviewFileCoverage;
  sha: string;
  branch: string;
  threshold: number;
  coverageBudget?: { before?: 'met' | 'unmet'; after?: 'met' | 'unmet' };
  resolution?: { headSha: string; originalPath: string };
}

export interface JobSummary {
  id: string;
  repo: string;
  kind: 'scan' | 'improvement' | 'resolution';
  stage: Stage;
  scanId: string | null;
  target: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  attempts: number;
  reason: string | null;
  url: string | null;
  result: JobResult | null;
  pullState?: PullState;
  verifiedBaseBranch?: string | null;
  baseBranch?: string | null;
  verifiedHeadSha?: string | null;
  headSha?: string | null;
  repairRounds?: number;
  force?: boolean;
  hasDetail?: boolean;
  dryRun?: boolean;
  cancelRequested?: boolean;
  scanUnchanged?: true;
  queuePosition?: number;
}

export interface SyncRecord {
  phase: 'checking' | 'current' | 'pending' | 'retrying' | 'scan-failed';
  checkedAt: string | null;
  nextCheckAt: string | null;
  reason: string | null;
  headSha: string | null;
  headBranch: string | null;
  jobId: string | null;
  failures: number;
}

export interface CoverageFile {
  path: string;
  lines: CoverageCounts | null;
  branches?: CoverageCounts;
  excludedBy?: CoverageExclusion;
  pull: TrackedPull | null;
  openPullUrl: string | null;
  eligible: boolean;
}

export interface DashboardStatus {
  repository: string;
  mode: RepositoryMode;
  threshold: number;
  sync: SyncRecord | null;
  syncSettings?: { webhooksConfigured: boolean; checkIntervalSeconds: number };
  scan?: {
    id: string;
    repo: string;
    sha: string;
    branch: string;
    measuredAt: string;
    hasBranchCoverage?: true;
    files: CoverageFile[];
  };
  jobs: JobSummary[];
  summary: {
    files: number;
    belowTarget: number;
    lines: CoverageCounts;
    branches?: CoverageCounts;
    pending: number;
  } | null;
  filePage: { after: string | null; next: string | null };
}

export interface ActivityFilter {
  scope: 'jobs' | 'prs';
  file?: string;
}

export interface ActivityPage {
  entries: JobSummary[];
  next: string | null;
}

export interface SavedRepository {
  id: string;
  mode: RepositoryMode;
}

export interface ListedRepository extends SavedRepository {
  initialScanStage: Stage | null;
  initialScanReason?: string | null;
  sync: SyncRecord | null;
  snapshot: {
    files: number;
    covered: number;
    total: number;
    belowTarget: number;
    branches?: CoverageCounts;
  } | null;
}

export type GitHubConnection = 'checking' | 'connected' | 'sign-in-required';

export type GitHubSignInState =
  | { state: 'idle' | 'starting' | 'complete' }
  | { state: 'ready'; code: string }
  | { state: 'failed'; message: string };
