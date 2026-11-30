import { isPreview } from '@/lib/dashboard-responses';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, type MouseEvent } from 'react';
import { Button } from '@/components/button';
import { Alert } from '@/components/feedback';
import { ConnectionNotice } from '@/features/dashboard-sync/connection-notice';
import { useConnection } from '@/features/dashboard-sync/use-connection';
import { request, requestJson, unavailable } from '@/lib/api';
import { formatCoverage } from '@/lib/coverage';
import { queryKeys } from '@/lib/query-keys';

function isBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom
  );
}

export function JobPreview({
  id,
  publishRepository,
  publishPaused,
  onClose,
}: {
  id: string;
  publishRepository: string;
  publishPaused?: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const publicationQueued = useRef(false);
  const pressStartedOnBackdrop = useRef(false);
  const preview = useQuery({
    queryKey: queryKeys.preview(id),
    queryFn: ({ signal }) =>
      requestJson('/api/jobs/' + encodeURIComponent(id) + '/preview', isPreview, undefined, signal),
    staleTime: Infinity,
    refetchInterval: (query) => (unavailable(query.state.error) ? 2000 : false),
  });
  const publish = useMutation({
    mutationFn: () => request('/api/jobs/' + encodeURIComponent(id) + '/publish', {}),
    onSuccess: () => {
      publicationQueued.current = true;
      onClose();
      void client.invalidateQueries({ queryKey: queryKeys.coverage(publishRepository) });
      void client.invalidateQueries({ queryKey: queryKeys.activity(publishRepository) });
      void client.invalidateQueries({ queryKey: queryKeys.preview(id) });
    },
  });
  const { data: result, error } = preview;
  const connection = useConnection(preview);
  useEffect(() => {
    const element = dialog.current!;
    const trigger = document.activeElement;
    const fallback = trigger?.closest<HTMLElement>('[data-preview-focus]');
    element.showModal();
    return () => {
      element.close();
      if (!publicationQueued.current && trigger instanceof HTMLElement && trigger.isConnected) {
        trigger.focus();
        return;
      }
      const row = Array.from(document.querySelectorAll<HTMLElement>('[data-preview-job]')).find(
        (element) => element.dataset.previewJob === id,
      );
      if (publicationQueued.current && row) {
        row.focus();
      } else if (fallback?.isConnected) {
        fallback.focus({ preventScroll: true });
      } else {
        document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
      }
    };
  }, [id]);
  return (
    <dialog
      className="fixed inset-0 m-auto max-h-[85vh] w-[min(90vw,850px)] overflow-auto rounded-2xl border border-rule bg-white p-5 text-ink shadow-xl backdrop:bg-deep/55 motion-safe:animate-arrive sm:p-6"
      ref={dialog}
      onCancel={onClose}
      onMouseDown={(event) => {
        pressStartedOnBackdrop.current = event.button === 0 && isBackdrop(event);
      }}
      onMouseUp={(event) => {
        if (pressStartedOnBackdrop.current && event.button === 0 && isBackdrop(event)) onClose();
        pressStartedOnBackdrop.current = false;
      }}
      aria-labelledby="preview-title"
    >
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 id="preview-title">Test preview</h2>
        <Button onClick={onClose}>Close</Button>
      </div>
      {!result && <ConnectionNotice connection={connection} />}
      {error && !unavailable(error) ? (
        <Alert>{error.message}</Alert>
      ) : result ? (
        <>
          <div className="mb-3 text-sm tabular-nums">
            <p className="font-medium">Proposed</p>
            {result.before.lines && result.after.lines && (
              <p className="text-muted">
                {formatCoverage('lines', result.after.lines, result.before.lines)}
              </p>
            )}
            {(result.before.branches || result.after.branches) && (
              <p className="text-muted">
                {formatCoverage('branches', result.after.branches, result.before.branches ?? null)}
              </p>
            )}
          </div>
          <p className="rounded-t-lg bg-deep px-4 pt-4 font-mono text-xs break-all text-gain">
            {result.path}
          </p>
          <pre className="overflow-auto rounded-b-lg bg-deep p-4 font-mono text-sm leading-6 text-white">
            {result.content}
          </pre>
          <div className="mt-4">
            <Button
              variant="primary"
              pausedReason={publishPaused}
              aria-disabled={!!publishPaused || publish.isPending}
              onClick={publishPaused || publish.isPending ? undefined : () => publish.mutate()}
            >
              {publish.isPending ? 'Queuing publication…' : 'Publish as pull request'}
            </Button>
            {publish.error && <Alert>{publish.error.message}</Alert>}
          </div>
        </>
      ) : (
        !connection.cause && <p>Loading test…</p>
      )}
    </dialog>
  );
}
