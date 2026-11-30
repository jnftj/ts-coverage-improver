import type { Measurement, Tree } from '../application/ports';
import { coverageCounts, type FileCoverage } from '../domain/coverage';
import { Problem } from '../domain/errors';
import { isSource, safePath } from '../domain/paths';

type ReportFile = {
  path: string;
  lines: { covered: number; total: number };
  branches?: { covered: number; total: number } | null;
  uncovered: number[];
};

function parseFileEntry(
  file: ReportFile,
  tree: Tree,
  results: Map<string, FileCoverage>,
  hasBranchCoverage?: boolean,
): FileCoverage | undefined {
  const path = safePath(file.path);
  if (!isSource(path)) return;
  if (!tree.has(path) || results.has(path)) throw Error();
  const { covered, total } = file.lines;
  if (
    !Array.isArray(file.uncovered) ||
    !file.uncovered.every((n) => Number.isSafeInteger(n) && n > 0) ||
    (hasBranchCoverage && file.branches == null)
  )
    throw Error();
  const branches =
    file.branches == null ? undefined : coverageCounts(file.branches.covered, file.branches.total);
  return {
    path,
    lines: coverageCounts(covered, total),
    ...(branches ? { branches } : {}),
    uncovered: file.uncovered,
  };
}

function parseIgnoredEntry(
  entry: unknown,
  tree: Tree,
  results: Map<string, FileCoverage>,
): FileCoverage | undefined {
  if (!Array.isArray(entry) || entry.length !== 2) throw Error();
  const [rawPath, reason] = entry;
  const path = safePath(rawPath);
  if (!isSource(path)) return;
  if (
    !tree.has(path) ||
    results.has(path) ||
    (reason !== 'Jest coverage rules' && reason !== 'istanbul ignore file')
  )
    throw Error();
  return { path, lines: null, uncovered: [], excludedBy: reason };
}

export function parseMeasurement(raw: string, tree: Tree): Measurement {
  try {
    const {
      files,
      passed,
      ignored = [],
      coverageBudget,
      testDestination,
      hasBranchCoverage,
    } = JSON.parse(raw);
    if (coverageBudget !== undefined && coverageBudget !== 'met' && coverageBudget !== 'unmet')
      throw Error();
    if (testDestination !== undefined && testDestination !== null) safePath(testDestination);
    if (hasBranchCoverage !== undefined && hasBranchCoverage !== true) throw Error();
    if (!Array.isArray(files) || !Array.isArray(passed) || !Array.isArray(ignored)) throw Error();
    const results = new Map<string, FileCoverage>();
    for (const f of files) {
      const file = parseFileEntry(f, tree, results, hasBranchCoverage);
      if (file) results.set(file.path, file);
    }
    for (const entry of ignored) {
      const file = parseIgnoredEntry(entry, tree, results);
      if (file) results.set(file.path, file);
    }
    if (!passed.every((p) => tree.has(safePath(p)))) throw Error();
    return {
      passed,
      coverageBudget,
      testDestination,
      ...(hasBranchCoverage === true ? { hasBranchCoverage: true } : {}),
      files: [...tree.keys()]
        .filter(isSource)
        .sort()
        .map((path) => results.get(path) ?? { path, lines: null, uncovered: [] }),
    };
  } catch {
    throw new Problem('execution', 'Invalid Istanbul coverage or Jest execution report');
  }
}
