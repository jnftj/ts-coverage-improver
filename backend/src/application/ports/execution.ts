import { CoverageBudget, FileCoverage } from '../../domain/coverage';
import type { GuidanceDocument } from '../test-guidance';
import { Tree } from './source';

export interface Measurement {
  coverageBudget?: CoverageBudget;
  hasBranchCoverage?: true;
  files: FileCoverage[];
  passed: string[];
  testDestination?: string | null;
}
export interface TestPlacement {
  target: string;
  suffix: string;
}
export interface Runner {
  readonly baselineKey: string | undefined;
  measure(
    tree: Tree,
    placement?: TestPlacement,
    signal?: AbortSignal,
    candidate?: { destination: string },
  ): Promise<Measurement>;
  discoverDestination(
    tree: Tree,
    placement: TestPlacement,
    signal?: AbortSignal,
  ): Promise<string | null | undefined>;
}
// Worker adapters without placement discovery take the full-measurement path.
export type RunnerAdapter = Pick<Runner, 'measure'> & Partial<Runner>;
export interface Generator {
  generate(
    input: {
      path: string;
      destination: string;
      source: string;
      examples: string;
      guidance?: GuidanceDocument[];
      uncovered: number[];
      previousTest?: string;
      verificationError?: string;
      dependencies?: { path: string; source: string }[];
      shortenedSource?: true;
    },
    signal?: AbortSignal,
  ): Promise<string>;
}
