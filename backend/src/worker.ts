import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Problem } from './domain/errors';
import { WorkerRuntime } from './infrastructure/worker-runtime';
import { WorkerModule } from './worker.module';
import { operationalLog } from './infrastructure/operational-log';

let started = false;
async function main() {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: false,
    abortOnError: false,
  });
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await app.get(WorkerRuntime).run(shutdown.signal, () => {
      started = true;
      if (process.connected) process.send?.({ type: 'worker-ready' }, () => {});
    });
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await app.close();
  }
}

main().catch((error) => {
  operationalLog.log(
    'error',
    started ? 'worker.runtime_failed' : 'worker.startup_failed',
    undefined,
    error,
  );
  process.exitCode = started || (error instanceof Problem && error.code === 'transient') ? 1 : 78;
});
