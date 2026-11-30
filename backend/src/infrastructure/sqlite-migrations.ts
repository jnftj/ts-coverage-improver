import type { DatabaseSync } from 'node:sqlite';

// Each entry advances one schema version. Keep past index predicates fixed for existing databases.
const historicalActiveStages =
  "'queued','preparing','measuring','generating','verifying','publishing'";
const queueGuidanceRefresh = `
    INSERT INTO jobs(id,repo,kind,stage,createdAt,updatedAt)
      SELECT lower(hex(randomblob(16))),r.id,'scan','queued',
        strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM repositories r
      WHERE r.mode='github' AND EXISTS (SELECT 1 FROM scans s WHERE s.repo=r.id)
        AND NOT EXISTS (
          SELECT 1 FROM jobs j WHERE j.repo=r.id AND j.kind='scan' AND j.stage='queued'
        );
`;
const migrations = [
  // 1. Create repositories, measurements and jobs.
  `
    CREATE TABLE repositories (id TEXT PRIMARY KEY);
    CREATE TABLE scans (id TEXT PRIMARY KEY, repo TEXT NOT NULL REFERENCES repositories, sha TEXT NOT NULL,
      branch TEXT NOT NULL, measuredAt TEXT NOT NULL);
    CREATE INDEX scans_repo ON scans(repo, measuredAt);
    CREATE TABLE files (scanId TEXT NOT NULL REFERENCES scans, path TEXT NOT NULL, covered INTEGER,
      total INTEGER, uncovered TEXT NOT NULL, PRIMARY KEY(scanId,path));
    CREATE TABLE jobs (id TEXT PRIMARY KEY, repo TEXT NOT NULL REFERENCES repositories, kind TEXT NOT NULL,
      stage TEXT NOT NULL, scanId TEXT REFERENCES scans, target TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, available INTEGER NOT NULL DEFAULT 0, reason TEXT, url TEXT, artifact TEXT);
    CREATE UNIQUE INDEX active_request ON jobs(repo,kind,ifnull(scanId,''),ifnull(target,'')) WHERE stage IN (${historicalActiveStages});
    CREATE UNIQUE INDEX running_repo ON jobs(repo) WHERE stage IN ('preparing','measuring','generating','verifying','publishing');
  `,
  // 2. Record the repository source.
  `
    ALTER TABLE repositories ADD COLUMN mode TEXT NOT NULL DEFAULT 'github'
      CHECK(mode IN ('fixture','github'));
    UPDATE repositories SET mode='fixture' WHERE id='fixture/parcel-rules';
    CREATE INDEX repositories_name ON repositories(id COLLATE NOCASE);
  `,
  // 3. Track open coverage pull requests.
  `
    CREATE TABLE open_coverage_pulls (
      repo TEXT NOT NULL REFERENCES repositories, target TEXT NOT NULL, url TEXT NOT NULL,
      PRIMARY KEY(repo,url)
    );
  `,
  // 4. Deduplicate webhook deliveries and active improvements.
  `
    CREATE TABLE webhook_deliveries (
      delivery TEXT PRIMARY KEY, job TEXT NOT NULL REFERENCES jobs
    );
    DROP INDEX active_request;
    CREATE UNIQUE INDEX active_request ON jobs(repo,kind,ifnull(scanId,''),ifnull(target,''))
      WHERE kind='improvement' AND stage IN (${historicalActiveStages});
  `,
  // 5. Retain configured coverage exclusions.
  `
    ALTER TABLE files ADD COLUMN excludedBy TEXT;
  `,
  // 6. Track the full pull request lifecycle.
  `
    CREATE TABLE coverage_pulls (
      repo TEXT NOT NULL REFERENCES repositories, url TEXT COLLATE NOCASE NOT NULL, target TEXT NOT NULL,
      jobId TEXT, state TEXT NOT NULL CHECK(state IN ('open','merging','merged','closed')),
      refreshJob TEXT REFERENCES jobs, PRIMARY KEY(repo,url)
    );
    INSERT INTO coverage_pulls(repo,url,target,jobId,state)
      SELECT p.repo,p.url,p.target,
        (SELECT j.id FROM jobs j WHERE j.repo=p.repo AND j.url=p.url COLLATE NOCASE
         AND j.stage='PR opened' ORDER BY j.rowid DESC LIMIT 1), 'open'
      FROM open_coverage_pulls p;
    DROP TABLE open_coverage_pulls;
    CREATE INDEX coverage_pull_files ON coverage_pulls(repo,target);
  `,
  // 7. Attribute requests and enforce one active improvement per file across snapshots.
  `
    ALTER TABLE jobs ADD COLUMN requestedBy TEXT;
    WITH ranked AS (
      SELECT id, ROW_NUMBER() OVER (PARTITION BY repo,target
        ORDER BY (stage<>'queued') DESC,(artifact IS NOT NULL) DESC,rowid) AS position
      FROM jobs WHERE kind='improvement' AND stage IN (${historicalActiveStages})
    )
    UPDATE jobs SET stage='failed',reason='Superseded by another active improvement for this file',
      updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id IN (SELECT id FROM ranked WHERE position>1);
    DROP INDEX active_request;
    CREATE UNIQUE INDEX active_request ON jobs(repo,target)
      WHERE kind='improvement' AND stage IN (${historicalActiveStages});
  `,
  // 8. Track reconciliation and dashboard sessions.
  `
    CREATE TABLE repository_sync (
      repo TEXT PRIMARY KEY REFERENCES repositories, phase TEXT NOT NULL CHECK(phase IN ('checking','current','pending','retrying','scan-failed')),
      checkedAt TEXT, nextCheckAt TEXT, reason TEXT, headSha TEXT, headBranch TEXT, jobId TEXT REFERENCES jobs,
      failures INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX repository_sync_due ON repository_sync(nextCheckAt);
    CREATE TABLE dashboard_sessions (
      tokenHash TEXT PRIMARY KEY, username TEXT NOT NULL, accountVersion TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX dashboard_sessions_expiry ON dashboard_sessions(expires);
  `,
  // 9. Older jobs retain their artifact, but have no attested Git commit for the proposal.
  `
    ALTER TABLE jobs ADD COLUMN verifiedHeadSha TEXT;
    ALTER TABLE coverage_pulls ADD COLUMN headSha TEXT;
    ALTER TABLE coverage_pulls ADD COLUMN baseBranch TEXT;
    ALTER TABLE coverage_pulls ADD COLUMN webhookRevision INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE webhook_deliveries RENAME TO closure_deliveries;
    CREATE TABLE webhook_deliveries (
      delivery TEXT PRIMARY KEY, repo TEXT NOT NULL REFERENCES repositories, job TEXT REFERENCES jobs
    );
    INSERT INTO webhook_deliveries(rowid,delivery,repo,job)
      SELECT w.rowid,w.delivery,j.repo,w.job FROM closure_deliveries w JOIN jobs j ON j.id=w.job;
    DROP TABLE closure_deliveries;
    CREATE INDEX webhook_deliveries_repo ON webhook_deliveries(repo);
  `,
  // 10. Dashboard-visible connection state contains no OAuth credential.
  `
    CREATE TABLE github_connection (
      id INTEGER PRIMARY KEY CHECK(id=1),
      state TEXT NOT NULL CHECK(state IN ('checking','connected','sign-in-required'))
    );
  `,
  // 11. A saved repository can override the default coverage target.
  `
    ALTER TABLE repositories ADD COLUMN coverageTarget INTEGER
      CHECK(coverageTarget IS NULL OR (typeof(coverageTarget) = 'integer' AND coverageTarget BETWEEN 1 AND 100));
  `,
  // 12. Start measuring existing GitHub registrations that never had a scan queued.
  `
    INSERT INTO jobs(id,repo,kind,stage,createdAt,updatedAt)
      SELECT lower(hex(randomblob(16))),r.id,'scan','queued',
        strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM repositories r
      WHERE r.mode='github' AND NOT EXISTS (SELECT 1 FROM scans s WHERE s.repo=r.id)
        AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.repo=r.id AND j.kind='scan');
  `,
  // 13. An update of a coverage PR reserves the same file as an improvement.
  `
    DROP INDEX active_request;
    CREATE UNIQUE INDEX active_request ON jobs(repo,target)
      WHERE kind IN ('improvement','resolution') AND stage IN (${historicalActiveStages});
  `,
  // 14. Materialize snapshot totals and index bounded dashboard reads.
  `
    ALTER TABLE scans ADD COLUMN inScopeFiles INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE scans ADD COLUMN lineCovered INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE scans ADD COLUMN lineTotal INTEGER NOT NULL DEFAULT 0;
    UPDATE scans SET (inScopeFiles,lineCovered,lineTotal) = (
      SELECT COUNT(*),COALESCE(SUM(covered),0),COALESCE(SUM(total),0)
      FROM files WHERE scanId=scans.id AND excludedBy IS NULL
    );
    CREATE INDEX scans_latest ON scans(repo);
    CREATE INDEX files_coverage ON files(scanId,(covered*100.0/total),path)
      WHERE excludedBy IS NULL AND total>0;
    CREATE INDEX jobs_history ON jobs(repo);
    CREATE INDEX jobs_file_history ON jobs(repo,target) WHERE target IS NOT NULL;
    CREATE INDEX jobs_scan_history ON jobs(repo) WHERE kind='scan';
    CREATE INDEX jobs_active_scans ON jobs(repo) WHERE kind='scan' AND stage IN (${historicalActiveStages});
    CREATE INDEX jobs_queue ON jobs(repo) WHERE stage='queued';
    CREATE INDEX jobs_completed_history ON jobs(repo) WHERE stage NOT IN (${historicalActiveStages});
    CREATE INDEX coverage_pulls_history ON coverage_pulls(repo);
    CREATE INDEX coverage_pulls_active ON coverage_pulls(repo,target) WHERE state IN ('open','merging');
  `,
  // 15. Store branch counts and measure existing GitHub snapshots once after upgrade.
  `
    ALTER TABLE scans ADD COLUMN branchMeasured INTEGER NOT NULL DEFAULT 0 CHECK(branchMeasured IN (0,1));
    ALTER TABLE scans ADD COLUMN branchCovered INTEGER;
    ALTER TABLE scans ADD COLUMN branchTotal INTEGER;
    ALTER TABLE files ADD COLUMN branchCovered INTEGER;
    ALTER TABLE files ADD COLUMN branchTotal INTEGER;
    INSERT INTO jobs(id,repo,kind,stage,createdAt,updatedAt)
      SELECT lower(hex(randomblob(16))),r.id,'scan','queued',
        strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM repositories r
      WHERE r.mode='github' AND EXISTS (SELECT 1 FROM scans s WHERE s.repo=r.id)
        AND NOT EXISTS (
          SELECT 1 FROM jobs j WHERE j.repo=r.id AND j.kind='scan' AND j.stage IN (${historicalActiveStages})
        );
  `,
  // 16. Store current test guidance and refresh existing GitHub snapshots once after upgrade.
  // A running scan may still belong to a worker using the previous schema.
  `
    CREATE TABLE repository_test_guidance (
      repo TEXT PRIMARY KEY REFERENCES repositories, sha TEXT NOT NULL, fingerprint TEXT NOT NULL, documents TEXT NOT NULL
    );
    ${queueGuidanceRefresh}
  `,
  // 17. Recheck existing repositories with content-based Markdown discovery.
  `
    UPDATE repository_test_guidance SET sha='';
    ${queueGuidanceRefresh}
  `,
  // 18. Persist request controls, bounded diagnostics and receipt retention metadata.
  `
    ALTER TABLE jobs ADD COLUMN force INTEGER NOT NULL DEFAULT 0 CHECK(force IN (0,1));
    ALTER TABLE jobs ADD COLUMN detail TEXT;
    ALTER TABLE jobs ADD COLUMN repairRounds INTEGER NOT NULL DEFAULT 0 CHECK(repairRounds>=0);
    ALTER TABLE webhook_deliveries ADD COLUMN receivedAt INTEGER;
    UPDATE webhook_deliveries SET receivedAt=unixepoch('now')*1000;
    CREATE INDEX webhook_delivery_age ON webhook_deliveries(receivedAt);
    CREATE INDEX jobs_by_scan ON jobs(scanId) WHERE scanId IS NOT NULL;
    CREATE INDEX files_measured_path ON files(scanId,path)
      WHERE excludedBy IS NULL AND total>0;
    CREATE INDEX files_unmeasured ON files(scanId,path)
      WHERE excludedBy IS NOT NULL OR total IS NULL OR total=0;
  `,
  // 19. Persist GitHub dry runs and remove the superseded dashboard login storage.
  `
    ALTER TABLE jobs ADD COLUMN dryRun INTEGER NOT NULL DEFAULT 0 CHECK(dryRun IN (0,1));
    ALTER TABLE jobs DROP COLUMN requestedBy;
    DROP TABLE dashboard_sessions;
    CREATE TABLE active_reconciliation (repo TEXT PRIMARY KEY REFERENCES repositories);
  `,
  // 20. Mark a running job for cooperative cancellation at a safe checkpoint.
  `
    ALTER TABLE jobs ADD COLUMN cancelRequested INTEGER NOT NULL DEFAULT 0 CHECK(cancelRequested IN (0,1));
  `,
  // 21. Remember configured seeds and hide repositories during bounded cleanup.
  `
    CREATE TABLE repository_seeds (id TEXT PRIMARY KEY COLLATE NOCASE);
    ALTER TABLE repositories ADD COLUMN removing INTEGER NOT NULL DEFAULT 0 CHECK(removing IN (0,1));
    ALTER TABLE scans ADD COLUMN baseline TEXT;
  `,
  // 22. Distinguish a confirmed unchanged revision from other completed scans.
  `
    ALTER TABLE jobs ADD COLUMN scanUnchanged INTEGER NOT NULL DEFAULT 0 CHECK(scanUnchanged IN (0,1));
  `,
] as const;

export const schemaVersion = migrations.length;

// The caller holds a write transaction. Another process may have finished migrating while we waited.
export function applyMigrations(db: DatabaseSync, requireExisting: boolean) {
  const version = Number(db.prepare('PRAGMA user_version').get()!.user_version);
  if (requireExisting && version === 0)
    throw new Error('Expected an initialized coverage database');
  if (version < 0 || version > schemaVersion) throw new Error('Unsupported SQLite schema');
  if (version === schemaVersion) return;
  for (const sql of migrations.slice(version)) db.exec(sql);
  db.exec('PRAGMA user_version=' + schemaVersion);
}
