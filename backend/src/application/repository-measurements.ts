import type { Measurement, Runner, TestPlacement, Tree } from './ports';
import type { JobProgress } from './job-progress';
import { collectTestGuidance } from './test-guidance';

export class RepositoryMeasurements {
  constructor(
    private readonly progress: JobProgress,
    private readonly runner: Runner,
  ) {}

  refreshTestGuidance(tree: Tree, sha: string) {
    const { store, repo } = this.progress.context;
    const cached = store.testGuidance(repo);
    if (cached?.sha === sha) return cached;
    const checked = collectTestGuidance(tree);
    const guidance = cached?.fingerprint === checked.fingerprint ? cached : checked;
    store.saveTestGuidance(repo, sha, guidance);
    return guidance;
  }

  async improvement(
    scanId: string,
    path: string,
    tree: Tree,
    placement: TestPlacement | undefined,
    signal: AbortSignal,
  ): Promise<Measurement> {
    const { store } = this.progress.context;
    const baseline = store.scanBaseline(scanId);
    const file = store.scanFile(scanId, path);
    if (!baseline || !file || baseline.runnerKey !== this.runner.baselineKey)
      return this.runner.measure(tree, placement, signal);
    const testDestination = placement
      ? await this.runner.discoverDestination(tree, placement, signal)
      : undefined;
    if (placement && testDestination === undefined)
      return this.runner.measure(tree, placement, signal);
    return {
      files: [file],
      passed: baseline.passed,
      coverageBudget: baseline.coverageBudget,
      testDestination,
    };
  }
}
