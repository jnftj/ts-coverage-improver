import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    root: { type: 'string', default: '.' },
    files: { type: 'string', default: '50000' },
    jobs: { type: 'string', default: '50000' },
    samples: { type: 'string', default: '40' },
    clients: { type: 'string', default: '8' },
    pulls: { type: 'string', default: 'mixed' },
    route: { type: 'string', multiple: true },
  },
});
function positiveInteger(name) {
  const value = Number(values[name]);
  assert.ok(Number.isSafeInteger(value) && value > 0, '--' + name + ' must be a positive integer');
  return value;
}
const fileCount = positiveInteger('files');
const jobCount = positiveInteger('jobs');
const samples = positiveInteger('samples');
const clients = positiveInteger('clients');
const pullDistribution = values.pulls;
assert.ok(
  ['mixed', 'single-file', 'open'].includes(pullDistribution),
  '--pulls must be mixed, single-file or open',
);
const repo = 'benchmark/large';
const scan = 'benchmark-scan';
const basePath = '/api/repositories/' + encodeURIComponent(repo);
const coveragePath = basePath + '/coverage';
const activityPath = basePath + '/activity';
const probePath = '/api/github/connection';
const customRoutes = values.route?.map((route) => {
  const separator = route.indexOf('=');
  assert.ok(separator > 0, 'Expected --route label=path');
  const path = route.slice(separator + 1).replace('{repo}', basePath);
  assert.ok(path.startsWith('/'), 'Expected a local API path');
  return { name: route.slice(0, separator), path };
});
const dist = resolve(values.root, 'backend/dist/src');
const load = (module) => import(pathToFileURL(join(dist, module + '.js')));
const [{ SqliteStore }, { RepositoryDirectory }, { createApi }] = await Promise.all([
  load('infrastructure/sqlite'),
  load('application/repositories'),
  load('presentation/http'),
]);
const directory = mkdtempSync(join(tmpdir(), 'tscoverage-dashboard-perf-'));
const store = new SqliteStore(directory);
const round = (value) => Math.round(value * 10) / 10;

