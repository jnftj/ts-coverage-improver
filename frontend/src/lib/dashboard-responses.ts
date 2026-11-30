import type {
  ActivityPage,
  CoverageCounts,
  DashboardStatus,
  GitHubConnection,
  GitHubSignInState,
  ListedRepository,
  VerifiedTestPreview,
} from '@tscoverage/contract';
import { isRecord } from './api';

function isCounts(value: unknown): value is CoverageCounts {
  return isRecord(value) && typeof value.covered === 'number' && typeof value.total === 'number';
}

function isFile(value: unknown) {
  return (
    isRecord(value) &&
    typeof value.path === 'string' &&
    (value.lines == null || isCounts(value.lines)) &&
    (value.branches == null || isCounts(value.branches))
  );
}

function isJob(value: unknown) {
  return isRecord(value) && typeof value.id === 'string' && typeof value.stage === 'string';
}

function isCursor(value: unknown) {
  return value == null || typeof value === 'string';
}

export function isCoverageStatus(value: unknown): value is DashboardStatus {
  return (
    isRecord(value) &&
    typeof value.repository === 'string' &&
    Array.isArray(value.jobs) &&
    value.jobs.every(isJob) &&
    isRecord(value.filePage) &&
    isCursor(value.filePage.after) &&
    isCursor(value.filePage.next) &&
    (value.scan == null ||
      (isRecord(value.scan) &&
        typeof value.scan.id === 'string' &&
        typeof value.scan.sha === 'string' &&
        typeof value.scan.branch === 'string' &&
        Array.isArray(value.scan.files) &&
        value.scan.files.every(isFile))) &&
    isCoverageTarget(value)
  );
}

export function isActivityPage(value: unknown): value is ActivityPage {
  return (
    isRecord(value) &&
    Array.isArray(value.entries) &&
    value.entries.every(isJob) &&
    isCursor(value.next)
  );
}

export function isSavedRepository(value: unknown): value is { id: string } {
  return isRecord(value) && typeof value.id === 'string';
}

export function isRepositoryList(value: unknown): value is ListedRepository[] {
  return Array.isArray(value) && value.every(isSavedRepository);
}

export function isCoverageTarget(value: unknown): value is { threshold: number } {
  return (
    isRecord(value) &&
    Number.isInteger(value.threshold) &&
    Number(value.threshold) >= 0 &&
    Number(value.threshold) <= 100
  );
}

export function isConnection(value: unknown): value is { state?: GitHubConnection | null } {
  return (
    isRecord(value) &&
    (value.state == null ||
      value.state === 'checking' ||
      value.state === 'connected' ||
      value.state === 'sign-in-required')
  );
}

export function isSignIn(value: unknown): value is GitHubSignInState {
  if (!isRecord(value)) return false;
  switch (value.state) {
    case 'ready':
      return typeof value.code === 'string';
    case 'failed':
      return typeof value.message === 'string';
    case 'idle':
    case 'starting':
    case 'complete':
      return true;
    default:
      return false;
  }
}

export function isJobOutput(value: unknown): value is { detail?: string } {
  return isRecord(value) && (value.detail === undefined || typeof value.detail === 'string');
}

function isPreviewCoverage(value: unknown) {
  return (
    isRecord(value) &&
    (value.lines === null || isCounts(value.lines)) &&
    (value.branches === undefined || isCounts(value.branches))
  );
}

export function isPreview(
  value: unknown,
): value is Pick<VerifiedTestPreview, 'path' | 'content' | 'before' | 'after'> {
  return (
    isRecord(value) &&
    typeof value.path === 'string' &&
    typeof value.content === 'string' &&
    isPreviewCoverage(value.before) &&
    isPreviewCoverage(value.after)
  );
}
