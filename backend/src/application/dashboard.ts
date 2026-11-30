import { Problem } from '../domain/errors';
import { safePath } from '../domain/paths';
import { type JobRecord as Job } from '../domain/job';
import type { ActivityFilter, JobSummary } from '@tscoverage/contract';
export type { JobResult, JobSummary } from '@tscoverage/contract';

export type JobDetails = Job &
  Pick<JobSummary, 'pullState' | 'headSha' | 'baseBranch' | 'verifiedBaseBranch'>;

export const fileSorts = ['coverage-asc', 'coverage-desc', 'path-asc', 'path-desc'] as const;
export type FileSort = (typeof fileSorts)[number];
type FileFilters = { search?: string; sort?: FileSort };
export type FileCursor = FileFilters & {
  scanId: string;
  cutoff: number | null;
  path: string;
  ratio: number;
  unmeasured?: true;
};
export type FilePageRequest = FileFilters & {
  cutoff: number | null | 'target';
  after?: FileCursor;
};
export type ActivityRequest = ActivityFilter & { before?: number };

export function encodeFileCursor(cursor: FileCursor) {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

export function decodeFileCursor(
  encoded: unknown,
  request: FilePageRequest,
): FileCursor | undefined {
  if (encoded === undefined) return;
  if (typeof encoded !== 'string' || !/^[a-zA-Z0-9_-]{1,5000}$/.test(encoded))
    throw new Problem('invalid', 'Invalid file page cursor.');
  try {
    const cursor = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as FileCursor;
    if (
      typeof cursor?.scanId === 'string' &&
      cursor.scanId.length <= 128 &&
      (request.cutoff === 'target'
        ? cursor.cutoff === null || typeof cursor.cutoff === 'number'
        : cursor.cutoff === request.cutoff || (request.cutoff === 100 && cursor.cutoff === null)) &&
      (cursor.unmeasured === undefined || cursor.unmeasured === true) &&
      cursor.search === request.search &&
      cursor.sort === request.sort &&
      Number.isFinite(cursor.ratio) &&
      cursor.ratio >= 0 &&
      cursor.ratio <= 100
    ) {
      safePath(cursor.path);
      return cursor;
    }
  } catch {
    // The cursor is client input. Every malformed variant gets the same validation error.
  }
  throw new Problem('invalid', 'Invalid file page cursor.');
}
