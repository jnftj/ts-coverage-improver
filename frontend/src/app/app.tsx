import { isConnection } from '@/lib/dashboard-responses';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useDashboardPollInterval } from '@/features/dashboard-sync/dashboard-events';
import { GitHubReconnect } from '@/features/github-auth/github-reconnect';
import {
  followDashboardLink,
  useDashboardNavigation,
  type NavigationOptions,
} from '@/lib/navigation';
import { requestJson } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { RepositoriesView } from '@/views/repositories/repositories-view';
import { RepositoryView } from '@/views/repository/repository-view';

export function App() {
  const interval = useDashboardPollInterval();
  const connection = useQuery({
    queryKey: queryKeys.githubConnection,
    queryFn: ({ signal }) => requestJson('/api/github/connection', isConnection, undefined, signal),
    refetchInterval: interval ?? 2000,
  });
  const signInRequired = connection.data?.state === 'sign-in-required';
  const { repository, location, navigate } = useDashboardNavigation();
  const changeCoverageLocation = useCallback(
    (query: URLSearchParams, options?: NavigationOptions) =>
      navigate('?' + query, { ...options, keepScroll: true }),
    [navigate],
  );
  const returnToRepositories = useCallback(() => navigate('/', { replace: true }), [navigate]);
  const previousRepository = useRef(repository);
  useEffect(() => {
    document.title = (repository ?? 'Repositories') + ' · Coverage desk';
  }, [repository]);
  useLayoutEffect(() => {
    if (previousRepository.current === repository) return;
    previousRepository.current = repository;
    const heading = document.querySelector('main h1');
    if (heading instanceof HTMLElement) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }, [repository]);
  return (
    <>
      <a
        className="sr-only z-20 rounded-lg bg-white p-2 font-semibold focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
        href="#main-content"
      >
        Skip to main content
      </a>
      <header className="border-b border-rule bg-white">
        <div className="mx-auto flex max-w-7xl min-w-0 items-center gap-3 px-4 py-1.5 sm:gap-5 sm:px-8 lg:px-12">
          <a
            aria-label="Coverage desk, all repositories"
            className="flex shrink-0 items-center gap-2 font-display text-base font-bold tracking-tight text-ink no-underline"
            href="/"
            onClick={(event) => followDashboardLink(event, navigate)}
          >
            <span
              aria-hidden="true"
              className="flex size-8 items-end justify-center gap-[3px] rounded-lg bg-deep pb-2"
            >
              <i className="h-2 w-1 rounded-sm bg-gain" />
              <i className="h-3 w-1 rounded-sm bg-gain" />
              <i className="h-4 w-1 rounded-sm bg-gain" />
            </span>
            <span>Coverage desk</span>
          </a>
          <nav
            className="min-w-0 border-l border-rule pl-3 text-xs sm:pl-5 sm:text-sm"
            aria-label="Breadcrumb"
          >
            <ol className="flex min-w-0 items-center gap-2">
              <li className="shrink-0">
                {repository ? (
                  <a href="/" onClick={(event) => followDashboardLink(event, navigate)}>
                    Repositories
                  </a>
                ) : (
                  <span aria-current="page" className="text-muted">
                    Repositories
                  </span>
                )}
              </li>
              {repository && (
                <li className="flex min-w-0 items-center gap-2 text-muted">
                  <span aria-hidden="true">/</span>
                  <span aria-current="page" className="truncate" title={repository}>
                    {repository}
                  </span>
                </li>
              )}
            </ol>
          </nav>
        </div>
      </header>
      {signInRequired && <GitHubReconnect />}
      {repository ? (
        <RepositoryView
          key={repository}
          repository={repository}
          signInRequired={signInRequired}
          coverageLocation={location}
          onCoverageLocation={changeCoverageLocation}
          onRemoved={returnToRepositories}
        />
      ) : (
        <RepositoriesView onNavigate={navigate} />
      )}
    </>
  );
}
