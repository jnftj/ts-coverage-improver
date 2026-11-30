import type { PullRevision, PullState } from '@tscoverage/contract';
import { publicationFailure, type JobRecord as Job } from './job';

type RemotePull = PullRevision & { state: Exclude<PullState, 'merging'> };
type TrackedPull = PullRevision & { state: PullState; webhookRevision: number };

export class CoveragePull {
  constructor(private readonly tracked?: TrackedPull) {}

  static observedState(state: RemotePull['state']): PullState {
    return state === 'merged' ? 'merging' : state;
  }

  mayObserve(): boolean {
    return this.tracked?.state !== 'merging' && this.tracked?.state !== 'merged';
  }

  canInvalidate(publishing: boolean) {
    return this.tracked ? this.tracked.state === 'open' : publishing;
  }

  closure(mergedIntoDefault: boolean, published: boolean) {
    const tracked = this.tracked !== undefined || published;
    return {
      refresh: mergedIntoDefault || tracked,
      state:
        tracked && this.mayObserve()
          ? CoveragePull.observedState(mergedIntoDefault ? 'merged' : 'closed')
          : undefined,
    };
  }

  static mayTrackPublishing(job: Job | undefined, repo: string): job is Job & { target: string } {
    return Boolean(
      job?.repo === repo && job.kind === 'improvement' && job.stage === 'publishing' && job.target,
    );
  }

  static missingFromOpenList(
    previous: readonly { url: string }[],
    observed: readonly { url: string }[],
  ) {
    const urls = new Set(observed.map((pull) => pull.url.toLowerCase()));
    return previous.filter((pull) => !urls.has(pull.url.toLowerCase()));
  }

  publication(job: Job, returned: RemotePull, revision: number) {
    const superseded =
      this.tracked && (!this.mayObserve() || this.tracked.webhookRevision > revision);
    const latest = superseded ? this.tracked! : returned;
    return {
      superseded: Boolean(superseded),
      state: CoveragePull.observedState(returned.state),
      reason: publicationFailure(job, returned, latest),
    };
  }

  resolution(job: Job, returned: RemotePull, revision: number) {
    const prior = this.tracked;
    if (returned.state !== 'open' || prior?.state !== 'open')
      return { reason: 'The pull request closed during resolution.' } as const;
    // A synchronize delivery can arrive during our own update. Preserve its invalidation.
    const newer = prior.webhookRevision > revision;
    const reason = publicationFailure(job, returned, newer && prior.headSha ? prior : returned);
    return reason ? { reason } : { revision: newer ? prior : returned };
  }

  static settleMerge(refreshJob: string | null, finishedJob: string, refreshStage?: string) {
    return refreshJob === finishedJob || refreshStage === 'failed' || refreshStage === 'cancelled';
  }
}
