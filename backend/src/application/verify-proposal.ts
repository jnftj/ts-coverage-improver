import { posix } from 'node:path';
import { Problem } from '../domain/errors';
import { verifyGain, type FileCoverage } from '../domain/coverage';
import { type JobRecord as Job } from '../domain/job';
import type { Generator, Measurement, Runner, Tree } from './ports';
import { selectTestGuidance, type RepositoryGuidance } from './test-guidance';
import { generatedTest, generationContext, type CandidateInspector } from './generation-context';
import { runnerDiagnostic, truncateUtf8 } from './text';
import type { JobProgress } from './job-progress';

export interface VerificationOptions {
  repairRounds?: number;
  candidateInspector?: CandidateInspector;
}

interface ProposalRequest {
  tree: Tree;
  baseline: Measurement;
  before: FileCoverage;
  destination: string;
  signal: AbortSignal;
}

interface GenerationRequest extends ProposalRequest {
  job: Job;
  guidance: RepositoryGuidance;
  previousTest?: string;
}

export class VerifyProposal {
  constructor(
    private readonly progress: JobProgress,
    private readonly runner: Runner,
    private readonly generator: Generator,
    private readonly options: VerificationOptions,
  ) {}

  private async generate(
    { tree, baseline, before, destination, guidance, signal }: GenerationRequest,
    previousTest?: string,
    verificationError?: string,
  ) {
    const path = before.path;
    const examples = [...new Set(baseline.passed)]
      .filter(
        (p) =>
          tree.has(p) &&
          /\.[cm]?[jt]sx?$/.test(p) &&
          (/\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || /(^|\/)(__tests__|tests?)\//.test(p)),
      )
      .sort(
        (a, b) =>
          Number(posix.dirname(b) === posix.dirname(destination)) -
            Number(posix.dirname(a) === posix.dirname(destination)) || a.localeCompare(b),
      )
      .slice(0, 2)
      .map((p) => p + '\n' + tree.get(p)!.toString().slice(0, 5000))
      .join('\n');
    const conventions = selectTestGuidance(guidance, path, destination);
    return this.generator.generate(
      {
        path,
        destination,
        examples,
        ...(conventions.length ? { guidance: conventions } : {}),
        ...generationContext(
          tree,
          path,
          before.uncovered,
          this.options.candidateInspector?.imports,
        ),
        ...(previousTest === undefined ? {} : { previousTest: truncateUtf8(previousTest, 16_000) }),
        ...(verificationError === undefined
          ? {}
          : { verificationError: runnerDiagnostic(verificationError, 8192) }),
      },
      signal,
    );
  }

  async generateAndVerify(request: GenerationRequest) {
    const { job, previousTest, signal } = request;
    let candidate = previousTest;
    let feedback: string | undefined;
    const maximum = this.options.repairRounds ?? 2;
    let rounds = job.repairRounds ?? 0;
    while (true) {
      signal.throwIfAborted();
      candidate = await this.generate(request, candidate, feedback);
      signal.throwIfAborted();
      this.progress.update(job, 'verifying');
      try {
        candidate = generatedTest(candidate);
        return await this.verify(request, candidate);
      } catch (error) {
        if (!(error instanceof Problem) || error.code !== 'candidate' || rounds >= maximum)
          throw error;
        rounds++;
        feedback = [error.message, error.detail].filter(Boolean).join('\n');
        this.progress.update(job, 'generating', { repairRounds: rounds });
      }
    }
  }
  async verify({ tree, baseline, before, destination, signal }: ProposalRequest, content: string) {
    const inspector = this.options.candidateInspector;
    inspector?.inspect(content, before.path, destination);
    const added = Buffer.from(content);
    const candidate: Tree = {
      get: (path) => (path === destination ? added : tree.get(path)),
      has: (path) => path === destination || tree.has(path),
      executable: (path) => path !== destination && !!tree.executable?.(path),
      *keys() {
        yield* tree.keys();
        yield destination;
      },
      *[Symbol.iterator]() {
        yield* tree;
        yield [destination, added];
      },
    };
    const verified = await this.runner.measure(candidate, undefined, signal, { destination });
    signal.throwIfAborted();
    const after = verified.files.find((f) => f.path === before.path);
    verifyGain(before, after, verified.passed.includes(destination));
    inspector?.assertFunctionGain(tree.get(before.path)!.toString(), before, after!);
    return {
      path: destination,
      content,
      before,
      after: after!,
      ...(baseline.coverageBudget || verified.coverageBudget
        ? { coverageBudget: { before: baseline.coverageBudget, after: verified.coverageBudget } }
        : {}),
    };
  }
}
