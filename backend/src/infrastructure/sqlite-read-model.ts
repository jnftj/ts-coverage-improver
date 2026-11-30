import { scanIdentity } from './sqlite-snapshots';
import { DatabaseSync } from 'node:sqlite';
import { prepare } from './sqlite-statements';
import { coverageSummary, filePage, latestScanHeader } from './sqlite-dashboard-files';
import { dashboardActivity, dashboardJobs } from './sqlite-dashboard-jobs';
import { dashboardPulls, pendingLineTotal } from './sqlite-dashboard-pulls';
import type { ActivityRequest, FilePageRequest } from '../application/dashboard';
import type { RepositoryGuidance } from '../application/test-guidance';
import type { SqliteConnection } from './sqlite-connection';
import type {
  SyncState,
  GuidanceStore,
  CoverageReadModel,
  RepositoryCatalog,
} from '../application/ports';

export class SqliteCoverageReadModel implements CoverageReadModel, GuidanceStore {
  private readonly pendingTotals = new Map<
    string,
    { version: string; scanId: string; value: number }
  >();
  constructor(
    private readonly storage: SqliteConnection,
    private readonly repositories: Pick<RepositoryCatalog, 'coverageTarget'>,
    private readonly sync: SyncState,
  ) {}

  private get db() {
    return this.storage.db;
  }

  testGuidance(repo: string): (RepositoryGuidance & { sha: string }) | undefined {
    const row = prepare(
      this.db,
      'SELECT sha,fingerprint,documents FROM repository_test_guidance WHERE repo=?',
    ).get(repo) as { sha: string; fingerprint: string; documents: string } | undefined;
    if (row)
      return { sha: row.sha, fingerprint: row.fingerprint, documents: JSON.parse(row.documents) };
  }
  saveTestGuidance(repo: string, sha: string, guidance: RepositoryGuidance): void {
    prepare(
      this.db,
      `
      INSERT INTO repository_test_guidance(repo,sha,fingerprint,documents) VALUES(?,?,?,?)
      ON CONFLICT(repo) DO UPDATE SET sha=excluded.sha, fingerprint=excluded.fingerprint,
        documents=CASE WHEN repository_test_guidance.fingerprint<>excluded.fingerprint THEN excluded.documents
          ELSE repository_test_guidance.documents END
      WHERE repository_test_guidance.sha<>excluded.sha OR repository_test_guidance.fingerprint<>excluded.fingerprint
    `,
    ).run(repo, sha, guidance.fingerprint, JSON.stringify(guidance.documents));
  }
  private dataVersion(db: DatabaseSync) {
    // SQLite reports other connections' commits separately from writes on this connection.
    const version = prepare(db, 'PRAGMA data_version').get()!.data_version;
    const local = prepare(db, 'SELECT total_changes() AS changes').get()!.changes;
    return version + '/' + local;
  }
  readStatus(repo: string, defaultThreshold: number, request: FilePageRequest = { cutoff: null }) {
    const version = this.dataVersion(this.db);
    const cached = this.pendingTotals.get(repo);
    // A poll sees the rescan's coverage, its merge state and its completed job together.
    const read = (previous?: { scanId: string; value: number }) =>
      this.storage.tx(() => {
        const db = this.db;
        const threshold = this.repositories.coverageTarget(repo) ?? defaultThreshold;
        const cutoff = request.cutoff === 'target' ? threshold : request.cutoff;
        const header = latestScanHeader(db, repo);
        const page =
          header &&
          filePage(db, header, {
            ...request,
            cutoff: cutoff === 100 ? null : cutoff,
          });
        const paths = page?.files.map((file) => file.path) ?? [];
        const cachedForScan = header?.id === previous?.scanId ? previous : undefined;
        const pending = cachedForScan?.value ?? (header ? pendingLineTotal(db, header) : 0);
        return {
          reused: Boolean(cachedForScan),
          view: {
            threshold,
            scan: header && page && { ...scanIdentity(header), files: page.files },
            filePage: page?.filePage ?? {},
            summary: header ? coverageSummary(db, header, threshold, pending) : null,
            pulls: dashboardPulls(db, repo, paths),
            jobs: dashboardJobs(db, { repo, scan: header?.id ?? null, paths }),
            sync: this.sync.readSync(repo),
          },
        };
      }, true);
    const { reused, view } = read(cached?.version === version ? cached : undefined);
    if (this.dataVersion(this.db) === version) {
      if (view.scan && view.summary)
        this.pendingTotals.set(repo, {
          version,
          scanId: view.scan.id,
          value: view.summary.pending,
        });
    } else if (reused) {
      // A writer raced the read transaction. Rebuild the projection inside a fresh snapshot.
      return read().view;
    }
    return view;
  }
  forgetRepository(repo: string) {
    this.pendingTotals.delete(repo);
  }

  activity(repo: string, request: ActivityRequest) {
    return dashboardActivity(this.db, repo, request);
  }
}
