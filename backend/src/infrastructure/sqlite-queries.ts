import { activeStages, runningStages, type Stage } from '../domain/job-stages';

// All SQL literals here come from the domain vocabulary, never request data.
function sqlStages(stages: readonly Stage[]) {
  return stages.map((stage) => "'" + stage.replaceAll("'", "''") + "'").join(',');
}
export const active = sqlStages(activeStages);
export const running = sqlStages(runningStages);
export const dueReconciliation = `
  EXISTS (SELECT 1 FROM scans s WHERE s.repo=r.id)
    AND (y.repo IS NULL OR y.phase='checking' OR y.nextCheckAt IS NULL OR y.nextCheckAt<=:now
      OR (y.phase<>'retrying' AND (y.checkedAt IS NULL OR y.checkedAt<:startedAt)))
`;

export const jobPull = 'p.repo=j.repo AND p.url=j.url';
