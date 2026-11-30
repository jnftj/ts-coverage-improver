import type { Artifact } from '../domain/coverage';
import { safePath } from '../domain/paths';

function targetMarker(path: string) {
  return '<!-- tscoverage-file-encoded: ' + Buffer.from(path).toString('base64url') + ' -->';
}

export function pullTarget(body: string) {
  const encoded = /^<!-- tscoverage-file-encoded: ([\w-]{1,3000}) -->$/m.exec(body)?.[1];
  const value =
    encoded === undefined
      ? (/^<!-- tscoverage-file: (.+) -->$/m.exec(body)?.[1] ??
        /^Generated tests for `([^`]+)` on `[^`]+`\./m.exec(body)?.[1])
      : Buffer.from(encoded, 'base64url').toString();
  if (!value) return;
  try {
    return safePath(value);
  } catch {
    // Ignore unrecognized markers on an externally edited pull request.
  }
}

function markdownPath(path: string) {
  const width = Math.max(0, ...(path.match(/`+/g) ?? []).map((run) => run.length)) + 1;
  const delimiter = '`'.repeat(width);
  return delimiter + ' ' + path + ' ' + delimiter;
}

export function pullBody(target: string, artifact: Artifact, headSha: string) {
  const { before, after, threshold, coverageBudget } = artifact;
  const stillUncovered = new Set(after.uncovered);
  const covered = before.uncovered.filter((line) => !stillUncovered.has(line));
  const lineList = covered.slice(0, 100).join(', ') + (covered.length > 100 ? '…' : '');
  const counts = (f: typeof before) => f.lines!.covered + '/' + f.lines!.total;
  const reached = after.lines!.covered * 100 >= threshold * after.lines!.total;
  return [
    'Generated tests for ' + markdownPath(target) + ' on `' + artifact.sha + '`.',
    '',
    targetMarker(target),
    '',
    'Verified proposal commit: `' + headSha + '`.',
    'Passing Jest suite. Target line coverage: ' + counts(before) + ' → ' + counts(after) + '.',
    ...(covered.length ? ['Newly covered lines: ' + lineList + '.'] : []),
    ...(coverageBudget
      ? [
          `Repository Jest coverage budget: ${coverageBudget.before ?? 'unconfigured'} on the base, ` +
            `${coverageBudget.after ?? 'unconfigured'} with this test.`,
        ]
      : []),
    'The proposed test ' +
      (reached ? 'reaches' : 'is below') +
      ' the ' +
      threshold +
      '% threshold.',
    '',
    'Reproduce with the locked npm dependencies and the coverage runner on the base and verified proposal commits.',
  ].join('\n');
}
