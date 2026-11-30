import { type Job, stageLabel } from '@/lib/coverage';
import { ActivityTime } from './activity-time';

export function ScanGroup({ job, earlier, now }: { job: Job; earlier: Job[]; now: number }) {
  return (
    <li className="px-4 py-2 text-xs">
      <details>
        <summary className="cursor-pointer font-medium text-brand">
          {earlier.length + 1} scans, no change
          {job.updatedAt && (
            <>
              {' '}
              · latest <ActivityTime value={job.updatedAt} now={now} local />
            </>
          )}
        </summary>
        <ol className="mt-1">
          {[job, ...earlier].map((scan) => (
            <li key={scan.id} className="px-4 py-1 text-muted">
              {stageLabel(scan.stage)}{' '}
              {scan.updatedAt && <ActivityTime value={scan.updatedAt} now={now} />}
            </li>
          ))}
        </ol>
      </details>
    </li>
  );
}
