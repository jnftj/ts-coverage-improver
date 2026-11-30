import type { SQLOutputValue } from 'node:sqlite';
import type { SavedRepository, SyncRecord } from '@tscoverage/contract';
import { jobStages } from '../domain/job-stages';
import { coverageCounts, type Artifact } from '../domain/coverage';
import type { JobRecord as Job } from '../domain/job';
import type { JobDetails } from '../application/dashboard';

export type Row = Record<string, SQLOutputValue>;

export function rowText(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid text in coverage database');
  return value;
}

export function rowNullableText(value: unknown) {
  return value === null ? null : rowText(value);
}

export function rowInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value))
    throw new Error('Invalid integer in coverage database');
  return value;
}

export function rowChoice<T extends string>(value: unknown, choices: readonly T[]): T {
  const choice = choices.find((entry) => entry === value);
  if (choice === undefined) throw new Error('Invalid state in coverage database');
  return choice;
}

export function rowObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function rowJson(text: unknown): unknown {
  return JSON.parse(rowText(text));
}

export const pullState = (value: unknown) =>
  rowChoice(value, ['open', 'merging', 'merged', 'closed']);
export function decodeRepository(row?: Row): SavedRepository | undefined {
  return row && { id: rowText(row.id), mode: rowChoice(row.mode, ['github', 'fixture']) };
}

function decodeArtifact(value: unknown): Artifact | null {
  if (value === null) return null;
  const artifact = rowJson(value);
  if (!rowObject(artifact) || !rowObject(artifact.before) || !rowObject(artifact.after))
    throw new Error('Invalid artifact in coverage database');
  // The oldest published rows held only a coverage summary. SQL still projects that
  // evidence into history, but those rows cannot serve as a publishable checkpoint.
  if (artifact.path === undefined && artifact.content === undefined) return null;
  const file = (value: Record<string, unknown>) => {
    const counts = (counts: unknown) =>
      rowObject(counts)
        ? coverageCounts(rowInteger(counts.covered), rowInteger(counts.total))
        : null;
    const branches = counts(value.branches);
    if (!Array.isArray(value.uncovered))
      throw new Error('Invalid coverage lines in coverage database');
    return {
      path: rowText(value.path),
      lines: counts(value.lines),
      uncovered: value.uncovered.map(rowInteger),
      ...(branches ? { branches } : {}),
      ...(value.excludedBy === undefined
        ? {}
        : {
            excludedBy: rowChoice(value.excludedBy, [
              'Jest coverage rules',
              'istanbul ignore file',
            ] as const),
          }),
    };
  };
  const budget = artifact.coverageBudget;
  const resolution = artifact.resolution;
  return {
    path: rowText(artifact.path),
    content: rowText(artifact.content),
    before: file(artifact.before),
    after: file(artifact.after),
    sha: rowText(artifact.sha),
    branch: rowText(artifact.branch),
    threshold: rowInteger(artifact.threshold),
    ...(rowObject(budget)
      ? {
          coverageBudget: {
            ...(budget.before === undefined
              ? {}
              : { before: rowChoice(budget.before, ['met', 'unmet'] as const) }),
            ...(budget.after === undefined
              ? {}
              : { after: rowChoice(budget.after, ['met', 'unmet'] as const) }),
          },
        }
      : {}),
    ...(rowObject(resolution)
      ? {
          resolution: {
            headSha: rowText(resolution.headSha),
            originalPath: rowText(resolution.originalPath),
          },
        }
      : {}),
  };
}

export function decodeJob(row?: Row): Job | undefined {
  if (!row) return;
  return {
    id: rowText(row.id),
    repo: rowText(row.repo),
    kind: rowChoice(row.kind, ['scan', 'improvement', 'resolution']),
    stage: rowChoice(row.stage, jobStages),
    scanId: rowNullableText(row.scanId),
    target: rowNullableText(row.target),
    createdAt: rowText(row.createdAt),
    updatedAt: rowText(row.updatedAt),
    attempts: rowInteger(row.attempts),
    reason: rowNullableText(row.reason),
    url: rowNullableText(row.url),
    artifact: decodeArtifact(row.artifact),
    ...(row.verifiedHeadSha === undefined
      ? {}
      : { verifiedHeadSha: rowNullableText(row.verifiedHeadSha) }),
    ...(row.force === 1 ? { force: true } : {}),
    ...(row.dryRun === 1 ? { dryRun: true } : {}),
    ...(row.cancelRequested === 1 ? { cancelRequested: true } : {}),
    ...(row.detail ? { detail: rowText(row.detail) } : {}),
    ...(row.repairRounds ? { repairRounds: rowInteger(row.repairRounds) } : {}),
  };
}

export function decodeJobDetails(row?: Row): JobDetails | undefined {
  const job = decodeJob(row);
  if (!job || !row) return;
  return {
    ...job,
    ...(row.pullState ? { pullState: pullState(row.pullState) } : {}),
    headSha: rowNullableText(row.headSha),
    baseBranch: rowNullableText(row.baseBranch),
    verifiedBaseBranch: rowNullableText(row.verifiedBaseBranch),
  };
}
export const syncColumns = 'phase,checkedAt,nextCheckAt,reason,headSha,headBranch,jobId,failures';
export function decodeSync(row?: Row): SyncRecord | null {
  if (!row?.phase) return null;
  return {
    phase: rowChoice(row.phase, ['checking', 'current', 'pending', 'retrying', 'scan-failed']),
    checkedAt: rowNullableText(row.checkedAt),
    nextCheckAt: rowNullableText(row.nextCheckAt),
    reason: rowNullableText(row.reason),
    headSha: rowNullableText(row.headSha),
    headBranch: rowNullableText(row.headBranch),
    jobId: rowNullableText(row.jobId),
    failures: rowInteger(row.failures),
  };
}

export function decodeCounts(value: unknown) {
  if (value === null || value === undefined) return null;
  if (!rowObject(value)) throw new Error('Invalid coverage counts in database');
  return coverageCounts(rowInteger(value.covered), rowInteger(value.total));
}
