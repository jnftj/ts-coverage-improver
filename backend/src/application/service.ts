import type { ActivityPage, DashboardStatus, RepositoryMode } from '@tscoverage/contract';
import { eligible, isCoverageTarget } from '../domain/coverage';
import { JobRecord as Job } from '../domain/job';
import { Problem } from '../domain/errors';
import { safePath } from '../domain/paths';
import type { CoverageServiceStore } from './ports';
import { ActivityRequest, encodeFileCursor, FilePageRequest, JobSummary } from './dashboard';

export class CoverageService {
  constructor(
    readonly repo: string,
    private readonly defaultThreshold: number,
    readonly mode: RepositoryMode,
    private readonly store: CoverageServiceStore,
  ) {}
  get threshold() {
    return this.store.coverageTarget(this.repo) ?? this.defaultThreshold;
  }
  setCoverageTarget(value: unknown) {
    if (!isCoverageTarget(value))
      throw new Problem('invalid', 'Enter a whole-number coverage target from 1% to 100%.');
    this.store.setCoverageTarget(this.repo, value);
    return { threshold: value };
  }
  scan(force = false) {
    return this.store.enqueue(this.repo, 'scan', { force });
  }
  improve(scanId: string, path: string, dryRun = false) {
    safePath(path);
    return this.store.enqueue(this.repo, 'improvement', { scanId, target: path, dryRun }, () =>
      this.checkEligibility(scanId, path),
    );
  }
  resolve(scanId: string, path: string, url: string) {
    safePath(path);
    return this.store.enqueue(this.repo, 'resolution', { scanId, target: path, url }, () => {
      this.currentScan(scanId);
      const proposal = this.store.pullProposal(this.repo, url);
      if (this.mode !== 'github' || proposal?.target !== path || !proposal.artifact)
        throw new Problem('conflict', 'Choose an open coverage PR with a saved test proposal.');
    });
  }
  private currentScan(scanId: string) {
    const snapshot = this.store.latestScan(this.repo);
    if (!snapshot || snapshot.id !== scanId)
      throw new Problem('conflict', 'Refresh and select a file from the latest scan');
    const sync = this.store.readSync(this.repo);
    if (sync?.phase === 'retrying')
      throw new Problem(
        'conflict',
        'Wait for the next successful GitHub check before improving this file.',
      );
    if (
      sync?.phase === 'scan-failed' ||
      (sync?.headSha && (sync.headSha !== snapshot.sha || sync.headBranch !== snapshot.branch))
    )
      throw new Problem(
        'conflict',
        'Wait for a successful scan of the current revision before improving this file.',
      );
    return snapshot;
  }
  private checkEligibility(scanId: string, path: string) {
    const snapshot = this.currentScan(scanId);
    const [open] = this.store.filePulls(this.repo, path);
    if (open?.state === 'merging')
      throw new Problem('conflict', 'The pull request merged. Wait for the new coverage scan.');
    if (open?.state === 'open')
      throw new Problem(
        'conflict',
        'An improvement PR is already open: ' + open.url + '. Scan again after it closes.',
      );
    const file = this.store.scanFile(snapshot.id, path);
    if (!file || !eligible(file, this.threshold))
      throw new Problem('invalid', 'Choose a measured file below the threshold');
  }
  status(request: FilePageRequest = { cutoff: null }): DashboardStatus {
    const {
      threshold,
      scan,
      pulls: tracked,
      jobs,
      sync,
      summary,
      filePage,
    } = this.store.readStatus(this.repo, this.defaultThreshold, request);
    const pulls = new Map(tracked.map((p) => [p.target, p]));
    return {
      repository: this.repo,
      mode: this.mode,
      sync,
      threshold,
      scan: scan && {
        ...scan,
        files: scan.files.map((file) => ({
          path: file.path,
          lines: file.lines,
          ...(file.branches ? { branches: file.branches } : {}),
          excludedBy: file.excludedBy,
          pull: pulls.get(file.path) ?? null,
          openPullUrl: pulls.get(file.path)?.state === 'open' ? pulls.get(file.path)!.url : null,
          eligible: eligible(file, threshold),
        })),
      },
      jobs,
      summary,
      filePage: {
        after: filePage.after ? encodeFileCursor(filePage.after) : null,
        next: filePage.next ? encodeFileCursor(filePage.next) : null,
      },
    };
  }
  activity(request: ActivityRequest): ActivityPage {
    return this.store.activity(this.repo, request);
  }
  job(id: string) {
    const job = this.store.get(id);
    if (!job || job.repo !== this.repo) throw new Problem('missing', 'Job not found');
    return job;
  }
}
export function publicJob({ artifact, detail: _detail, ...job }: Job): JobSummary {
  return {
    ...job,
    ...(_detail && { hasDetail: true }),
    result:
      job.stage !== 'PR already open' && artifact
        ? {
            path: artifact.path,
            sha: artifact.sha,
            before: artifact.before.lines,
            after: artifact.after.lines,
            ...(artifact.before.branches ? { beforeBranches: artifact.before.branches } : {}),
            ...(artifact.after.branches ? { afterBranches: artifact.after.branches } : {}),
            threshold: artifact.threshold,
          }
        : null,
  };
}
