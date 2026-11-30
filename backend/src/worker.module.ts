import { Module } from '@nestjs/common';
import type { Generator, GitHubCredentials } from './application/ports';
import { Problem } from './domain/errors';
import { config } from './infrastructure/config';
import { GitHubLogin } from './infrastructure/github-login';
import {
  createCheckedLocalGenerator,
  parseLocalGeneratorProvider,
} from './infrastructure/local-generator';
import { WorkerRuntime } from './infrastructure/worker-runtime';

const WORKER_CONFIG = Symbol('worker configuration');
const TEST_GENERATOR = Symbol('test generator');

async function configuredGenerator(): Promise<Generator> {
  const provider = parseLocalGeneratorProvider(process.env.AI_PROVIDER);
  if (provider) return createCheckedLocalGenerator(provider, process.env.AI_CLI_VERSION);
  return {
    async generate() {
      throw new Problem('execution', 'Run make setup to choose Codex or Claude Code.');
    },
  };
}

@Module({
  providers: [
    GitHubLogin,
    { provide: WORKER_CONFIG, useFactory: config },
    { provide: TEST_GENERATOR, useFactory: configuredGenerator },
    {
      provide: WorkerRuntime,
      inject: [WORKER_CONFIG, GitHubLogin, TEST_GENERATOR],
      useFactory: (
        settings: ReturnType<typeof config>,
        login: GitHubCredentials,
        generator: Generator,
      ) => new WorkerRuntime(settings, login, generator),
    },
  ],
})
export class WorkerModule {}
