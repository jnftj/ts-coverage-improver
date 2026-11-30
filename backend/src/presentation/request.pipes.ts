import { Injectable, type PipeTransform } from '@nestjs/common';
import {
  decodeFileCursor,
  fileSorts,
  type ActivityRequest,
  type FilePageRequest,
  type FileSort,
} from '../application/dashboard';
import { Problem } from '../domain/errors';
import { safePath } from '../domain/paths';

export interface ImprovementRequest {
  scanId: string;
  path: string;
  dryRun?: boolean;
}
export interface ResolutionRequest extends ImprovementRequest {
  url: string;
}

function isImprovement(value: unknown): value is ImprovementRequest {
  return (
    typeof value === 'object' &&
    value !== null &&
    'scanId' in value &&
    typeof value.scanId === 'string' &&
    'path' in value &&
    typeof value.path === 'string' &&
    (!('dryRun' in value) || typeof value.dryRun === 'boolean')
  );
}

@Injectable()
export class ImprovementPipe implements PipeTransform<unknown, ImprovementRequest> {
  transform(body: unknown) {
    if (!isImprovement(body)) throw new Problem('invalid', 'Supply scanId and path');
    return body;
  }
}

@Injectable()
export class ResolutionPipe implements PipeTransform<unknown, ResolutionRequest> {
  transform(body: unknown) {
    if (!isImprovement(body) || !('url' in body) || typeof body.url !== 'string')
      throw new Problem('invalid', 'Supply scanId, path and the coverage PR URL');
    return { scanId: body.scanId, path: body.path, url: body.url };
  }
}

type Query = Record<string, unknown>;
@Injectable()
export class CoveragePagePipe implements PipeTransform<Query, FilePageRequest> {
  transform({ cutoff, after, search, sort }: Query): FilePageRequest {
    const namedCutoff = cutoff === 'target' || cutoff === 'all';
    if (
      !namedCutoff &&
      cutoff !== undefined &&
      (typeof cutoff !== 'string' || !/^(100|[1-9]?\d)$/.test(cutoff))
    )
      throw new Problem('invalid', 'Choose a whole-number coverage filter from 0% to 100%.');
    if (
      search !== undefined &&
      (typeof search !== 'string' || search.length > 200 || /[\p{Cc}]/u.test(search))
    )
      throw new Problem('invalid', 'Enter up to 200 characters to search file paths.');
    if (sort !== undefined && !fileSorts.includes(sort as FileSort))
      throw new Problem('invalid', 'Choose a valid file sort order.');
    const request: FilePageRequest = {
      cutoff:
        cutoff === 'target'
          ? 'target'
          : cutoff === undefined || cutoff === 'all'
            ? null
            : Number(cutoff),
      search: typeof search === 'string' ? search.trim() || undefined : undefined,
      sort: sort as FileSort | undefined,
    };
    return { ...request, after: decodeFileCursor(after, request) };
  }
}

@Injectable()
export class ActivityPagePipe implements PipeTransform<Query, ActivityRequest> {
  transform({ scope = 'jobs', file, before }: Query): ActivityRequest {
    if (scope !== 'jobs' && scope !== 'prs')
      throw new Problem('invalid', 'Choose jobs or prs activity.');
    const position = before === undefined ? undefined : Number(before);
    if (
      before !== undefined &&
      (typeof before !== 'string' ||
        !/^[1-9]\d{0,15}$/.test(before) ||
        !Number.isSafeInteger(position))
    )
      throw new Problem('invalid', 'Invalid activity page cursor.');
    if (file !== undefined && typeof file !== 'string')
      throw new Problem('invalid', 'Unsupported repository path');
    return { scope, file: file === undefined ? undefined : safePath(file), before: position };
  }
}
