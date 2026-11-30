import { CoveragePull } from '../domain/pull-lifecycle';
import { RepositorySync } from '../domain/repository-sync';
import { pullState, rowInteger, rowNullableText, rowText } from './sqlite-rows';
import { prepare } from './sqlite-statements';
import type { JobRecord as Job } from '../domain/job';
import { OpenCoveragePull, PublishedPull, PullObservation } from '../application/ports';
import type { SqliteConnection } from './sqlite-connection';
import type {
  PullRegistry,
  PullClosureRecord,
  RepositoryCatalog,
  SyncStore,
  WebhookInbox,
} from '../application/ports';
import type { JobRecordStore } from './sqlite-job-records';

export class SqlitePulls
  implements
    Omit<PullRegistry, 'filePulls' | 'pullRevision'>,
    Omit<WebhookInbox, 'requestBranchCheck'>
{
  constructor(
    private readonly storage: SqliteConnection,
    private readonly records: Pick<PullRegistry, 'pullRevision'>,
    private readonly repositories: Pick<RepositoryCatalog, 'repository'>,
    private readonly sync: Pick<SyncStore, 'readSync' | 'writeSync'>,
    private readonly jobs: Pick<JobRecordStore, 'get' | 'queuedRefresh' | 'update'>,
  ) {}

  private get db() {
    return this.storage.db;
  }

  openPulls(repo: string): OpenCoveragePull[] {
    return prepare(
      this.db,
      `
      SELECT target,url,jobId,headSha,baseBranch FROM coverage_pulls WHERE repo=? AND state='open' ORDER BY url
    `,
    )
      .all(repo)
      .map((row) => ({
        target: rowText(row.target),
        url: rowText(row.url),
        ...(row.jobId === null ? {} : { jobId: rowText(row.jobId) }),
        headSha: rowNullableText(row.headSha),
        baseBranch: rowNullableText(row.baseBranch),
      }));
  }
  pullProposal(repo: string, url: string) {
    const row = prepare(
      this.db,
      `
      SELECT jobId FROM coverage_pulls WHERE repo=? AND url=? AND state='open'
    `,
    ).get(repo, url);
    return row?.jobId ? this.jobs.get(String(row.jobId)) : undefined;
  }
  recordPullInspection(
    repo: string,
    url: string,
    observation: PullObservation,
    revision: number,
    scanJob?: string,
  ) {
    this.storage.tx(() => {
      if (this.records.pullRevision(repo) !== revision) return;
      const tracked = prepare(
        this.db,
        "SELECT 1 FROM coverage_pulls WHERE repo=? AND url=? AND state='open'",
      ).get(repo, url);
      if (!tracked) return;
      const { headSha, baseBranch } = observation;
      const state = CoveragePull.observedState(observation.state);
      const refresh = state === 'merging' ? (scanJob ?? this.jobs.queuedRefresh(repo)) : null;
      prepare(
        this.db,
        'UPDATE coverage_pulls SET state=?,refreshJob=?,headSha=?,baseBranch=? WHERE repo=? AND url=?',
      ).run(state, refresh, headSha, baseBranch, repo, url);
    });
  }
  saveVerifiedHead(job: Job, sha: string) {
    const result = prepare(
      this.db,
      "UPDATE jobs SET verifiedHeadSha=? WHERE id=? AND stage='publishing'",
    ).run(sha, job.id);
    if (!result.changes) throw new Error('Publication claim lost');
    job.verifiedHeadSha = sha;
  }
  finishPublication(job: Job, pull: PublishedPull, revision: number) {
    const completed = { ...job };
    this.storage.tx(() => {
      const decision = this.coveragePull(job.repo, pull.url).publication(job, pull, revision);
      const { superseded, state, reason } = decision;
      if (superseded) {
        prepare(this.db, 'UPDATE coverage_pulls SET jobId=?,target=? WHERE repo=? AND url=?').run(
          job.id,
          job.target,
          job.repo,
          pull.url,
        );
      } else {
        const refresh = state === 'merging' ? this.jobs.queuedRefresh(job.repo) : null;
        prepare(
          this.db,
          `
          INSERT INTO coverage_pulls(repo,url,target,jobId,state,refreshJob,headSha,baseBranch)
          VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(repo,url) DO UPDATE SET jobId=excluded.jobId,state=excluded.state,
            refreshJob=excluded.refreshJob,headSha=excluded.headSha,baseBranch=excluded.baseBranch
        `,
        ).run(
          job.repo,
          pull.url,
          job.target,
          job.id,
          state,
          refresh,
          pull.headSha,
          pull.baseBranch,
        );
      }
      if (reason) this.jobs.update(completed, 'failed', { url: pull.url, reason });
      else this.jobs.update(completed, 'PR opened', { url: pull.url });
    });
    Object.assign(job, completed);
  }
  private coveragePull(repo: string, url: string) {
    const row = prepare(
      this.db,
      `
      SELECT state,headSha,baseBranch,webhookRevision FROM coverage_pulls WHERE repo=? AND url=?
    `,
    ).get(repo, url);
    return new CoveragePull(
      row && {
        state: pullState(row.state),
        headSha: rowNullableText(row.headSha),
        baseBranch: rowNullableText(row.baseBranch),
        webhookRevision: rowInteger(row.webhookRevision),
      },
    );
  }
  finishResolution(job: Job, pull: PublishedPull, revision: number) {
    const completed = { ...job };
    this.storage.tx(() => {
      const result = this.coveragePull(job.repo, pull.url).resolution(job, pull, revision);
      if ('reason' in result) {
        this.jobs.update(completed, 'failed', { reason: result.reason });
        return;
      }
      prepare(
        this.db,
        `
        UPDATE coverage_pulls SET jobId=?,headSha=?,baseBranch=? WHERE repo=? AND url=?
      `,
      ).run(job.id, result.revision.headSha, result.revision.baseBranch, job.repo, pull.url);
      this.jobs.update(completed, 'PR updated', { url: pull.url });
    });
    Object.assign(job, completed);
  }
  replaceOpenPulls(repo: string, pulls: OpenCoveragePull[], revision?: number) {
    this.storage.tx(() => {
      // A list fetched before a newer delivery cannot reopen a just-closed PR.
      if (
        !this.repositories.repository(repo) ||
        (revision !== undefined && revision !== this.records.pullRevision(repo))
      )
        return;
      const remove = prepare(
        this.db,
        "DELETE FROM coverage_pulls WHERE repo=? AND url=? AND state='open'",
      );
      for (const previous of CoveragePull.missingFromOpenList(this.openPulls(repo), pulls))
        remove.run(repo, previous.url);
      const insert = prepare(
        this.db,
        `
        INSERT INTO coverage_pulls(repo,url,target,jobId,state,headSha,baseBranch) VALUES(?,?,?,?,'open',?,?)
        ON CONFLICT(repo,url) DO UPDATE SET state='open',refreshJob=NULL,
          target=excluded.target,headSha=excluded.headSha,baseBranch=excluded.baseBranch,
          jobId=COALESCE(coverage_pulls.jobId,excluded.jobId)
      `,
      );
      for (const pull of pulls) {
        if (this.coveragePull(repo, pull.url).mayObserve())
          insert.run(
            repo,
            pull.url,
            pull.target,
            pull.jobId ?? null,
            pull.headSha,
            pull.baseBranch,
          );
      }
    });
  }
  invalidatePullRevision(repo: string, delivery: string, url: string, sourceJob?: string) {
    return this.storage.tx(() => {
      if (!this.repositories.repository(repo)) return false;
      if (prepare(this.db, 'SELECT 1 FROM webhook_deliveries WHERE delivery=?').get(delivery))
        return true;
      // The first synchronize delivery can beat the create-PR response to this process.
      const origin = sourceJob ? this.jobs.get(sourceJob) : undefined;
      const publishing = CoveragePull.mayTrackPublishing(origin, repo) ? origin : undefined;
      if (!this.coveragePull(repo, url).canInvalidate(Boolean(publishing))) return false;
      if (publishing) {
        prepare(
          this.db,
          `INSERT OR IGNORE INTO coverage_pulls(repo,url,target,jobId,state)
          VALUES(?,?,?,?,'open')`,
        ).run(repo, url, publishing.target, publishing.id);
      }
      prepare(
        this.db,
        'INSERT INTO webhook_deliveries(repo,delivery,receivedAt) VALUES(?,?,?)',
      ).run(repo, delivery, Date.now());
      prepare(
        this.db,
        'UPDATE coverage_pulls SET headSha=NULL,baseBranch=NULL,webhookRevision=? WHERE repo=? AND url=?',
      ).run(this.records.pullRevision(repo), repo, url);
      // Deliveries can arrive out of order. Read the current head from GitHub on the next turn.
      const last = this.sync.readSync(repo);
      const requested = last && new RepositorySync(last).requestedCheck();
      if (requested) this.sync.writeSync(repo, requested);
      return true;
    });
  }
  receivePullClosure({
    repository: repo,
    delivery,
    url,
    mergedIntoDefault,
    sourceJob,
    headSha = null,
    baseBranch = null,
  }: PullClosureRecord) {
    return this.storage.tx(() => {
      if (!prepare(this.db, 'SELECT 1 FROM repositories WHERE id=? AND removing=0').get(repo))
        return;
      const prior = prepare(this.db, 'SELECT job FROM webhook_deliveries WHERE delivery=?').get(
        delivery,
      );
      if (prior) return prior.job === null ? undefined : String(prior.job);
      const tracked = prepare(
        this.db,
        'SELECT target,jobId,state FROM coverage_pulls WHERE repo=? AND url=?',
      ).get(repo, url);
      const published = prepare(
        this.db,
        `
        SELECT id,target FROM jobs WHERE repo=? AND kind='improvement' AND artifact IS NOT NULL
          AND ((stage='PR opened' AND url=? COLLATE NOCASE) OR (id=? AND stage='publishing')) LIMIT 1
      `,
      ).get(repo, url, sourceJob ?? null);
      const decision = this.coveragePull(repo, url).closure(mergedIntoDefault, Boolean(published));
      if (!decision.refresh) return;
      // A running scan may have captured the old head. Only a queued scan can cover this delivery.
      const id = this.jobs.queuedRefresh(repo);
      prepare(
        this.db,
        'INSERT INTO webhook_deliveries(delivery,repo,job,receivedAt) VALUES(?,?,?,?)',
      ).run(delivery, repo, id, Date.now());
      if (decision.state) {
        prepare(
          this.db,
          `
          INSERT INTO coverage_pulls(repo,url,target,jobId,state,refreshJob,headSha,baseBranch,webhookRevision)
          VALUES(?,?,?,?,?,?,?,?,?)
          ON CONFLICT(repo,url) DO UPDATE SET webhookRevision=excluded.webhookRevision,
            state=excluded.state,refreshJob=excluded.refreshJob,headSha=excluded.headSha,
            baseBranch=excluded.baseBranch,jobId=COALESCE(coverage_pulls.jobId,excluded.jobId)
        `,
        ).run(
          repo,
          url,
          String(tracked?.target ?? published!.target),
          tracked?.jobId ?? published?.id ?? null,
          decision.state,
          id,
          headSha,
          baseBranch,
          this.records.pullRevision(repo),
        );
      }
      return id;
    });
  }
}
