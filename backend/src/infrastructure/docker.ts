import type { WorkerScratchSpace } from './resources';
import { dockerEnvironment } from './docker-environment';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { fetchPackages, npmDependencies } from './packages';
import { runnerConfig } from './config';
import { runnerImageTag } from './runner-image';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { diagnostic, runnerDiagnostic } from '../application/text';
import type { Runner, TestPlacement, Tree } from '../application/ports';
import { safePath } from '../domain/paths';
import { parseMeasurement } from './measurement-report';
import { Problem } from '../domain/errors';
import { operationalLog } from './operational-log';

const exec = promisify(execFile);
type RunnerSettings = ReturnType<typeof runnerConfig>;

export function runnerTimeout(
  settings: RunnerSettings,
  phase: 'discovery' | 'placement' | 'suite',
) {
  // --showConfig always runs. Discovery also lists tests before and after creating placement probes.
  const discoveryCalls = { discovery: 3, placement: 2, suite: 1 }[phase];
  return (
    settings.installTimeoutMs +
    (phase === 'discovery' ? 0 : settings.suiteTimeoutMs) +
    settings.discoveryTimeoutMs * discoveryCalls +
    15_000
  );
}

async function runnerPlatform(image: string, signal?: AbortSignal) {
  try {
    const { stdout } = await exec(
      'docker',
      ['image', 'inspect', image, '--format', '{{.Os}}/{{.Architecture}}'],
      {
        env: dockerEnvironment(),
        timeout: 10000,
        signal,
      },
    );
    const [os, architecture] = stdout.trim().split('/');
    if (os !== 'linux' || !architecture) throw Error();
    const nodeArchitectures: Record<string, string> = {
      amd64: 'x64',
      '386': 'ia32',
      ppc64le: 'ppc64',
    };
    return { os, cpu: nodeArchitectures[architecture] ?? architecture, libc: 'glibc' };
  } catch {
    signal?.throwIfAborted();
    throw new Problem(
      'execution',
      'Docker could not find the Linux runner image. Start Docker and run npm run images:runner',
    );
  }
}

function* encode(tree: Tree) {
  for (const [path, content] of tree) {
    yield JSON.stringify([safePath(path), content.length, !!tree.executable?.(path)]) + '\n';
    if (content.length) yield content;
  }
}
interface RunOptions {
  input: Iterable<string | Buffer>;
  failure: string;
  timeout: number;
  exitReasons: Record<number, string>;
  candidateDestination?: string;
  signal?: AbortSignal;
}

interface ContainerOptions extends RunOptions {
  args: string[];
  settings: RunnerSettings;
  resources?: WorkerScratchSpace;
}

async function container({ args, settings, resources, ...options }: ContainerOptions) {
  const { signal } = options;
  signal?.throwIfAborted();
  const name = resources?.reserveContainer() ?? 'tscoverage-' + randomUUID();
  const env = dockerEnvironment();
  try {
    // Create first so cancellation cannot race against a run request still creating the container.
    await exec(
      'docker',
      [
        'create',
        '--pull=never',
        '--label',
        'tscoverage.run=' + name,
        '--name',
        name,
        '-i',
        '--init',
        '--user',
        '1000:1000',
        '--read-only',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--pids-limit=' + settings.pids,
        '--cpus=' + settings.cpus,
        '--memory=' + settings.memoryMiB + 'm',
        '--memory-swap=' + settings.memoryMiB + 'm',
        '--tmpfs',
        '/tmp:rw,exec,nosuid,size=' + settings.tmpfsMiB + 'm,mode=1777',
        ...args,
      ],
      { env, timeout: 10000, maxBuffer: 64 * 1024 },
    ).catch((error: { stderr?: string }) => {
      throw new Problem(
        'execution',
        'Docker could not create the container. Check the engine and images',
        undefined,
        error.stderr && diagnostic(error.stderr),
      );
    });
    signal?.throwIfAborted();
    return await runContainer(name, options);
  } finally {
    try {
      if (resources) await resources.releaseContainer(name);
      else await exec('docker', ['rm', '-f', name], { env, timeout: 10000 });
    } catch (error) {
      operationalLog.log('warn', 'runner.cleanup_failed', { container: name }, error);
    }
  }
}

const reportLimit = 64 * 1024 * 1024;

function collectOutput(child: ChildProcessWithoutNullStreams, stop: () => void) {
  let stderr = Buffer.alloc(0);
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = Buffer.concat([stderr, chunk.subarray(-8192)]).subarray(-8192);
  });
  const chunks: Buffer[] = [];
  let bytes = 0;
  child.stdout.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > reportLimit) stop();
    else chunks.push(chunk);
  });
  return {
    detail: () => runnerDiagnostic(stderr.toString('utf8')) || undefined,
    report: () => Buffer.concat(chunks).toString(),
    exceeded: () => bytes > reportLimit,
  };
}

function classifyExit(
  code: number | null,
  options: RunOptions,
  output: ReturnType<typeof collectOutput>,
) {
  if (code === 0) return;
  const { candidateDestination, exitReasons, failure } = options;
  if (code === 21 && candidateDestination) {
    const failed = failedSuites(output.report());
    if (failed?.includes(candidateDestination))
      throw new Problem('candidate', 'The generated test failed', undefined, output.detail());
    const existing = failed?.[0];
    if (existing)
      throw new Problem(
        'execution',
        'An existing test failed during verification: ' + existing,
        undefined,
        output.detail(),
      );
  }
  throw new Problem('execution', exitReasons[code ?? -1] ?? failure, undefined, output.detail());
}

