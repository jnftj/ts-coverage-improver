import 'reflect-metadata';
import {
  Controller,
  ForbiddenException,
  HttpCode,
  Inject,
  Module,
  Post,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyRequest } from 'fastify';
import type { StorageFailureHandling } from '../application/storage-error';
import type { OperationalLogger } from '../application/operational-log';
import { DIRECTORY_ACCESS, type DirectoryAccess } from './tokens';
import { DirectorySource, directoryProvider, HttpProblems, trackHttpErrors } from './availability';

import { parseDelivery, verifySignature, type GitHubDelivery } from './github-delivery';

const WEBHOOK_SECRET = Symbol('Webhook signing secret');

@Controller('webhooks')
class Webhook {
  constructor(
    @Inject(DIRECTORY_ACCESS) private readonly directory: DirectoryAccess,
    @Inject(WEBHOOK_SECRET) private readonly secret: string,
  ) {}
  @Post('github')
  @HttpCode(202)
  receive(@Req() req: RawBodyRequest<FastifyRequest<{ Body: GitHubDelivery | null }>>) {
    const { headers, rawBody, body } = req;
    if (!verifySignature(rawBody, headers['x-hub-signature-256'], this.secret))
      throw new ForbiddenException();
    const delivery = parseDelivery(headers['x-github-event'], headers['x-github-delivery'], body);
    switch (delivery.kind) {
      case 'ping':
        return { status: 'ready' };
      case 'ignored':
        return { status: 'ignored' };
      case 'push': {
        const accepted = this.directory().branchPushed(delivery.repository, delivery.delivery);
        return { status: accepted ? 'checking' : 'ignored' };
      }
      case 'pull-changed': {
        const tracked = this.directory().pullRevisionChanged(
          delivery.repository,
          delivery.delivery,
          delivery.number,
          delivery.sourceJob,
        );
        return { status: tracked ? 'checking' : 'ignored' };
      }
      case 'pull-closed': {
        const jobId = this.directory().pullClosed(delivery.closure);
        return jobId ? { jobId } : { status: 'ignored' };
      }
    }
  }
}

@Module({})
class WebhookModule {}
export async function createWebhookReceiver(
  directory: DirectorySource,
  secret: string,
  storage?: StorageFailureHandling,
  logger?: OperationalLogger,
) {
  const adapter = new FastifyAdapter({ bodyLimit: 2 * 1024 * 1024 });
  const remember = trackHttpErrors(adapter.getInstance(), 'webhook.request_failed', logger);
  adapter.getInstance().addHook('onRequest', (request, reply, done) => {
    const encoding = request.headers['content-encoding'];
    if (encoding && encoding.toLowerCase() !== 'identity') {
      void reply
        .code(415)
        .send({ code: 'http_415', message: 'Send the uncompressed GitHub delivery' });
      return;
    }
    done();
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    {
      module: WebhookModule,
      controllers: [Webhook],
      providers: [
        { provide: DIRECTORY_ACCESS, useValue: directoryProvider(directory) },
        { provide: WEBHOOK_SECRET, useValue: secret },
      ],
    },
    adapter,
    { logger: false, rawBody: true },
  );
  app.useGlobalFilters(new HttpProblems(adapter, storage, remember));
  return app;
}
