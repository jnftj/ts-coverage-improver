import { randomUUID } from 'node:crypto';
import type { JobQueue, JobRequest } from '../application/ports';
import type { Artifact } from '../domain/coverage';
import { Job as JobAggregate, type JobRecord as Job } from '../domain/job';
import type { Stage } from '../domain/job-stages';
import type { SqliteConnection } from './sqlite-connection';
import { decodeJobDetails } from './sqlite-rows';
import { prepare } from './sqlite-statements';

export interface JobRecordStore extends Pick<JobQueue, 'get' | 'update'> {
  insertJob(repo: string, kind: Job['kind'], request?: JobRequest): Job;
  queuedRefresh(repo: string): string;
}

export class JobRecords implements JobRecordStore {
  constructor(private readonly storage: SqliteConnection) {}

  private get db() {
    return this.storage.db;
  }

  insertJob(repo: string, kind: Job['kind'], request: JobRequest = {}): Job {
    const id = randomUUID(),
      now = new Date().toISOString();
    prepare(
      this.db,
      `INSERT INTO jobs(id,repo,kind,stage,scanId,target,url,createdAt,updatedAt,force,dryRun)
        VALUES(?,?,?,'queued',?,?,?,?,?,?,?)`,
    ).run(
      id,
      repo,
      kind,
      request.scanId ?? null,
      request.target ?? null,
      request.url ?? null,
      now,
      now,
      Number(request.force ?? false),
      Number(request.dryRun ?? false),
    );
    return this.get(id)!;
  }
  queuedRefresh(repo: string): string {
    const pending = prepare(
      this.db,
      `
      SELECT id FROM jobs WHERE repo=? AND kind='scan' AND stage='queued' ORDER BY rowid LIMIT 1
    `,
    ).get(repo);
    return pending ? String(pending.id) : this.insertJob(repo, 'scan').id;
  }
  get(id: string): ReturnType<typeof decodeJobDetails> {
    return decodeJobDetails(
      prepare(
        this.db,
        `
      SELECT j.*,p.state AS pullState,p.headSha,p.baseBranch,
        json_extract(j.artifact,'$.branch') AS verifiedBaseBranch FROM jobs j
      LEFT JOIN coverage_pulls p ON p.repo=j.repo AND p.url=j.url
      WHERE j.id=? AND EXISTS (SELECT 1 FROM repositories r WHERE r.id=j.repo AND r.removing=0)
    `,
      ).get(id),
    );
  }
  update(
    job: Job,
    stage: Stage,
    changes: {
      artifact?: Artifact;
      reason?: string;
      url?: string;
      retrySync?: boolean;
      detail?: string;
      repairRounds?: number;
    } = {},
  ) {
    const { retrySync, ...fields } = changes;
    if (job.kind === 'scan' && stage === 'failed') {
      const failed = { ...job };
      this.storage.tx(() => {
        this.persistUpdate(failed, stage, fields);
        prepare(
          this.db,
          `
          UPDATE repository_sync SET phase=?, reason=?, jobId=? WHERE repo=? AND jobId=?
        `,
        ).run(
          retrySync ? 'retrying' : 'scan-failed',
          failed.reason,
          retrySync ? null : failed.id,
          job.repo,
          job.id,
        );
      });
      Object.assign(job, failed);
      return;
    }
    this.persistUpdate(job, stage, fields);
  }
  private persistUpdate(
    job: Job,
    stage: Stage,
    changes: {
      artifact?: Artifact;
      reason?: string;
      url?: string;
      detail?: string;
      repairRounds?: number;
    },
  ) {
    const aggregate = new JobAggregate(job);
    const at = Date.now();
    const { available: _available, ...updated } = (
      stage === 'publishing' && changes.artifact && Object.keys(changes).length === 1
        ? aggregate.checkpoint(changes.artifact, at)
        : aggregate.advance(stage, changes, at)
    ).toRecord();
    const result = prepare(
      this.db,
      'UPDATE jobs SET stage=?,artifact=?,reason=?,url=?,updatedAt=?,detail=?,repairRounds=? WHERE id=? AND stage=? AND attempts=? AND cancelRequested=0',
    ).run(
      stage,
      updated.artifact ? JSON.stringify(updated.artifact) : null,
      updated.reason,
      updated.url,
      updated.updatedAt,
      updated.detail ?? null,
      updated.repairRounds ?? 0,
      job.id,
      job.stage,
      job.attempts,
    );
    if (!result.changes) throw new Error('Job claim lost');
    Object.assign(job, updated);
  }
}
