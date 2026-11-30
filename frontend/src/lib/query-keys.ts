import type { ActivityFilter } from './coverage';

export type CoverageCutoff = number | 'target';
export type FileSort = 'coverage-asc' | 'coverage-desc' | 'path-asc' | 'path-desc';

const coverage = ['coverage'] as const;
const activity = ['activity'] as const;
const repositories = ['repositories'] as const;
const githubConnection = ['github-connection'] as const;

export const queryKeys = {
  repositories,
  githubConnection,
  githubSignIn: ['github-sign-in'] as const,
  coverage: (repository: string) => [...coverage, repository] as const,
  coveragePage: (
    repository: string,
    cutoff: CoverageCutoff,
    search: string,
    sort: FileSort,
    cursor: string | null,
  ) => [...coverage, repository, cutoff, search, sort, cursor] as const,
  activity: (repository: string) => [...activity, repository] as const,
  activityPage: (repository: string, filter: ActivityFilter, cursor: string | null) =>
    [...activity, repository, filter.scope, filter.file, cursor] as const,
  job: (jobId: string, updatedAt: string | null) => ['job', jobId, updatedAt] as const,
  preview: (jobId: string) => ['preview', jobId] as const,
};

export const liveQueryRoots = [coverage, activity, repositories, githubConnection];
export const queueMutationKey = (repository: string) => ['queue', repository] as const;