function seed(service) {
  const now = new Date().toISOString();
  const sha = 'b'.repeat(40);
  const branch = 'main';
  const files = Array.from({ length: fileCount }, (_, i) => {
    const path = 'src/file-' + String(i).padStart(8, '0') + '.ts';
    if (i % 23 === 0)
      return { path, lines: null, uncovered: [], excludedBy: 'Jest coverage rules' };
    if (i % 67 === 0) return { path, lines: null, uncovered: [] };
    const covered = i % 51;
    const branches = i % 13;
    return {
      path,
      lines: { covered, total: 50 },
      branches: { covered: Math.floor((branches * covered) / 50), total: branches },
      uncovered: Array.from({ length: 50 - covered }, (_, j) => covered + j + 1),
    };
  });
  service.scan();
  const scanJob = store.claim(repo);
  store.update(scanJob, 'measuring');
  const scanStarted = performance.now();
  store.finishScan(scanJob, {
    id: scan,
    repo,
    sha,
    branch,
    measuredAt: now,
    files,
    hasBranchCoverage: true,
  });
  const scanWriteMs = round(performance.now() - scanStarted);
  const db = store.db;
  const addJob = db.prepare(`
    INSERT INTO jobs(id,repo,kind,stage,scanId,target,createdAt,updatedAt,reason,url,artifact,verifiedHeadSha)
    VALUES(?,?,'improvement',?,?,?,?,?,?,?,?,?)
  `);
  const addPr = db.prepare(`
    INSERT INTO coverage_pulls(repo,url,target,jobId,state,headSha,baseBranch)
    VALUES(?,?,?,?,?,?,?)
  `);
  const historyStarted = performance.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (let i = 0; i < jobCount; i++) {
      const id = 'historical-' + i;
      const file =
        pullDistribution === 'single-file'
          ? (files[1] ?? files[0])
          : files[i % (pullDistribution === 'open' ? fileCount : Math.min(fileCount, 2500))];
      const pull = i % 5 === 0 && file.lines && file.lines.covered < file.lines.total;
      const url = pull ? `https://github.com/${repo}/pull/${i + 1}` : null;
      const head = pull ? i.toString(16).padStart(40, '0') : null;
      const artifact = pull
        ? JSON.stringify({
            path: file.path.replace('.ts', '.test.ts'),
            content: 'test("verifies expected behavior", () => expect(true).toBe(true));\n',
            before: file,
            after: { ...file, lines: { covered: file.lines.covered + 1, total: file.lines.total } },
            threshold: 80,
            sha,
            branch,
          })
        : null;
      addJob.run(
        id,
        repo,
        pull ? 'PR opened' : 'failed',
        scan,
        file.path,
        now,
        now,
        pull ? null : 'Synthetic historical job failure.',
        url,
        artifact,
        head,
      );
      if (pull)
        addPr.run(
          repo,
          url,
          file.path,
          id,
          pullDistribution === 'open' ? 'open' : 'merged',
          head,
          branch,
        );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {
    scanWriteMs,
    historySeedMs: round(performance.now() - historyStarted),
    pullRequests: db.prepare('SELECT COUNT(*) AS size FROM coverage_pulls').get().size,
  };
}

async function read(origin, path) {
  const start = performance.now();
  const response = await fetch(origin + path, { signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, 200, path + ' must return HTTP 200');
  const payload = await response.arrayBuffer();
  return { ms: performance.now() - start, payload };
}

function decode({ payload }) {
  return JSON.parse(new TextDecoder().decode(payload));
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return round(sorted[Math.ceil(sorted.length * p) - 1]);
}

async function workloads(origin) {
  if (customRoutes) return customRoutes;
  const scenarios = [
    { name: 'coverage', path: coveragePath },
    { name: 'directory', path: '/api/repositories' },
  ];
  const coverage = decode(await read(origin, coveragePath));
  if (!coverage.filePage) return scenarios;
  const cutoff = 80;
  const filtered = coveragePath + '?cutoff=' + cutoff;
  const firstFiltered = decode(await read(origin, filtered));
  scenarios.push({ name: 'coverage-filtered', path: filtered });
  if (firstFiltered.filePage.next)
    scenarios.push({
      name: 'coverage-filtered-next',
      path: filtered + '&after=' + encodeURIComponent(firstFiltered.filePage.next),
    });
  // Select a real near-end row for each cursor before timing HTTP requests.
  const nearEndFile = store.db
    .prepare(
      `
    SELECT path,covered*100.0/total AS ratio FROM files
    WHERE scanId=? AND excludedBy IS NULL AND total>0 AND covered*100.0/total<?
    ORDER BY ratio DESC,path DESC LIMIT 1 OFFSET 75
  `,
    )
    .get(scan, cutoff);
  if (nearEndFile) {
    const { encodeFileCursor } = await load('application/dashboard');
    const cursor = encodeFileCursor({ scanId: scan, cutoff, ...nearEndFile });
    scenarios.push({
      name: 'coverage-filtered-near-end',
      path: filtered + '&after=' + encodeURIComponent(cursor),
    });
  }
  const pullRequests = activityPath + '?scope=prs';
  const firstActivity = decode(await read(origin, pullRequests));
  scenarios.push(
    { name: 'activity', path: activityPath },
    { name: 'pull-requests', path: pullRequests },
  );
  if (firstActivity.next)
    scenarios.push({
      name: 'pull-requests-next',
      path: pullRequests + '&before=' + encodeURIComponent(firstActivity.next),
    });
  const nearEndPr = store.db
    .prepare(
      `
    SELECT rowid,target FROM coverage_pulls WHERE repo=? ORDER BY rowid LIMIT 1 OFFSET 60
  `,
    )
    .get(repo);
  if (nearEndPr)
    scenarios.push(
      { name: 'pull-requests-near-end', path: pullRequests + '&before=' + nearEndPr.rowid },
      {
        name: 'pull-requests-for-file',
        path: pullRequests + '&file=' + encodeURIComponent(nearEndPr.target),
      },
    );
  return scenarios;
}

async function measure(origin, name, path) {
  const warm = await read(origin, path);
  await Promise.all(Array.from({ length: clients }, () => read(origin, path)));
  const body = decode(warm);
  const timings = [];
  const probeTimings = [];
  const started = performance.now();
  while (timings.length < samples) {
    const batch = Math.min(clients, samples - timings.length);
    const reads = Array.from({ length: batch }, () => read(origin, path));
    const [probe, ...results] = await Promise.all([read(origin, probePath), ...reads]);
    probeTimings.push(probe.ms);
    timings.push(...results.map(({ ms }) => ms));
  }
  const elapsed = performance.now() - started;
  const returned = Array.isArray(body)
    ? [['rows', body.length]]
    : Object.entries({
        ...body,
        ...(body.scan?.files ? { files: body.scan.files } : {}),
      })
        .filter(([, value]) => Array.isArray(value))
        .map(([key, value]) => [key, value.length]);
  return {
    name,
    path,
    p50Ms: percentile(timings, 0.5),
    p95Ms: percentile(timings, 0.95),
    payloadBytes: warm.payload.byteLength,
    probeP95Ms: percentile(probeTimings, 0.95),
    requestsPerSecond: round((samples * 1000) / elapsed),
    returned: Object.fromEntries(returned),
  };
}

let app;
try {
  const repositories = new RepositoryDirectory(store, 80, { id: repo, mode: 'github' });
  const writes = seed(repositories.service(repo));
  app = await createApi(repositories);
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  const firstCoverageMs = round((await read(origin, coveragePath)).ms);
  const results = [];
  for (const { name, path } of await workloads(origin))
    results.push(await measure(origin, name, path));
  console.log(
    JSON.stringify(
      {
        node: process.version,
        files: fileCount,
        historicalJobs: jobCount,
        samplesPerRoute: samples,
        concurrentClients: clients,
        pullDistribution,
        firstCoverageMs,
        ...writes,
        routes: results,
      },
      null,
      2,
    ),
  );
} finally {
  await app?.close();
  store.close();
  rmSync(directory, { recursive: true, force: true });
}
