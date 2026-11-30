import type { DatabaseSync } from 'node:sqlite';
import type { ActivityRequest, JobResult, JobSummary } from '../application/dashboard';
import { jobStages } from '../domain/job-stages';
import { active, jobPull, running } from './sqlite-queries';
import {
  decodeCounts,
  pullState,
  rowChoice,
  rowInteger,
  rowJson,
  rowNullableText,
  rowObject,
  rowText,
  type Row,
} from './sqlite-rows';
import { prepare } from './sqlite-statements';

const activityLimit = 30;

function activityFields(pulls = false) {
  return `
  ${
    pulls
      ? "COALESCE(j.id,'pr:'||p.url) AS id,p.repo,COALESCE(j.kind,'improvement') AS kind," +
        "COALESCE(j.stage,'PR opened') AS stage,p.target,p.url"
      : 'j.id,j.repo,j.kind,j.stage,j.target,j.url'
  },
  j.scanId,j.createdAt,j.updatedAt,COALESCE(j.attempts,0) AS attempts,j.reason,
  j.detail IS NOT NULL AS hasDetail,j.repairRounds,j.force,j.dryRun,j.cancelRequested,
  CASE WHEN j.scanUnchanged=1 OR (
    j.kind='scan' AND j.stage='scanned' AND j.reason='Coverage already current.'
  ) THEN 1 END AS scanUnchanged,
  CASE WHEN j.stage='queued' THEN (
    SELECT COUNT(*) FROM jobs earlier WHERE earlier.repo=j.repo AND earlier.stage='queued'
      AND earlier.rowid<=j.rowid
  ) END AS queuePosition,
  j.verifiedHeadSha,p.state AS pullState,p.headSha,p.baseBranch,
  json_extract(j.artifact,'$.branch') AS verifiedBaseBranch,
  CASE WHEN j.stage <> 'PR already open' THEN json_patch(json_object(
    'path',json_extract(j.artifact,'$.path'),'sha',json_extract(j.artifact,'$.sha'),
    'before',json_extract(j.artifact,'$.before.lines'),'after',json_extract(j.artifact,'$.after.lines'),
    'threshold',json_extract(j.artifact,'$.threshold')
  ),json_object(
    'beforeBranches',json_extract(j.artifact,'$.before.branches'),
    'afterBranches',json_extract(j.artifact,'$.after.branches')
  )) END AS evidence
  `;
}
function evidence(value: unknown): JobResult | null {
  if (value === null) return null;
  const result = rowJson(value);
  if (!rowObject(result)) throw new Error('Invalid job evidence in database');
  // Earlier versions stored some published results without the destination path.
  if (!result.path) return null;
  const beforeBranches = decodeCounts(result.beforeBranches);
  const afterBranches = decodeCounts(result.afterBranches);
  return {
    path: rowText(result.path),
    sha: rowText(result.sha),
    threshold: rowInteger(result.threshold),
    before: decodeCounts(result.before),
    after: decodeCounts(result.after),
    ...(beforeBranches ? { beforeBranches } : {}),
    ...(afterBranches ? { afterBranches } : {}),
  };
}

