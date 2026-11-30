import { randomUUID } from 'node:crypto';
import type { JobRecord as Job } from '../domain/job';
import type { SourceHost, Runner } from './ports';
import type { JobProgress } from './job-progress';
import type { RepositoryMeasurements } from './repository-measurements';

export class ScanRepository {
  constructor(
    private readonly progress: JobProgress,
    private readonly source: SourceHost,
    private readonly runner: Runner,
    private readonly measurements: RepositoryMeasurements,
  ) {}

  async execute(job: Job, signal: AbortSignal) {
    const { store, repo } = this.progress.context;
    const snapshot = store.latestScan(repo);
    const head = await this.source.head();
    signal.throwIfAborted();
    const sameRevision = snapshot?.sha === head.sha && snapshot.branch === head.branch;
    if (!job.force && sameRevision && snapshot?.hasBranchCoverage) {
      if (store.testGuidance(repo)?.sha !== head.sha) {
        const tree = await this.source.checkout(head.sha);
        try {
          signal.throwIfAborted();
          this.measurements.refreshTestGuidance(tree, head.sha);
        } finally {
          await tree.close?.();
        }
      }
      this.progress.update(job, 'measuring');
      store.finishScan(job);
      return;
    }

    const tree = await this.source.checkout(head.sha);
    try {
      signal.throwIfAborted();
      this.measurements.refreshTestGuidance(tree, head.sha);
      this.progress.update(job, 'measuring');
      const measurement = await this.runner.measure(tree, undefined, signal);
      signal.throwIfAborted();
      if (sameRevision && !measurement.hasBranchCoverage) {
        store.finishScan(
          job,
          undefined,
          'Branch coverage is unavailable. Rebuild the Jest runner and scan again.',
        );
        return;
      }
      store.finishScan(job, {
        repo,
        ...head,
        files: measurement.files,
        hasBranchCoverage: measurement.hasBranchCoverage,
        id: randomUUID(),
        measuredAt: new Date().toISOString(),
        baseline: this.runner.baselineKey
          ? {
              runnerKey: this.runner.baselineKey,
              passed: measurement.passed,
              coverageBudget: measurement.coverageBudget,
            }
          : undefined,
      });
    } finally {
      await tree.close?.();
    }
  }
}
