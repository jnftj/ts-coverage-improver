import { useMemo } from 'react';
import type { useRepositoryActions } from './repository-actions';

export type RowCommands = {
  improve: (scanId: string, path: string, dryRun?: boolean) => void;
  resolve: (scanId: string, path: string, url: string) => void;
  cancel: (id: string) => void;
  preview: (id: string) => void;
  history: (path: string) => void;
  details: (id: string) => void;
};

type RepositoryActions = ReturnType<typeof useRepositoryActions>;

export function useRowCommands(
  queue: RepositoryActions['queue'],
  cancel: RepositoryActions['cancel'],
  { preview, history, details }: Pick<RowCommands, 'preview' | 'history' | 'details'>,
): RowCommands {
  const { mutate: cancelJob, isPending: cancelling } = cancel;
  const { mutate } = queue;
  return useMemo(
    () => ({
      improve: (scanId, path, dryRun) =>
        mutate({ path: '/improvements', body: { scanId, path, ...(dryRun && { dryRun }) } }),
      resolve: (scanId, path, url) => mutate({ path: '/resolutions', body: { scanId, path, url } }),
      cancel: (id) => {
        if (!cancelling) cancelJob(id);
      },
      preview,
      history,
      details,
    }),
    [mutate, cancelJob, cancelling, preview, history, details],
  );
}
