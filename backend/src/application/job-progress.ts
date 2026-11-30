import type { JobRecord as Job } from '../domain/job';
import type { Stage } from '../domain/job-stages';
import type { WorkerStore } from './ports';
import type { OperationalLogger } from './operational-log';

export interface JobContext {
  store: WorkerStore;
  repo: string;
  threshold: number;
}

export class JobProgress {
  constructor(
    readonly context: JobContext,
    private readonly logger?: OperationalLogger,
  ) {}

  log(
    level: 'info' | 'warn' | 'error',
    event: string,
    job: Job,
    error?: unknown,
    retryAt?: number,
  ) {
    this.logger?.log(
      level,
      event,
      {
        jobId: job.id,
        repository: job.repo,
        stage: job.stage,
        kind: job.kind,
        attempt: job.attempts,
        repairRounds: job.repairRounds,
        retryAt,
      },
      error,
    );
  }

  update(job: Job, stage: Stage, changes?: Parameters<WorkerStore['update']>[2]) {
    this.context.store.update(job, stage, changes);
    this.log('info', 'job.stage', job);
  }
}
