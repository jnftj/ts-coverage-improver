import { useCallback, useEffect, useState, type MouseEvent } from 'react';

export function followDashboardLink(
  event: MouseEvent<HTMLAnchorElement>,
  navigate: (url: string) => void,
) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  event.preventDefault();
  navigate(event.currentTarget.href);
}

export type DashboardLocation = {
  search: string;
  previousCursors: readonly string[];
  fromHistory: boolean;
};

export type NavigationOptions = {
  replace?: boolean;
  keepScroll?: boolean;
  previousCursors?: readonly string[];
};

function readLocation(fromHistory: boolean): DashboardLocation {
  const previousCursors: unknown = window.history.state?.previousCursors;
  return {
    search: window.location.search,
    previousCursors: Array.isArray(previousCursors)
      ? previousCursors.filter((cursor): cursor is string => typeof cursor === 'string')
      : [],
    fromHistory,
  };
}

export function useDashboardNavigation() {
  const [location, setLocation] = useState(() => readLocation(false));
  useEffect(() => {
    const onPop = () => setLocation(readLocation(true));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const navigate = useCallback((target: string, options?: NavigationOptions) => {
    const url = new URL(target, window.location.href);
    if (url.href === window.location.href) return;
    const state = options?.previousCursors ? { previousCursors: options.previousCursors } : null;
    if (options?.replace) window.history.replaceState(state, '', url);
    else window.history.pushState(state, '', url);
    setLocation(readLocation(false));
    if (!options?.keepScroll) window.scrollTo(0, 0);
  }, []);
  const params = new URLSearchParams(location.search);
  return { repository: params.get('repo'), location, navigate };
}
