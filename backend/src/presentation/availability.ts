import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpServer } from '@nestjs/common';
import { STATUS_CODES } from 'node:http';
import type { FastifyInstance } from 'fastify';
import type { OperationalLogger } from '../application/operational-log';
import type { RepositoryDirectory } from '../application/repositories';
import { DatabaseUnavailable, type StorageFailureHandling } from '../application/storage-error';
import { ImprovementInProgress, Problem } from '../domain/errors';

const problemStatus: Record<Problem['code'], number> = {
  invalid: 400,
  missing: 404,
  conflict: 409,
  execution: 502,
  candidate: 502,
  transient: 503,
  unavailable: 503,
  'github-auth': 401,
};

export type DirectorySource = RepositoryDirectory | (() => RepositoryDirectory);
export function directoryProvider(source: DirectorySource) {
  return typeof source === 'function' ? source : () => source;
}

type RememberError = (request: object, error: unknown) => void;

export function httpProblem(status: number, response?: unknown) {
  const code = 'http_' + status;
  const standard = STATUS_CODES[status] ?? 'Request failed';
  if (status >= 500) return { code, message: standard };
  if (typeof response === 'string') return { code, message: response };
  const message = (response as { message?: unknown } | null)?.message;
  return {
    code,
    message: typeof message === 'string' ? message : standard,
  };
}

// Fastify can reject a request before it reaches a Nest controller or exception filter.
export function trackHttpErrors(
  server: FastifyInstance,
  event: string,
  logger?: OperationalLogger,
) {
  const errors = new WeakMap<object, unknown>();
  const remember: RememberError = (request, error) => errors.set(request, error);
  server.addHook('onError', (request, _reply, error, done) => {
    remember(request, error);
    done();
  });
  server.addHook('onResponse', (request, reply, done) => {
    if (reply.statusCode >= 500)
      logger?.log(
        'warn',
        event,
        { method: request.method, route: request.routeOptions.url, status: reply.statusCode },
        errors.get(request),
      );
    done();
  });
  return remember;
}

@Catch()
export class HttpProblems implements ExceptionFilter {
  constructor(
    private readonly adapter: HttpServer,
    private readonly storage?: StorageFailureHandling,
    private readonly remember?: RememberError,
  ) {}
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    this.remember?.(http.getRequest(), error);
    const response = http.getResponse();
    if (this.adapter.isHeadersSent(response)) return this.adapter.end(response);
    if (error instanceof DatabaseUnavailable || this.storage?.isTemporary(error)) {
      this.storage?.unavailable(error);
      this.adapter.setHeader(response, 'Retry-After', '2');
      this.adapter.setHeader(response, 'Cache-Control', 'no-store');
      return this.adapter.reply(
        response,
        {
          code: 'storage_unavailable',
          message: 'The database is temporarily unavailable. Retrying shortly.',
        },
        503,
      );
    }
    if (error instanceof Problem)
      return this.adapter.reply(
        response,
        {
          code: error.code,
          message: error.message,
          ...(error instanceof ImprovementInProgress && { jobId: error.jobId }),
        },
        problemStatus[error.code],
      );
    const native = (error as { statusCode?: unknown } | null)?.statusCode;
    const status =
      error instanceof HttpException
        ? error.getStatus()
        : typeof native === 'number' && Number.isInteger(native) && native >= 400 && native < 500
          ? native
          : 500;
    const body = error instanceof HttpException ? error.getResponse() : error;
    return this.adapter.reply(response, httpProblem(status, body), status);
  }
}