function jobSummary(row: Row): JobSummary {
  return {
    id: rowText(row.id),
    repo: rowText(row.repo),
    kind: rowChoice(row.kind, ['scan', 'improvement', 'resolution']),
    stage: rowChoice(row.stage, jobStages),
    scanId: rowNullableText(row.scanId),
    target: rowNullableText(row.target),
    createdAt: rowNullableText(row.createdAt),
    updatedAt: rowNullableText(row.updatedAt),
    attempts: rowInteger(row.attempts),
    reason: rowNullableText(row.reason),
    url: rowNullableText(row.url),
    verifiedHeadSha: rowNullableText(row.verifiedHeadSha),
    headSha: rowNullableText(row.headSha),
    baseBranch: rowNullableText(row.baseBranch),
    verifiedBaseBranch: rowNullableText(row.verifiedBaseBranch),
    result: evidence(row.evidence),
    ...(row.pullState ? { pullState: pullState(row.pullState) } : {}),
    ...(row.force === 1 ? { force: true } : {}),
    ...(row.dryRun === 1 ? { dryRun: true } : {}),
    ...(row.cancelRequested === 1 ? { cancelRequested: true } : {}),
    ...(row.scanUnchanged === 1 ? { scanUnchanged: true } : {}),
    ...(row.queuePosition ? { queuePosition: rowInteger(row.queuePosition) } : {}),
    ...(row.hasDetail ? { hasDetail: true } : {}),
    ...(row.repairRounds ? { repairRounds: rowInteger(row.repairRounds) } : {}),
  };
}
export function dashboardJobs(
  db: DatabaseSync,
  { repo, scan, paths }: { repo: string; scan: string | null; paths: string[] },
) {
  const rows = prepare(
    db,
    `
    WITH recent AS (
      SELECT rowid FROM jobs WHERE repo=:repo AND stage NOT IN (${active}) ORDER BY rowid DESC LIMIT 30
    ), queued AS (
      SELECT rowid FROM jobs WHERE repo=:repo AND stage='queued' ORDER BY rowid LIMIT 30
    ), latestScan AS (
      SELECT rowid FROM jobs WHERE repo=:repo AND kind='scan' ORDER BY rowid DESC LIMIT 1
    ), rowJobs AS (
      SELECT COALESCE(
        (SELECT rowid FROM jobs WHERE repo=:repo AND target=f.value
         AND kind IN ('improvement','resolution') AND stage IN (${active}) LIMIT 1),
        (SELECT rowid FROM jobs WHERE repo=:repo AND target=f.value ORDER BY rowid DESC LIMIT 1)
      ) AS rowid FROM json_each(:paths) f
    ), rowPreviews AS (
      SELECT (SELECT rowid FROM jobs WHERE repo=:repo AND target=f.value AND scanId=:scan
              AND stage='preview ready'
              AND (dryRun=1 OR (SELECT mode FROM repositories WHERE id=:repo)='fixture')
              ORDER BY rowid DESC LIMIT 1) AS rowid
      FROM json_each(:paths) f WHERE :scan IS NOT NULL
    )
    SELECT ${activityFields()} FROM jobs j LEFT JOIN coverage_pulls p ON ${jobPull}
    WHERE j.rowid IN (
      SELECT rowid FROM recent UNION SELECT rowid FROM queued UNION SELECT rowid FROM latestScan
      UNION SELECT rowid FROM jobs WHERE repo=:repo AND stage IN (${running})
      UNION SELECT rowid FROM rowJobs
      UNION SELECT rowid FROM rowPreviews
    )
    ORDER BY (j.stage IN (${active})) DESC,j.rowid DESC
  `,
  ).all({ repo, scan, paths: JSON.stringify(paths) });
  return rows.map(jobSummary);
}

export function dashboardActivity(db: DatabaseSync, repo: string, request: ActivityRequest) {
  const alias = request.scope === 'prs' ? 'p' : 'j';
  const before = request.before === undefined ? '' : ` AND ${alias}.rowid<?`;
  const file = request.file === undefined ? '' : ` AND ${alias}.target=?`;
  const where = `WHERE ${alias}.repo=?${before}${file} ORDER BY ${alias}.rowid DESC LIMIT ?`;
  const sql =
    request.scope === 'prs'
      ? `SELECT ${activityFields(true)},p.rowid AS position
       FROM coverage_pulls p LEFT JOIN jobs j ON j.id=p.jobId AND ${jobPull} ${where}`
      : `SELECT ${activityFields()},j.rowid AS position
       FROM jobs j LEFT JOIN coverage_pulls p ON ${jobPull} ${where}`;
  const rows = prepare(db, sql).all(
    repo,
    ...(request.before === undefined ? [] : [request.before]),
    ...(request.file === undefined ? [] : [request.file]),
    activityLimit + 1,
  );
  const entries = rows.slice(0, activityLimit);
  const last = entries.at(-1);
  return {
    entries: entries.map(jobSummary),
    next: rows.length > activityLimit && last ? String(rowInteger(last.position)) : null,
  };
}
