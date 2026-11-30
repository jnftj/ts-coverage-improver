import type { Generator } from '../application/ports';
import { Problem } from '../domain/errors';
import { LocalClaudeGenerator } from './local-claude';
import { LocalCodexGenerator } from './local-codex';
import { runLocalGenerator } from './local-generator-process';

export type LocalGeneratorProvider = 'codex' | 'claude';

export function parseLocalGeneratorProvider(value?: string): LocalGeneratorProvider | undefined {
  if (value === undefined || value === 'codex' || value === 'claude') return value;
  throw new Problem('execution', 'Set AI_PROVIDER to codex or claude.');
}

export function createLocalGenerator(provider: LocalGeneratorProvider): Generator {
  return provider === 'claude' ? new LocalClaudeGenerator() : new LocalCodexGenerator();
}

export async function localGeneratorVersion(
  provider: LocalGeneratorProvider,
  signal?: AbortSignal,
) {
  const output = await runLocalGenerator({
    provider,
    args: ['--version'],
    profileEnv: provider === 'claude' ? ['CLAUDE_CONFIG_DIR', 'USER'] : ['CODEX_HOME'],
    prompt: '',
    failureMessage: 'Could not check the installed AI CLI. Run make setup.',
    timeout: 15000,
    signal,
  });
  const version = /\b(\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?)\b/.exec(output)?.[1];
  if (!version)
    throw new Problem(
      'execution',
      'Could not identify the installed AI CLI version. Run make setup.',
    );
  return provider + ':' + version;
}

export async function createCheckedLocalGenerator(
  provider: LocalGeneratorProvider,
  expected: string | undefined,
): Promise<Generator> {
  const generator = createLocalGenerator(provider);
  let baseline: string | undefined;
  let startupFailure: Problem | undefined;
  try {
    baseline = await localGeneratorVersion(provider);
    if (expected && baseline !== expected) startupFailure = changedVersion(expected, baseline);
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    if (expected) startupFailure = error;
  }
  return {
    async generate(input, signal) {
      if (startupFailure) throw startupFailure;
      try {
        return await generator.generate(input, signal);
      } catch (error) {
        signal?.throwIfAborted();
        const current = await localGeneratorVersion(provider, signal).catch(() => undefined);
        signal?.throwIfAborted();
        if (baseline && current && current !== baseline) throw changedVersion(baseline, current);
        if (current) baseline = current;
        throw error;
      }
    },
  };
}

function changedVersion(expected: string, current: string) {
  return new Problem(
    'execution',
    'The AI CLI version changed. Run make setup to verify test generation.',
    undefined,
    `Expected ${expected}, found ${current}`,
  );
}
