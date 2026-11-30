import type { JobRecord } from './job';

export class Problem extends Error {
  constructor(
    readonly code:
      | 'invalid'
      | 'missing'
      | 'conflict'
      | 'execution'
      | 'candidate'
      | 'transient'
      | 'github-auth'
      | 'unavailable',
    message: string,
    readonly retryAt?: number,
    readonly detail?: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}
export const githubSignInRequired = 'Reconnect GitHub from the dashboard to resume.';
export class ImprovementInProgress extends Problem {
  readonly jobId: string;
  constructor(job: JobRecord) {
    super(
      'conflict',
      `${job.kind === 'resolution' ? 'A resolution' : 'An improvement'} is already in progress for ${job.target}.`,
    );
    this.jobId = job.id;
  }
}
