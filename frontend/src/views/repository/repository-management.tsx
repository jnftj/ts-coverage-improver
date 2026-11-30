import type { ListedRepository } from '@tscoverage/contract';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ellipsis, Trash2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Button } from '@/components/button';
import { Alert } from '@/components/feedback';
import { request } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

function useRemoveRepository(repository: string, onRemoved: () => void) {
  const client = useQueryClient();
  const remove = useMutation({
    mutationFn: () =>
      request(
        '/api/repositories/' + encodeURIComponent(repository),
        undefined,
        undefined,
        'DELETE',
      ),
    onSuccess: () => {
      client.setQueryData<ListedRepository[]>(queryKeys.repositories, (previous) =>
        previous?.filter((entry) => entry.id !== repository),
      );
      client.removeQueries({ queryKey: queryKeys.coverage(repository) });
      client.removeQueries({ queryKey: queryKeys.activity(repository) });
      onRemoved();
      void client.invalidateQueries({ queryKey: queryKeys.repositories });
    },
    onError: () => {
      void client.invalidateQueries({ queryKey: queryKeys.repositories });
    },
  });
  return remove;
}

export function RepositoryManagement({
  repository,
  disabled,
  onRemoved,
}: {
  repository: string;
  disabled: boolean;
  onRemoved: () => void;
}) {
  const optionsId = useId();
  const [optionsOpen, setOptionsOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const remove = useRemoveRepository(repository, onRemoved);
  return (
    <>
      <div
        className="relative"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOptionsOpen(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && optionsOpen) {
            setOptionsOpen(false);
            trigger.current?.focus();
          }
        }}
      >
        <Button
          type="button"
          ref={trigger}
          aria-label="Repository options"
          aria-expanded={optionsOpen}
          aria-controls={optionsOpen ? optionsId : undefined}
          density="small"
          className="size-9"
          onClick={() => setOptionsOpen((open) => !open)}
        >
          <Ellipsis aria-hidden="true" size={17} />
        </Button>
        {optionsOpen && (
          <div id={optionsId} className="panel absolute top-full right-0 z-10 mt-1.5 p-1">
            <button
              type="button"
              className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-left text-sm font-medium whitespace-nowrap text-danger hover:bg-danger/5 disabled:cursor-default disabled:opacity-65"
              disabled={disabled}
              onClick={() => {
                setOptionsOpen(false);
                trigger.current?.focus();
                confirm.current?.showModal();
              }}
            >
              <Trash2 aria-hidden="true" size={15} />
              Remove repository
            </button>
          </div>
        )}
      </div>
      <dialog
        ref={confirm}
        aria-labelledby="remove-confirmation"
        className="fixed inset-0 m-auto max-w-[min(90vw,28rem)] rounded-xl border border-rule bg-white p-5 text-ink backdrop:bg-deep/55"
        onClose={() => {
          remove.reset();
          trigger.current?.focus();
        }}
        onCancel={(event) => {
          if (remove.isPending) event.preventDefault();
        }}
      >
        <h2 id="remove-confirmation">Remove repository?</h2>
        <p className="mt-1 text-sm text-muted">Remove {repository} from the dashboard?</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button disabled={remove.isPending} onClick={() => confirm.current?.close()}>
            Keep repository
          </Button>
          <Button
            className="text-danger"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            {remove.isPending ? 'Removing…' : 'Confirm removal'}
          </Button>
        </div>
        {remove.error && <Alert>{remove.error.message}</Alert>}
      </dialog>
    </>
  );
}