async function runContainer(name: string, options: RunOptions) {
  const { input, failure, timeout, signal } = options;
  const child = spawn('docker', ['start', '-ai', name], {
    env: dockerEnvironment(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stop = () => {
    child.kill('SIGKILL');
  };
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeout);
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  const output = collectOutput(child, stop);
  // The runner can exit before it has finished reading the input.
  const sending = pipeline(Readable.from(input), child.stdin).catch((error: unknown) => error);
  try {
    let spawnError: Error | undefined;
    const code = await new Promise<number | null>((resolve) => {
      child.once('error', (error) => {
        spawnError = error;
      });
      child.once('close', resolve);
    });
    const inputError = await sending;
    signal?.throwIfAborted();
    if (spawnError) throw spawnError;
    if (output.exceeded())
      throw new Problem('execution', 'The Jest coverage report exceeded the 64 MiB limit.');
    if (timedOut)
      throw new Problem(
        'execution',
        'The offline runner exceeded its time limit',
        undefined,
        output.detail(),
      );
    classifyExit(code, options, output);
    if (inputError) throw inputError;
    return output.report();
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Problem) throw error;
    throw new Problem('execution', failure, undefined, output.detail());
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
function failedSuites(raw: string): string[] | undefined {
  try {
    const { failed } = JSON.parse(raw);
    if (Array.isArray(failed)) return failed.map((path) => safePath(path));
  } catch {
    // Some Jest invocations fail before producing a file-level report.
  }
}

export class DockerRunner implements Runner {
  constructor(
    private readonly image = runnerImageTag(),
    private readonly resources?: WorkerScratchSpace,
    private readonly settings = runnerConfig(),
  ) {}

  get baselineKey() {
    return createHash('sha256')
      .update(JSON.stringify({ image: this.image, settings: this.settings }))
      .digest('hex');
  }

  async measure(
    tree: Tree,
    placement?: TestPlacement,
    signal?: AbortSignal,
    candidate?: { destination: string },
  ) {
    const raw = await this.run(tree, placement, signal, candidate);
    const measured = parseMeasurement(raw, tree);
    if (placement && measured.testDestination === undefined)
      throw new Problem(
        'execution',
        'Rebuild the Docker runner with npm run images:runner to enable test discovery',
      );
    return measured;
  }

  async discoverDestination(tree: Tree, placement: TestPlacement, signal?: AbortSignal) {
    const raw = await this.run(tree, placement, signal, 'discovery');
    try {
      const { testDestination } = JSON.parse(raw);
      return testDestination === null ? null : safePath(testDestination);
    } catch {
      throw new Problem('execution', 'Invalid Jest test discovery report');
    }
  }

  private async run(
    tree: Tree,
    placement: TestPlacement | undefined,
    signal?: AbortSignal,
    mode?: { destination: string } | 'discovery',
  ) {
    signal?.throwIfAborted();
    const dependencies = npmDependencies(tree);
    const discoveryArgs = placement ? [safePath(placement.target), placement.suffix] : [];
    if (placement && (!tree.has(placement.target) || !/^[0-9a-f]{8}$/.test(placement.suffix)))
      throw new Problem('execution', 'Invalid generated test placement request');
    const settings = this.settings;
    const dir = await fetchPackages(
      dependencies(await runnerPlatform(this.image, signal)),
      settings,
      this.resources,
      signal,
    );
    const options = {
      installTimeoutMs: settings.installTimeoutMs,
      suiteTimeoutMs: settings.suiteTimeoutMs,
      discoveryTimeoutMs: settings.discoveryTimeoutMs,
      jestWorkers: settings.jestWorkers,
      discoveryOnly: mode === 'discovery',
      candidate: typeof mode === 'object',
    };
    const timeout = runnerTimeout(
      settings,
      mode === 'discovery' ? 'discovery' : placement ? 'placement' : 'suite',
    );
    try {
      return await container({
        args: [
          '--network=none',
          '--mount',
          'type=bind,src=' + dir + ',dst=/packages,readonly',
          '-e',
          'HOME=/tmp',
          '--workdir',
          '/tmp',
          this.image,
          'sh',
          '-ec',
          'mkdir /tmp/repo && cd /tmp/repo && exec node /opt/coverage/run.cjs "$@"',
          'run.cjs',
          JSON.stringify(options),
          ...discoveryArgs,
        ],
        input: encode(tree),
        failure:
          'The offline install, Jest suite or coverage report failed. Check the runner image and repository compatibility',
        timeout,
        exitReasons: {
          20: 'Could not prepare the checkout and install its locked dependencies offline',
          21: 'The full Jest suite failed',
          22: 'Jest returned an unreadable coverage report',
          23: 'Jest test discovery failed or timed out',
          24: 'The full Jest suite exceeded its time limit',
          25: 'The offline runner could not complete Jest execution',
          26: 'Jest configuration could not be loaded or timed out',
          137: 'The offline runner ran out of memory',
        },
        candidateDestination: typeof mode === 'object' ? safePath(mode.destination) : undefined,
        settings,
        resources: this.resources,
        signal,
      });
    } catch (error) {
      if (error instanceof Problem || (signal?.aborted && error === signal.reason)) throw error;
      throw new Problem(
        'execution',
        'Docker is unavailable. Start Docker and run npm run images:runner',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
