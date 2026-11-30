import { jobStages } from '../domain/job-stages';
import { CoverageRepository } from '../domain/repository';
import { RepositorySync } from '../domain/repository-sync';
import { decodeSync, rowChoice, rowText } from './sqlite-rows';
import { prepare } from './sqlite-statements';
import { belowTargetCondition, decodeBranchCounts } from './sqlite-dashboard-files';
import { Problem } from '../domain/errors';
import { GitHubConnection, ListedRepository, SavedRepository } from '../application/repositories';
import type { SqliteConnection } from './sqlite-connection';
import { running } from './sqlite-queries';
import type { RepositoryCatalog, SyncStore, WebhookInbox } from '../application/ports';
import type { JobRecordStore } from './sqlite-job-records';

export class SqliteRepositories
  implements
    Omit<RepositoryCatalog, 'repository' | 'setGitHubConnection'>,
    Pick<WebhookInbox, 'requestBranchCheck'>
{
  constructor(
    private readonly storage: SqliteConnection,
    private readonly records: Pick<RepositoryCatalog, 'repository'>,
    private readonly jobs: Pick<JobRecordStore, 'insertJob' | 'queuedRefresh'>,
    private readonly sync: Pick<SyncStore, 'readSync' | 'writeSync'>,
  ) {}

  private get db() {
    return this.storage.db;
  }

  repositories(defaultThreshold = 80): ListedRepository[] {
    const rows = prepare(
      this.db,
      `
      SELECT r.id, r.mode, s.id AS scan, s.inScopeFiles AS files,
             s.lineCovered AS covered, s.lineTotal AS total,
             s.branchCovered,s.branchTotal,
             (SELECT COUNT(*) FROM files WHERE scanId=s.id
              AND ${belowTargetCondition} COALESCE(r.coverageTarget,?)) AS belowTarget,
             initial.stage AS initialScanStage,initial.reason AS initialScanReason,
             y.phase,y.checkedAt,y.nextCheckAt,y.reason,y.headSha,y.headBranch,y.jobId,y.failures
      FROM repositories r
      LEFT JOIN scans s ON s.id = (
        SELECT id FROM scans WHERE repo=r.id ORDER BY rowid DESC LIMIT 1
      )
      LEFT JOIN jobs initial ON s.id IS NULL AND initial.rowid = (
        SELECT rowid FROM jobs WHERE repo=r.id AND kind='scan' ORDER BY rowid DESC LIMIT 1
      )
      LEFT JOIN repository_sync y ON y.repo=r.id
      WHERE r.removing=0
      ORDER BY r.id COLLATE NOCASE
    `,
    ).all(defaultThreshold);
    return rows.map((r) => {
      const branches = decodeBranchCounts(r.branchCovered, r.branchTotal);
      return {
        id: String(r.id),
        mode: rowChoice(r.mode, ['github', 'fixture']),
        initialScanStage:
          r.initialScanStage === null ? null : rowChoice(r.initialScanStage, jobStages),
        ...(r.initialScanReason ? { initialScanReason: rowText(r.initialScanReason) } : {}),
        sync: decodeSync(r),
        snapshot:
          r.scan === null
            ? null
            : {
                files: Number(r.files),
                covered: Number(r.covered),
                total: Number(r.total),
                belowTarget: Number(r.belowTarget),
                ...(branches ? { branches } : {}),
              },
      };
    });
  }
  register(repo: SavedRepository, firstScan = false) {
    return this.storage.tx(() => this.registerRepository(repo, firstScan));
  }
  seedRepository(repo: SavedRepository) {
    this.storage.tx(() => {
      const seed = prepare(this.db, 'INSERT OR IGNORE INTO repository_seeds(id) VALUES(?)').run(
        repo.id,
      );
      if (seed.changes) this.registerRepository(repo, repo.mode === 'github');
    });
  }
  private registerRepository(repo: SavedRepository, firstScan: boolean) {
    const existing = this.records.repository(repo.id);
    if (existing && existing.mode !== repo.mode)
      throw new Problem('conflict', 'This repository name already belongs to a different source.');
    if (
      !existing &&
      prepare(this.db, 'SELECT 1 FROM repositories WHERE id=? COLLATE NOCASE').get(repo.id)
    )
      throw new Problem('conflict', 'Repository removal is still in progress. Try again shortly.');
    if (!existing)
      prepare(this.db, 'INSERT INTO repositories(id,mode) VALUES(?,?)').run(repo.id, repo.mode);
    const saved = existing ?? repo;
    if (firstScan) {
      const previouslyQueued = prepare(
        this.db,
        `
        SELECT 1 FROM jobs WHERE repo=? AND kind='scan'
        UNION ALL SELECT 1 FROM scans WHERE repo=? LIMIT 1
      `,
      ).get(saved.id, saved.id);
      if (!previouslyQueued) this.jobs.insertJob(saved.id, 'scan');
    }
    return saved;
  }
  coverageTarget(repo: string) {
    const row = prepare(this.db, 'SELECT coverageTarget FROM repositories WHERE id=?').get(repo) as
      { coverageTarget: number | null } | undefined;
    return row?.coverageTarget ?? undefined;
  }
  setCoverageTarget(repo: string, threshold: number) {
    const changed = prepare(
      this.db,
      'UPDATE repositories SET coverageTarget=? WHERE id=? AND removing=0',
    ).run(threshold, repo);
    if (!changed.changes) throw new Problem('missing', 'Repository not found');
  }
  githubConnection(): GitHubConnection | null {
    const row = prepare(this.db, 'SELECT state FROM github_connection WHERE id=1').get();
    return (row?.state as GitHubConnection | undefined) ?? null;
  }
  requestBranchCheck(repo: string, delivery: string) {
    return this.storage.tx(() => {
      if (!prepare(this.db, 'SELECT 1 FROM repositories WHERE id=? AND removing=0').get(repo))
        return false;
      const accepted = prepare(
        this.db,
        'INSERT OR IGNORE INTO webhook_deliveries(repo,delivery,receivedAt) VALUES(?,?,?)',
      ).run(repo, delivery, Date.now());
      if (!accepted.changes) return false;
      const measured = prepare(this.db, 'SELECT 1 FROM scans WHERE repo=? LIMIT 1').get(repo);
      if (measured) {
        // Treat the delivery as a signal to read the current head from GitHub.
        const last = this.sync.readSync(repo);
        const requested = last && new RepositorySync(last).requestedCheck(true);
        if (requested) this.sync.writeSync(repo, requested);
      } else {
        this.jobs.queuedRefresh(repo);
      }
      return true;
    });
  }
  removeRepository(repo: string) {
    const removed = this.storage.tx(() => {
      const repository = new CoverageRepository(this.records.repository(repo));
      const checking = prepare(this.db, 'SELECT 1 FROM active_reconciliation WHERE repo=?').get(
        repo,
      );
      const runningJob = prepare(
        this.db,
        `SELECT 1 FROM jobs WHERE repo=? AND stage IN (${running}) LIMIT 1`,
      ).get(repo);
      const pendingPublication = prepare(
        this.db,
        "SELECT 1 FROM jobs WHERE repo=? AND stage='queued' AND artifact IS NOT NULL LIMIT 1",
      ).get(repo);
      if (
        !repository.canRemove({
          checking: Boolean(checking),
          running: Boolean(runningJob),
          pendingPublication: Boolean(pendingPublication),
        })
      )
        return false;
      prepare(this.db, 'UPDATE repositories SET removing=1 WHERE id=?').run(repo);
      return true;
    });
    if (removed) {
      // The marker survives an interrupted request. Each iteration releases the writer lock.
      while (this.cleanRepositoryBatch(repo)) {
        // Continue until all of this repository's rows are gone.
      }
    }
    return removed;
  }
  cleanRemovedRepository() {
    const row = prepare(this.db, 'SELECT id FROM repositories WHERE removing=1 LIMIT 1').get();
    return row ? this.cleanRepositoryBatch(rowText(row.id)) : false;
  }
  private cleanRepositoryBatch(repo: string) {
    return this.storage.tx(() => {
      if (!prepare(this.db, 'SELECT 1 FROM repositories WHERE id=? AND removing=1').get(repo))
        return false;
      // Delete dependants first to preserve foreign keys on older databases.
      for (const table of [
        'webhook_deliveries',
        'coverage_pulls',
        'repository_sync',
        'repository_test_guidance',
        'jobs',
        'files',
        'scans',
      ]) {
        const belongs =
          table === 'files' ? 'scanId IN (SELECT id FROM scans WHERE repo=?)' : 'repo=?';
        const deleted = prepare(
          this.db,
          `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${belongs} LIMIT 100)`,
        ).run(repo);
        if (deleted.changes) return true;
      }
      prepare(this.db, 'DELETE FROM repositories WHERE id=? AND removing=1').run(repo);
      return false;
    });
  }
}
