import { GitBranch, LoaderCircle, RotateCw } from 'lucide-react';
import { Button } from '@/components/button';
import { SyncStatus } from '@/features/dashboard-sync/sync-status';
import type { Status } from '@/lib/coverage';
import type { describeRepositoryState } from './file-coverage/repository-state';
import { RepositoryManagement } from './repository-management';

export function RepositoryHeader({
  repository,
  status,
  reconnecting,
  scanControl,
  submittingScan,
  onScan,
  onRemoved,
}: {
  repository: string;
  status?: Status;
  reconnecting: boolean;
  scanControl: Pick<
    ReturnType<typeof describeRepositoryState>,
    'activeScan' | 'scanLabel' | 'scanAction' | 'scanPaused'
  >;
  submittingScan: boolean;
  onScan: () => void;
  onRemoved: () => void;
}) {
  const { activeScan, scanLabel, scanAction, scanPaused } = scanControl;
  return (
    <section className="mb-3 flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
      <div className="min-w-0">
        <h1 tabIndex={-1} className="wrap-anywhere">
          {status?.repository ?? repository}
        </h1>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5 font-mono">
            {status?.scan ? (
              <>
                <GitBranch aria-hidden="true" size={14} />
                {status.scan.branch}
                <span aria-hidden="true">·</span>
                <code>{status.scan.sha.slice(0, 9)}</code>
              </>
            ) : (
              !status && 'Loading repository…'
            )}
          </span>
          {!reconnecting && <SyncStatus sync={status?.sync} settings={status?.syncSettings} />}
        </div>
      </div>
      <div className="ml-auto flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1">
        {scanLabel && (
          <p
            role="status"
            className="inline-flex min-h-8 items-center gap-1.5 text-xs font-semibold text-muted"
          >
            {activeScan && (
              <LoaderCircle aria-hidden="true" size={14} className="motion-safe:animate-spin" />
            )}
            {scanLabel}
          </p>
        )}
        {scanAction && (
          <Button
            title={scanPaused}
            aria-disabled={!!scanPaused || submittingScan}
            onClick={scanPaused || submittingScan ? undefined : onScan}
          >
            <RotateCw aria-hidden="true" size={14} />
            {submittingScan ? 'Queuing scan…' : scanAction}
          </Button>
        )}
        {status && (
          <RepositoryManagement
            repository={repository}
            disabled={reconnecting}
            onRemoved={onRemoved}
          />
        )}
      </div>
    </section>
  );
}
