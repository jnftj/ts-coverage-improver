import { isRepositoryList, isSavedRepository } from '@/lib/dashboard-responses';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/button';
import { CoverageMeter } from '@/components/coverage-meter';
import { Alert, Empty } from '@/components/feedback';
import { Page } from '@/components/page';
import { useDashboardPollInterval } from '@/features/dashboard-sync/dashboard-events';
import { ConnectionNotice } from '@/features/dashboard-sync/connection-notice';
import { useConnection } from '@/features/dashboard-sync/use-connection';
import { SyncStatus } from '@/features/dashboard-sync/sync-status';
import { requestJson, unavailable } from '@/lib/api';
import { formatCoverage, initialScanStatus } from '@/lib/coverage';
import { followDashboardLink } from '@/lib/navigation';
import { queryKeys } from '@/lib/query-keys';

export function RepositoriesView({ onNavigate }: { onNavigate: (url: string) => void }) {
  const [input, setInput] = useState('');
  const [emptyError, setEmptyError] = useState(false);
  const inputElement = useRef<HTMLInputElement>(null);
  const firstListRead = useRef(false);
  const client = useQueryClient();
  const interval = useDashboardPollInterval();
  const list = useQuery({
    queryKey: queryKeys.repositories,
    queryFn: ({ signal }) => requestJson('/api/repositories', isRepositoryList, undefined, signal),
    refetchInterval: interval ?? 1800,
  });
  const repositories = list.data;
  useEffect(() => {
    if (!repositories || firstListRead.current) return;
    firstListRead.current = true;
    if (repositories.length === 0 && document.activeElement === document.body)
      inputElement.current?.focus({ preventScroll: true });
  }, [repositories]);
  const add = useMutation({
    mutationFn: (url: string) => requestJson('/api/repositories', isSavedRepository, { url }),
    onError: (error) => {
      if (unavailable(error)) void client.invalidateQueries({ queryKey: queryKeys.repositories });
    },
    onSuccess: async () => {
      setInput('');
      await client.invalidateQueries({ queryKey: queryKeys.repositories });
    },
  });
  const connection = useConnection(list, add);
  const inputError = emptyError
    ? 'Enter a GitHub repository URL.'
    : add.error && !unavailable(add.error)
      ? add.error.message
      : null;
  return (
    <Page>
      <div className="mb-4">
        <h1>Repositories</h1>
        {repositories && repositories.length > 1 && (
          <a
            href="#repository-url"
            className="mt-3 inline-flex items-center gap-1 text-sm font-medium lg:hidden"
          >
            <Plus aria-hidden="true" size={15} />
            Add repository
          </a>
        )}
      </div>
      <ConnectionNotice connection={connection} />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(18rem,1fr)]">
        <section aria-label="Saved repositories">
          {repositories?.length ? (
            <ul className="grid gap-2.5">
              {repositories.map((repo) => (
                <li key={repo.id}>
                  <a
                    className="panel group grid overflow-hidden sm:grid-cols-[minmax(0,1fr)_minmax(12rem,.8fr)] text-ink no-underline motion-safe:transition-shadow hover:shadow-md"
                    href={'/?repo=' + encodeURIComponent(repo.id)}
                    onClick={(event) => followDashboardLink(event, onNavigate)}
                  >
                    <div className="flex items-center justify-between gap-2 bg-deep px-4 py-2.5 text-white">
                      <strong className="min-w-0 font-display text-lg leading-tight font-semibold tracking-tight wrap-anywhere">
                        {repo.id}
                      </strong>
                      <ArrowUpRight
                        aria-hidden="true"
                        className="mt-1 shrink-0 text-gain motion-safe:transition-transform motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:translate-x-0.5"
                        size={21}
                      />
                    </div>
                    <div className="self-center px-4 py-2.5">
                      {repo.snapshot ? (
                        <>
                          <p className="mb-1 text-sm font-semibold tabular-nums">
                            {formatCoverage('lines', repo.snapshot)}
                          </p>
                          <CoverageMeter scanned={repo.snapshot} className="h-1.5" />
                          <p className="mt-1.5 text-xs tabular-nums text-muted">
                            {formatCoverage('branches', repo.snapshot.branches)}
                          </p>
                          <p className="mt-0.5 text-xs tabular-nums text-muted">
                            {repo.snapshot.files} {repo.snapshot.files === 1 ? 'file' : 'files'}
                            {typeof repo.snapshot.belowTarget === 'number' &&
                              ' · ' +
                                repo.snapshot.belowTarget +
                                (repo.snapshot.belowTarget === 1 ? ' file' : ' files') +
                                ' below target'}
                          </p>
                        </>
                      ) : (
                        <span role="status" className="text-sm text-muted">
                          {initialScanStatus(repo.initialScanStage)}
                        </span>
                      )}
                      {repo.initialScanStage === 'failed' && repo.initialScanReason && (
                        <p className="mt-1 text-sm wrap-anywhere text-danger">
                          {repo.initialScanReason}
                        </p>
                      )}
                      {!connection.cause && <SyncStatus sync={repo.sync} hideCurrent />}
                    </div>
                  </a>
                </li>
              ))}
            </ul>
          ) : repositories ? (
            <Empty>
              No repositories yet. Enter a URL such as https://github.com/owner/repository to get
              started.
            </Empty>
          ) : (
            !list.error && <Empty>Loading repositories…</Empty>
          )}
          {list.error && !unavailable(list.error) && <Alert>{list.error.message}</Alert>}
        </section>
        <form
          className="panel p-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (connection.cause || !repositories || add.isPending) return;
            const url = input.trim();
            if (!url) {
              setEmptyError(true);
              inputElement.current?.focus();
              return;
            }
            add.mutate(url);
          }}
        >
          <h2 className="mb-3">Add a repository</h2>
          <label className="mb-2 block text-sm font-semibold" htmlFor="repository-url">
            GitHub repository
          </label>
          <input
            ref={inputElement}
            className="min-h-11 w-full rounded-lg border border-rule bg-paper px-3 text-sm placeholder:text-muted"
            id="repository-url"
            type="text"
            required
            aria-invalid={!!inputError}
            aria-describedby={inputError ? 'repository-url-error' : undefined}
            maxLength={300}
            placeholder="https://github.com/owner/repository"
            value={input}
            autoCapitalize="none"
            autoComplete="off"
            inputMode="url"
            spellCheck={false}
            onChange={(event) => {
              setInput(event.target.value);
              setEmptyError(false);
              if (add.error) add.reset();
            }}
          />
          {inputError && (
            <p id="repository-url-error" role="alert" className="mt-1 text-sm text-danger">
              {inputError}
            </p>
          )}
          <Button
            className="mt-3"
            variant="primary"
            disabled={add.isPending || !repositories || !!connection.cause}
          >
            <Plus size={16} aria-hidden="true" />
            {add.isPending ? 'Adding…' : 'Add repository'}
          </Button>
          {add.error && unavailable(add.error) && (
            <Alert>
              Could not confirm your request. Check the repository list before trying again.
            </Alert>
          )}
          <div role="status" className="text-sm text-muted not-empty:mt-3">
            {add.data && add.data.id + ' is in your repository list.'}
          </div>
        </form>
      </div>
    </Page>
  );
}
