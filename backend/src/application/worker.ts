import { Problem } from '../domain/errors';
import { maxJobAttempts, type JobRecord as Job } from '../domain/job';
import { isActiveStage } from '../domain/job-stages';
import type {
  Generator,
  PublicationAdapter,
  ResolutionPublisher,
  Runner,
  RunnerAdapter,
  SourceHost,
} from './ports';
import { diagnostic, runnerDiagnostic } from './text';
import type { OperationalLogger } from './operational-log';
import { JobProgress, type JobContext } from './job-progress';
import { RepositoryMeasurements } from './repository-measurements';
import { ScanRepository } from './scan-repository';
import { ImproveFile } from './improve-file';
import { ResolvePull } from './resolve-pull';
import { VerifyProposal, type VerificationOptions } from './verify-proposal';
import { PublishProposal } from './publish-proposal';
import { pullSynchronizer } from './synchronize-pulls';

export interface WorkerOptions extends VerificationOptions {
  logger?: OperationalLogger;
}

class JobCancelled extends Error {}

function measurementRunner(adapter: RunnerAdapter): Runner {
  return {
    baselineKey: adapter.baselineKey,
    measure: (...args) => adapter.measure(...args),
    discoverDestination: adapter.discoverDestination?.bind(adapter) ?? (async () => undefined),
  };
}

function resolutionPublisher(adapter: PublicationAdapter): ResolutionPublisher {
  return {
    resolutionSource:
      adapter.resolutionSource?.bind(adapter) ??
      (async () => {
        throw new Problem(
          'conflict',
          'The open pull request and its saved test could not be confirmed.',
        );
      }),
    publishResolution:
      adapter.publishResolution?.bind(adapter) ??
      (async () => {
        throw new Problem('execution', 'Pull request resolution is unavailable.');
      }),
  };
}

export class Worker {
  private readonly progress: JobProgress;
  private readonly publication: PublishProposal;
  private readonly scan: ScanRepository;
  private readonly improve: ImproveFile;
  private readonly resolve: ResolvePull;

  constructor(
    private readonly context: JobContext,
    private readonly source: SourceHost,
    runnerAdapter: RunnerAdapter,
    generator: Generator,
    publisher: PublicationAdapter,
    options: WorkerOptions = {},
  ) {
    const progress = (this.progress = new JobProgress(context, options.logger));
    const runner = measurementRunner(runnerAdapter);
    const resolution = resolutionPublisher(publisher);
    const publication = (this.publication = new PublishProposal(
      progress,
      {
        publish: (...args) => publisher.publish(...args),
        publishResolution: resolution.publishResolution,
      },
      pullSynchronizer(publisher),
    ));
    const measurements = new RepositoryMeasurements(progress, runner);
    const verification = new VerifyProposal(progress, runner, generator, options);
    this.scan = new ScanRepository(progress, source, runner, measurements);
    this.improve = new ImproveFile(progress, source, measurements, verification, publication);
    this.resolve = new ResolvePull(progress, source, resolution, measurements, {
      verification,
      publication,
    });
  }

  async tick(stopping?: AbortSignal) {
    if (stopping?.aborted) return false;
    const { store, repo } = this.context;
    const job = store.claim(repo);
    if (!job) return false;
    this.progress.log('info', 'job.claimed', job);
    const cancellation = new AbortController();
    const signal = stopping
      ? AbortSignal.any([cancellation.signal, stopping])
      : cancellation.signal;
    const check = () => {
      if (job.artifact || signal.aborted || job.stage === 'publishing') return;
      try {
        if (store.cancellationRequested(job)) cancellation.abort(new JobCancelled('Job cancelled'));
      } catch (error) {
        cancellation.abort(error);
      }
    };
    const watch = setInterval(check, 300).unref();
    try {
      check();
      signal.throwIfAborted();
      await this.execute(job, signal);
    } catch (error) {
      if (cancellation.signal.aborted) error = cancellation.signal.reason;
      if (store.isStorageError(error)) throw error;
      if (error instanceof JobCancelled || (!job.artifact && store.cancellationRequested(job))) {
        store.finishCancellation(job);
      } else if (stopping?.aborted && isActiveStage(job.stage)) {
        store.recoverAfterInterruption(job);
      } else {
        if (!(error instanceof Problem))
          this.progress.log('error', 'job.unexpected_failure', job, error);
        this.recordFailure(job, error);
      }
    } finally {
      clearInterval(watch);
    }
    this.progress.log('info', 'job.settled', job);
    return true;
  }

  private async execute(job: Job, signal: AbortSignal) {
    if (job.artifact) {
      if (job.dryRun && !job.verifiedHeadSha) {
        const head = await this.source.head({ requirePush: true });
        if (head.sha !== job.artifact.sha || head.branch !== job.artifact.branch)
          throw new Problem(
            'conflict',
            'The default branch changed after verification. Preview a new test.',
          );
      }
      signal.throwIfAborted();
      await this.publication.publish(job, job.artifact);
      return;
    }
    if (job.kind === 'resolution') return this.resolve.execute(job, signal);
    if (await this.publication.checkOpenPull(job)) return;
    signal.throwIfAborted();
    if (job.kind === 'scan') await this.scan.execute(job, signal);
    else await this.improve.execute(job, signal);
  }

  private recordFailure(job: Job, error: unknown) {
    const { store } = this.context;
    try {
      if (error instanceof Problem && error.code === 'github-auth') {
        store.deferForGitHubLogin(job, error.message);
      } else {
        const detail = error instanceof Problem ? error.message : 'Worker operation failed';
        const context =
          job.stage === 'measuring'
            ? 'Baseline measurement failed. '
            : job.stage === 'verifying'
              ? 'Candidate verification failed. '
              : '';
        const reason = diagnostic(context + detail, 1024);
        const output =
          error instanceof Problem && error.detail
            ? runnerDiagnostic(error.detail, 8192)
            : undefined;
        const transient = error instanceof Problem && error.code === 'transient';
        if (transient && job.attempts < maxJobAttempts) {
          store.retry(job, reason, error.retryAt, output);
          this.progress.log('warn', 'job.retry_scheduled', job, undefined, error.retryAt);
        } else {
          this.progress.update(job, 'failed', {
            reason,
            detail: output,
            retrySync: transient,
          });
        }
      }
    } catch (failure) {
      this.progress.log('error', 'job.failure_checkpoint_failed', job, failure);
      // Restarting releases the lock and lets startup recover any surviving claim.
      throw failure;
    }
    if (error instanceof Problem && error.code === 'github-auth') throw error;
  }
}
