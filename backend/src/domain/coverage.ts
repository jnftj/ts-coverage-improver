import type { CoverageCounts as CountsRecord, CoverageExclusion } from '@tscoverage/contract';
import { Problem } from './errors';

export class CoverageCounts {
  constructor(
    readonly covered: number,
    readonly total: number,
  ) {
    if (
      !Number.isSafeInteger(covered) ||
      !Number.isSafeInteger(total) ||
      covered < 0 ||
      covered > total
    )
      throw new Problem('invalid', 'Invalid covered and total counts');
  }

  static from(counts: CountsRecord) {
    return new CoverageCounts(counts.covered, counts.total);
  }

  ratio() {
    return this.total === 0 ? null : this.covered / this.total;
  }

  meets(target: number) {
    if (!isCoverageTarget(target))
      throw new Problem('invalid', 'Enter a whole-number coverage target from 1% to 100%.');
    return this.total > 0 && BigInt(this.covered) * 100n >= BigInt(target) * BigInt(this.total);
  }

  gainOver(previous: CoverageCounts) {
    return this.total === previous.total ? this.covered - previous.covered : null;
  }

  toRecord(): CountsRecord {
    return { covered: this.covered, total: this.total };
  }
}

export function coverageCounts(covered: number, total: number): CountsRecord {
  return new CoverageCounts(covered, total).toRecord();
}
export type CoverageBudget = 'met' | 'unmet';
export interface FileCoverage {
  excludedBy?: CoverageExclusion;
  path: string;
  lines: CountsRecord | null;
  branches?: CountsRecord;
  uncovered: number[];
}
export interface ScanBaseline {
  runnerKey: string;
  passed: string[];
  coverageBudget?: CoverageBudget;
}

export interface Snapshot {
  id: string;
  repo: string;
  sha: string;
  branch: string;
  files: FileCoverage[];
  measuredAt: string;
  baseline?: ScanBaseline;
  hasBranchCoverage?: true;
}
export interface Artifact {
  resolution?: { headSha: string; originalPath: string };
  coverageBudget?: { before?: CoverageBudget; after?: CoverageBudget };
  path: string;
  content: string;
  before: FileCoverage;
  after: FileCoverage;
  sha: string;
  branch: string;
  threshold: number;
}

export function isCoverageTarget(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100;
}
export function eligible(file: FileCoverage, threshold: number) {
  return (
    !file.excludedBy &&
    !!file.lines &&
    file.lines.total > 0 &&
    !CoverageCounts.from(file.lines).meets(threshold)
  );
}
export function verifyGain(
  before: FileCoverage,
  after: FileCoverage | undefined,
  executed: boolean,
) {
  if (!executed) throw new Problem('candidate', 'The new test did not execute a passing assertion');
  if (
    before.excludedBy ||
    after?.excludedBy ||
    !before.lines ||
    !after?.lines ||
    before.path !== after.path ||
    before.lines.total !== after.lines.total
  )
    throw new Problem(
      'candidate',
      'Target coverage could not be compared on the same executable lines',
    );
  if (CoverageCounts.from(after.lines).gainOver(CoverageCounts.from(before.lines))! <= 0)
    throw new Problem('candidate', 'The suite passed but the target gained no covered lines');
}
