import { isSignIn } from '@/lib/dashboard-responses';
import { queryKeys } from '@/lib/query-keys';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { requestJson } from '@/lib/api';
import { Button } from '@/components/button';
import { ExternalLink } from '@/components/external-link';

const queryKey = queryKeys.githubSignIn;
const endpoint = '/api/github/sign-in';

export function GitHubReconnect() {
  const client = useQueryClient();
  const attempt = useQuery({
    queryKey,
    queryFn: ({ signal }) => requestJson(endpoint, isSignIn, undefined, signal),
    refetchInterval: 1500,
  });
  const start = useMutation({
    mutationFn: () => requestJson(endpoint, isSignIn, {}),
    onMutate: () => client.cancelQueries({ queryKey }),
    onSuccess: (result) => client.setQueryData(queryKey, result),
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  const flow = attempt.data;
  const waiting = start.isPending || flow?.state === 'starting';
  const canStart = flow?.state === 'idle' || flow?.state === 'failed' || !flow;
  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-8 lg:px-12" aria-label="Reconnect GitHub">
      <div className="mt-4 grid gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
        <div role="status" aria-live="polite">
          <strong>GitHub sign-in required.</strong>{' '}
          {flow?.state === 'complete'
            ? 'Sign-in completed. Waiting for the worker to confirm the connection.'
            : 'Queued scans and improvements will resume when GitHub reconnects.'}
        </div>
        {(start.error || flow?.state === 'failed') && (
          <p role="alert">
            {start.error?.message ?? (flow?.state === 'failed' ? flow.message : '')}
          </p>
        )}
        {flow?.state === 'ready' && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <p>
              Enter this one-time code on GitHub{' '}
              <code className="select-all rounded bg-white px-2 py-1 font-semibold">
                {flow.code}
              </code>
            </p>
            <ExternalLink
              className="font-semibold underline underline-offset-2"
              href="https://github.com/login/device"
            >
              Continue on GitHub
            </ExternalLink>
          </div>
        )}
        {(canStart || waiting) && (
          <div>
            <Button variant="primary" disabled={waiting} onClick={() => start.mutate()}>
              {waiting ? 'Starting sign-in…' : 'Reconnect GitHub'}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
