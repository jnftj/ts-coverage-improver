import type { CoverageCounts, PullState } from './dashboard';

export type CoverageProjection = {
  state: PullState;
  before: CoverageCounts | null;
  after: CoverageCounts | null;
  baseSha: string | null;
  baseBranch: string | null;
  verifiedBaseBranch: string | null;
  headSha: string | null;
  verifiedHeadSha: string | null;
};

export function verifiedPending(
  lines: CoverageCounts | null,
  pull: CoverageProjection | undefined | null,
  scan: { sha: string; branch: string },
) {
  if (!lines || !pull?.before || !pull.after || pull.baseSha !== scan.sha) return;
  if (pull.state !== 'open' && pull.state !== 'merging') return;
  if (
    pull.baseBranch !== scan.branch ||
    pull.verifiedBaseBranch !== scan.branch ||
    !pull.headSha ||
    pull.headSha !== pull.verifiedHeadSha
  )
    return;
  if (
    lines.total === pull.before.total &&
    lines.covered === pull.before.covered &&
    lines.total === pull.after.total &&
    lines.covered < pull.after.covered
  )
    return pull.after;
}
