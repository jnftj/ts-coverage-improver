import { createHmac, timingSafeEqual } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { PullClosure } from '../application/ports';

export interface GitHubDelivery {
  action?: unknown;
  changes?: { base?: { ref?: { from?: unknown } } };
  repository?: { full_name?: unknown; default_branch?: unknown };
  ref?: unknown;
  deleted?: unknown;
  number?: unknown;
  pull_request?: {
    merged?: unknown;
    base?: { ref?: unknown };
    head?: { ref?: unknown; sha?: unknown; repo?: { full_name?: unknown } };
  };
}

type Delivery =
  | { kind: 'ping' | 'ignored' }
  | { kind: 'push'; repository: string; delivery: string }
  | {
      kind: 'pull-changed';
      repository: string;
      delivery: string;
      number: number;
      sourceJob?: string;
    }
  | { kind: 'pull-closed'; closure: PullClosure };

export function verifySignature(
  rawBody: Buffer | undefined,
  signature: unknown,
  secret: string,
): boolean {
  if (!rawBody || typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/.test(signature))
    return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'));
}

function changedPull(body: GitHubDelivery | null) {
  return (
    body?.action === 'synchronize' ||
    (body?.action === 'edited' && typeof body.changes?.base?.ref?.from === 'string')
  );
}

function readEnvelope(delivery: unknown, body: GitHubDelivery | null) {
  const repository = body?.repository;
  if (
    typeof delivery !== 'string' ||
    !/^[a-zA-Z0-9-]{1,100}$/.test(delivery) ||
    typeof repository?.full_name !== 'string' ||
    typeof repository.default_branch !== 'string'
  )
    throw new BadRequestException('Invalid repository delivery');
  return { delivery, repository: repository.full_name, defaultBranch: repository.default_branch };
}

function parsePush(
  envelope: ReturnType<typeof readEnvelope>,
  body: GitHubDelivery | null,
): Delivery {
  if (typeof body?.ref !== 'string' || typeof body.deleted !== 'boolean')
    throw new BadRequestException('Invalid push delivery');
  if (body.deleted || body.ref !== 'refs/heads/' + envelope.defaultBranch)
    return { kind: 'ignored' };
  return { kind: 'push', repository: envelope.repository, delivery: envelope.delivery };
}

function sourceJobId(
  repository: string,
  head: NonNullable<GitHubDelivery['pull_request']>['head'],
) {
  if (
    typeof head?.repo?.full_name === 'string' &&
    typeof head.ref === 'string' &&
    head.repo.full_name.toLowerCase() === repository.toLowerCase()
  )
    return /^coverage\/job-([a-zA-Z0-9-]+)$/.exec(head.ref)?.[1];
}

function parsePull(
  { repository, delivery, defaultBranch }: ReturnType<typeof readEnvelope>,
  body: GitHubDelivery | null,
  changed: boolean,
): Delivery {
  const { pull_request: pull, number } = body ?? {};
  if (
    typeof pull?.merged !== 'boolean' ||
    typeof pull.base?.ref !== 'string' ||
    typeof number !== 'number' ||
    !Number.isSafeInteger(number) ||
    number < 1
  )
    throw new BadRequestException('Invalid pull request delivery');
  const sourceJob = sourceJobId(repository, pull.head);
  if (changed) return { kind: 'pull-changed', repository, delivery, number, sourceJob };
  return {
    kind: 'pull-closed',
    closure: {
      repository,
      delivery,
      number,
      mergedIntoDefault: pull.merged && pull.base.ref === defaultBranch,
      sourceJob,
      headSha: typeof pull.head?.sha === 'string' && pull.head.sha ? pull.head.sha : null,
      baseBranch: pull.base.ref,
    },
  };
}

export function parseDelivery(
  event: unknown,
  delivery: unknown,
  body: GitHubDelivery | null,
): Delivery {
  if (event === 'ping') return { kind: 'ping' };
  if (event === 'push') return parsePush(readEnvelope(delivery, body), body);
  if (event !== 'pull_request') return { kind: 'ignored' };
  const changed = changedPull(body);
  if (!changed && body?.action !== 'closed') return { kind: 'ignored' };
  return parsePull(readEnvelope(delivery, body), body, changed);
}
