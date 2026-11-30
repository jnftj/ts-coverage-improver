import 'reflect-metadata';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import type { GitHubSignIn } from '../application/github-sign-in';
import { DashboardModule } from './api.module';
import { DirectorySource, HttpProblems, trackHttpErrors } from './availability';
import type { DashboardEvents } from './dashboard-events';
import type { StorageFailureHandling } from '../application/storage-error';
import type { OperationalLogger } from '../application/operational-log';
import { dashboardOriginAllowed } from './dashboard-origin';

export async function createApi(
  directory: DirectorySource,
  assets?: string,
  storage?: StorageFailureHandling,
  githubSignIn?: GitHubSignIn,
  events?: DashboardEvents,
  logger?: OperationalLogger,
  requireBrowserOrigin = false,
) {
  const adapter = new FastifyAdapter({
    bodyLimit: 100 * 1024,
    // An encoded owner/repository route parameter can exceed Fastify's 100-character default.
    routerOptions: { maxParamLength: 16 * 1024, ignoreTrailingSlash: true, caseSensitive: false },
  });
  const remember = trackHttpErrors(adapter.getInstance(), 'dashboard.request_failed', logger);
  adapter.getInstance().addHook('onRequest', (request, reply, done) => {
    reply.header('Cache-Control', 'no-store');
    if (!dashboardOriginAllowed(request.method, request.headers, requireBrowserOrigin)) {
      void reply
        .code(403)
        .send({ code: 'origin_denied', message: 'Use the local dashboard origin' });
      return;
    }
    done();
  });
  adapter.getInstance().addHook('onSend', (request, reply, payload, done) => {
    const path = request.url.split('?', 1)[0] ?? '';
    const immutable =
      (reply.statusCode === 200 || reply.statusCode === 304) &&
      /^\/assets\/[\w.-]+-[\w-]{8,}\.[a-z0-9]+$/i.test(path);
    if (immutable) reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    done(null, payload);
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    DashboardModule.register(directory, githubSignIn, events),
    adapter,
    { logger: false },
  );
  app.useGlobalFilters(new HttpProblems(adapter, storage, remember));
  if (assets) app.useStaticAssets({ root: resolve(assets), cacheControl: false });
  return app;
}
