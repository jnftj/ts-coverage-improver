import { useMemo, useState } from 'react';
import {
  useMutation,
  useMutationState,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { HttpError, request, unavailable } from '@/lib/api';
import { isActiveStage, type Status } from '@/lib/coverage';
import { queryKeys, queueMutationKey } from '@/lib/query-keys';

type QueueRequest =
  | { path: '/scans'; body?: { force?: boolean } }
  | { path: '/improvements'; body: { scanId: string; path: string; dryRun?: boolean } }
  | { path: '/resolutions'; body: { scanId: string; path: string; url: string } };

function pendingTarget(variables: unknown) {
  if (variables && typeof variables === 'object' && 'path' in variables) {
    if (variables.path === '/scans') return variables.path;
    if (variables.path !== '/improvements' && variables.path !== '/resolutions') return;
    if ('body' in variables && variables.body && typeof variables.body === 'object') {
      const body = variables.body;
      if ('path' in body && typeof body.path === 'string') return body.path;
    }
  }
}

const commandTarget = (command: QueueRequest) =>
  command.path === '/scans' ? command.path : command.body.path;
type Failure = { message: string; jobId?: string; observedAt: number };
export type QueueFeedback = Pick<Failure, 'message' | 'jobId'>;
const emptyFeedback: ReadonlyMap<string, QueueFeedback> = new Map();

export function useRepositoryActions(
  repository: string,
  endpoint: string,
  pageKey: ReturnType<typeof queryKeys.coveragePage>,
  coverage: Pick<UseQueryResult<Status>, 'data' | 'dataUpdatedAt'>,
) {
  const client = useQueryClient();
  const mutationKey = queueMutationKey(repository);
  const pending = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: (mutation) => pendingTarget(mutation.state.variables),
  });
  const [failures, setFailures] = useState(() => new Map<string, Failure>());
  const jobs = coverage.data?.jobs;
  const readAt = coverage.dataUpdatedAt;
  const feedback = useMemo(() => {
    if (!failures.size) return emptyFeedback;
    const visible = new Map<string, QueueFeedback>();
    for (const [target, failure] of failures) {
      if (failure.jobId) {
        const job = jobs?.find((item) => item.id === failure.jobId);
        const stale = job ? !isActiveStage(job.stage) : readAt > failure.observedAt;
        if (stale) continue;
      }
      visible.set(target, failure);
    }
    return visible;
  }, [failures, jobs, readAt]);
  const pendingTargets = useMemo(
    () => new Set(pending.filter((target): target is string => target !== undefined)),
    [pending],
  );
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.coverage(repository) }),
      client.invalidateQueries({ queryKey: queryKeys.activity(repository) }),
    ]);
  const queue = useMutation({
    mutationKey,
    mutationFn: ({ path, body }: QueueRequest) => request(endpoint + path, body ?? {}),
    onMutate: (command) => {
      const target = commandTarget(command);
      setFailures((previous) => {
        if (!previous.has(target)) return previous;
        const updated = new Map(previous);
        updated.delete(target);
        return updated;
      });
    },
    onSuccess: refresh,
    onError: (error, command) => {
      const collision = error instanceof HttpError && error.status === 409;
      const unknownOutcome = unavailable(error);
      const failure = {
        message: unknownOutcome
          ? 'Could not confirm your request. Check job activity before trying again.'
          : error.message,
        jobId: collision && command.body ? error.jobId : undefined,
        observedAt: client.getQueryState(pageKey)?.dataUpdatedAt ?? 0,
      };
      setFailures((previous) => new Map(previous).set(commandTarget(command), failure));
      if (unknownOutcome || collision) void refresh();
    },
  });
  const cancel = useMutation({
    mutationFn: (id: string) =>
      request('/api/jobs/' + encodeURIComponent(id), undefined, undefined, 'DELETE'),
    onSettled: refresh,
  });
  return { queue, cancel, pending: pendingTargets, feedback };
}
