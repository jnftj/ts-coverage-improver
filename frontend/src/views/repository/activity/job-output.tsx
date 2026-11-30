import { isJobOutput } from '@/lib/dashboard-responses';
import { tailUtf8 } from '@tscoverage/contract';
import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import { requestJson } from '@/lib/api';

const outputLimit = 8192;

export function JobOutput({ id, updatedAt }: { id: string; updatedAt: string | null }) {
  const [open, setOpen] = useState(false);
  const output = useQuery({
    enabled: open,
    queryKey: queryKeys.job(id, updatedAt),
    queryFn: ({ signal }) =>
      requestJson('/api/jobs/' + encodeURIComponent(id), isJobOutput, undefined, signal),
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });
  let content;
  if (open) {
    if (output.isPending) content = <p>Loading output…</p>;
    else if (output.error) content = <p role="alert">{output.error.message}</p>;
    else if (output.data?.detail) {
      content = (
        <pre
          tabIndex={0}
          className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-paper p-2 text-xs"
        >
          {tailUtf8(output.data.detail, outputLimit)}
        </pre>
      );
    } else content = <p>No command output was recorded.</p>;
  }
  return (
    <details
      className="min-w-0 text-xs open:basis-full"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer whitespace-nowrap text-brand">
        {open ? 'Hide output' : 'Show output'}
      </summary>
      {content}
    </details>
  );
}
