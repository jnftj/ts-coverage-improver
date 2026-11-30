// Shared by the offline Docker runner and the bundled fixed-response fixture.
const { runChild } = require('./child.cjs');
const { readFileSync, mkdtempSync, rmSync } = require('node:fs');
const { createRequire } = require('node:module');
const { join, relative, isAbsolute, sep } = require('node:path');
const { tmpdir } = require('node:os');
const { coverageScope, JestConfigError } = require('./scope.cjs');
const { findTestDestination, listTests } = require('./test-destination.cjs');

// Reuse the target's Jest reporter for global, path, glob and negative thresholds.
// Feed it the fully collected map, including unimported sources, from the same test run.
async function evaluateBudget(jest, globalConfig, map) {
  const core = createRequire(createRequire(jest).resolve('@jest/core'));
  const { CoverageReporter } = core('@jest/reporters');
  const reporter = new CoverageReporter(
    { ...globalConfig, coverageReporters: [], useStderr: true },
    {},
  );
  reporter.onTestResult(undefined, { coverage: map });
  await reporter.onRunComplete(new Set(), {});
  return reporter.getLastError() ? 'unmet' : 'met';
}

function reportFailedSuites(read, repoPath) {
  try {
    const suite = JSON.parse(read('suite.json'));
    const failed = suite.testResults
      .filter((test) => test.status === 'failed')
      .map((test) => repoPath(test.name));
    process.stdout.write(JSON.stringify({ failed }));
  } catch {
    // Jest may exit before writing test results.
  }
}

async function runJest(jest, args, suiteTimeoutMs, read, repoPath) {
  try {
    await runChild(process.execPath, [jest, ...args], { timeout: suiteTimeoutMs });
  } catch (error) {
    if (error.code === 'CHILD_EXIT') reportFailedSuites(read, repoPath);
    process.exitCode = { CHILD_TIMEOUT: 24, CHILD_EXIT: 21, CHILD_KILLED: 137 }[error.code] ?? 25;
    return false;
  }
  return true;
}

function buildReport(summary, lcov, suite, ignored, repoPath) {
  const uncovered = new Map();
  let file;
  for (const line of lcov.split(/\r?\n/)) {
    if (line.startsWith('SF:')) {
      file = repoPath(line.slice(3));
      uncovered.set(file, []);
    }
    const miss = /^DA:(\d+),0(?:,|$)/.exec(line);
    if (miss && file) uncovered.get(file).push(Number(miss[1]));
  }
  const files = Object.entries(summary)
    .filter(([key]) => key !== 'total' && !ignored.has(repoPath(key)))
    .map(([key, item]) => {
      const path = repoPath(key);
      return {
        path,
        lines: { covered: item.lines.covered, total: item.lines.total },
        branches: { covered: item.branches.covered, total: item.branches.total },
        uncovered: uncovered.get(path) || [],
      };
    });
  const passed = suite.testResults
    .filter(
      (s) =>
        s.status === 'passed' &&
        s.assertionResults.some((t) => t.status === 'passed' && t.numPassingAsserts > 0),
    )
    .map((s) => repoPath(s.name));
  return { files, passed };
}

module.exports = async function measure(
  paths,
  placement,
  {
    suiteTimeoutMs = 110000,
    discoveryTimeoutMs = 30000,
    jestWorkers = 1,
    discoveryOnly = false,
    candidate = false,
  } = {},
) {
  const root = process.cwd();
  const out = mkdtempSync(join(tmpdir(), 'coverage-'));
  function repoPath(path) {
    const rel = relative(root, path).split(sep).join('/');
    if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel))
      throw Error('Report escaped repository');
    return rel;
  }
  try {
    const jest = join(root, 'node_modules/jest/bin/jest.js');
    const scope = await coverageScope(root, jest, paths, discoveryTimeoutMs);
    const checkBudget = Object.keys(scope.globalConfig.coverageThreshold ?? {}).length > 0;
    const args = [
      jestWorkers === 1 ? '--runInBand' : '--maxWorkers=' + jestWorkers,
      '--no-cache',
      '--coverage',
      '--coverageProvider=babel',
      '--ci',
      ...(candidate ? ['--forceExit'] : []),
      ...scope.args,
      // A missed budget is a measurement outcome. Every test and other reporter must still pass.
      ...(checkBudget ? ['--coverageThreshold={}', '--coverageReporters=json'] : []),
      '--coverageReporters=json-summary',
      '--coverageReporters=lcovonly',
      '--coverageDirectory=' + out,
      '--json',
      '--outputFile=' + join(out, 'suite.json'),
    ];
    async function discover(tests) {
      try {
        return await findTestDestination(
          root,
          jest,
          args,
          paths,
          await tests(),
          scope.configs,
          placement,
          discoveryTimeoutMs,
        );
      } catch (error) {
        process.stderr.write(error.message + '\n');
        process.exitCode = error.code === 'CHILD_KILLED' ? 137 : 23;
      }
    }
    if (discoveryOnly) {
      const testDestination = await discover(() => listTests(jest, args, discoveryTimeoutMs));
      if (testDestination !== undefined) process.stdout.write(JSON.stringify({ testDestination }));
      return;
    }
    const read = (f) => readFileSync(join(out, f), 'utf8');
    if (!(await runJest(jest, args, suiteTimeoutMs, read, repoPath))) return;
    const suite = JSON.parse(read('suite.json'));
    if (suite.success !== true) {
      reportFailedSuites(read, repoPath);
      process.exitCode = 21;
      return;
    }
    const summary = JSON.parse(read('coverage-summary.json'));
    const coverageBudget = checkBudget
      ? await evaluateBudget(jest, scope.globalConfig, JSON.parse(read('coverage-final.json')))
      : undefined;
    const { files, passed } = buildReport(
      summary,
      read('lcov.info'),
      suite,
      scope.ignored,
      repoPath,
    );
    const testDestination =
      placement && (await discover(() => suite.testResults.map((s) => s.name)));
    if (placement && testDestination === undefined) return;
    process.stdout.write(
      JSON.stringify({
        files,
        passed,
        ignored: [...scope.ignored],
        coverageBudget,
        testDestination,
        hasBranchCoverage: true,
      }),
    );
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode =
      error.code === 'CHILD_KILLED' ? 137 : error instanceof JestConfigError ? 26 : 22;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
};
