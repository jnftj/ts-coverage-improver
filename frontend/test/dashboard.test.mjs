import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';

async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await delay(40);
  }
  assert.ok(predicate(), 'Dashboard did not render the expected state');
}

function dashboardResponse(path, state) {
  const url = new URL(path, 'http://localhost');
  if (url.pathname.endsWith('/activity')) return Response.json({ entries: state.jobs, next: null });
  if (url.pathname.endsWith('/coverage')) {
    const cutoff = url.searchParams.get('cutoff');
    const search = url.searchParams.get('search') ?? '';
    const sort = url.searchParams.get('sort');
    const filter = cutoff === 'target' ? state.threshold : Number(cutoff ?? 100);
    const files = state.scan.files.filter(
      (file) =>
        file.path.includes(search) &&
        (filter === 100 ||
          (file.lines?.total > 0 && file.lines.covered * 100 < filter * file.lines.total)),
    );
    if (sort?.startsWith('path'))
      files.sort((a, b) => a.path.localeCompare(b.path) * (sort === 'path-desc' ? -1 : 1));
    else if (filter !== 100)
      files.sort((a, b) => a.lines.covered / a.lines.total - b.lines.covered / b.lines.total);
    return Response.json({
      filePage: { after: null, next: null },
      summary: null,
      ...state,
      scan: { ...state.scan, files },
    });
  }
  return Response.json({});
}

function showAllFiles({ window }) {
  window.document
    .querySelectorAll('#files [role=spinbutton]')[1]
    .dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
}

test('a missing repository shows the error without loading coverage or activity', async () => {
  const dom = new JSDOM(readFileSync('frontend/dist/index.html', 'utf8'), {
    url: 'http://localhost/?repo=demo%2Fmissing',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document } = dom.window;
  const requested = [];
  dom.window.fetch = async (path) => {
    requested.push(path);
    if (path.startsWith('/api/repositories/')) {
      return Response.json({ message: 'Repository not found' }, { status: 404 });
    }
    return Response.json({});
  };

  try {
    const asset = document.querySelector('script[type=module]').getAttribute('src');
    dom.window.eval(readFileSync('frontend/dist' + asset, 'utf8'));
    await until(
      () => document.querySelector('[role=alert]')?.textContent === 'Repository not found',
    );
    assert.equal(document.querySelector('h1').textContent, 'demo/missing');
    assert.doesNotMatch(document.body.textContent, /Loading repository|Loading coverage/);
    assert.equal(document.querySelector('#files'), null);
    assert.equal(document.querySelector('#activity'), null);
    assert.ok(
      requested.some((path) => new URL(path, 'http://localhost').pathname.endsWith('/coverage')),
    );
    assert.ok(requested.every((path) => !path.includes('/activity')));
  } finally {
    dom.window.close();
  }
});

test('branch measurements can be retried while the saved line scan is current', async () => {
  const dom = new JSDOM(readFileSync('frontend/dist/index.html', 'utf8'), {
    url: 'http://localhost/?repo=demo%2Flegacy',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document } = dom.window;
  dom.window.matchMedia = () => ({ matches: true });
  const file = { path: 'src/legacy.ts', lines: { covered: 2, total: 2 }, eligible: false };
  const scan = { id: 'first', sha: 'same-default-sha', branch: 'main', files: [file] };
  const summary = { lines: file.lines, files: 1, belowTarget: 0, pending: 0 };
  const job = {
    id: 'backfill',
    stage: 'failed',
    kind: 'scan',
    updatedAt: '2026-11-28T16:00:00.000Z',
    reason: 'Baseline measurement failed. Jest could not start.',
  };
  let state = {
    repository: 'demo/legacy',
    mode: 'github',
    threshold: 80,
    scan,
    summary,
    jobs: [job],
    sync: { phase: 'current', checkedAt: '2026-11-28T16:00:00.000Z' },
  };
  let scanRequests = 0;
  dom.window.fetch = async (path, options) => {
    if (path.endsWith('/scans')) {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { force: true });
      scanRequests++;
      if (scanRequests === 1) {
        state = {
          ...state,
          jobs: [{ ...job, stage: 'scanned', reason: 'Update the runner for branches.' }],
        };
      } else {
        const branches = { covered: 1, total: 2 };
        state = {
          ...state,
          scan: { ...scan, id: 'latest', hasBranchCoverage: true, files: [{ ...file, branches }] },
          summary: { ...summary, branches },
          jobs: [{ ...job, stage: 'scanned', reason: null }],
        };
      }
      return Response.json({ jobId: 'next' }, { status: 202 });
    }
    return dashboardResponse(path, state);
  };
  const button = (label) =>
    [...document.querySelectorAll('button')].find((element) => element.textContent === label);
  try {
    const asset = document.querySelector('script[type=module]').getAttribute('src');
    dom.window.eval(readFileSync('frontend/dist' + asset, 'utf8'));
    await until(() => button('Retry scan'));
    showAllFiles(dom);
    await until(() =>
      document.querySelector('#files tbody').textContent.includes('Lines 100% (2/2)'),
    );
    assert.match(
      document.querySelector('#files tbody').textContent,
      /Lines 100% \(2\/2\)Branches Unmeasured/,
    );
    button('Retry scan').click();
    await until(() => button('Measure branches'));
    button('Measure branches').click();
    await until(() =>
      document.querySelector('#files tbody')?.textContent.includes('Branches 50% (1/2)'),
    );
    assert.equal(scanRequests, 2);
    assert.equal(button('Retry scan'), undefined);
    assert.equal(button('Measure branches'), undefined);
  } finally {
    dom.window.close();
  }
});

test('coverage states render separately and only measured percentages match the numeric filter', async () => {
  const dom = new JSDOM(readFileSync('frontend/dist/index.html', 'utf8'), {
    url: 'http://localhost/?repo=demo%2Fpricing',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document } = dom.window;
  dom.window.matchMedia = () => ({ matches: true });
  const files = [
    { path: 'src/ignored.ts', lines: null, excludedBy: 'Jest coverage rules', eligible: false },
    { path: 'src/unmeasured.ts', lines: null, eligible: false },
    {
      path: 'src/types.ts',
      lines: { covered: 0, total: 0 },
      branches: { covered: 0, total: 0 },
      eligible: false,
    },
    {
      path: 'src/zero.ts',
      lines: { covered: 0, total: 2 },
      branches: { covered: 0, total: 1 },
      eligible: true,
    },
    {
      path: 'src/covered.ts',
      lines: { covered: 2, total: 2 },
      branches: { covered: 1, total: 2 },
      eligible: false,
    },
    { path: 'src/below-target.ts', lines: { covered: 7999, total: 10000 }, eligible: true },
    { path: 'src/at-target.ts', lines: { covered: 8000, total: 10000 }, eligible: false },
    { path: 'src/above-target.ts', lines: { covered: 8001, total: 10000 }, eligible: false },
  ];
  const calls = [];
  dom.window.fetch = async (path) => {
    calls.push(path);
    return dashboardResponse(path, {
      repository: 'demo/pricing',
      mode: 'github',
      threshold: 80,
      scan: { id: 'snapshot', sha: '123456789abc', branch: 'main', files },
      summary: {
        files: 7,
        belowTarget: 2,
        lines: { covered: 24002, total: 30004 },
        branches: { covered: 1, total: 3 },
        pending: 0,
      },
      jobs: [],
    });
  };

  const rows = () => [...document.querySelectorAll('#files tbody tr')];
  async function waitForRows(count) {
    for (let i = 0; i < 100 && rows().length !== count; i++) await delay(40);
    assert.equal(rows().length, count);
  }

  try {
    const asset = document.querySelector('script[type=module]').getAttribute('src');
    dom.window.eval(readFileSync('frontend/dist' + asset, 'utf8'));
    await waitForRows(2);
    assert.ok(
      calls.some(
        (path) => new URL(path, 'http://localhost').searchParams.get('cutoff') === 'target',
      ),
    );
    assert.deepEqual(
      rows().map((row) => row.dataset.path),
      ['src/zero.ts', 'src/below-target.ts'],
    );
    showAllFiles(dom);
    await waitForRows(files.length);
    assert.deepEqual(
      rows().map((row) => row.querySelector('td strong').textContent),
      ['Ignored', 'Unmeasured', 'N/A', '0%', '100%', '79.99%', '80%', '80.01%'],
    );
    const [ignored, unmeasured, empty, zero, covered] = rows();
    assert.match(ignored.textContent, /Jest coverage rules/);
    assert.doesNotMatch(ignored.textContent, /Branches/);
    assert.match(unmeasured.textContent, /Branches Unmeasured/);
    assert.match(empty.textContent, /N\/A/);
    assert.match(empty.textContent, /Branches No branches/);
    assert.match(zero.textContent, /Lines 0% \(0\/2\)/);
    assert.match(zero.textContent, /Branches 0% \(0\/1\)/);
    assert.match(covered.textContent, /Branches 50% \(1\/2\)/);
    assert.equal(ignored.querySelector('.coverage-meter'), null);
    const actions = rows().flatMap((row) => [
      ...row.querySelectorAll('button[aria-label^="Improve "]'),
    ]);
    assert.deepEqual(
      actions.map((button) => button.getAttribute('aria-label')),
      ['Improve src/zero.ts', 'Improve src/below-target.ts'],
    );
    const atTarget = rows().find((row) => row.dataset.path === 'src/at-target.ts');
    assert.match(atTarget.textContent, /80% target met/);
    assert.doesNotMatch(atTarget.textContent, /lines? uncovered/);

    const summary = new Map(
      [...document.querySelectorAll('dl dt')].map((label) => {
        const value = label.parentElement.querySelector('dd').cloneNode(true);
        value.querySelector('[aria-label="Line coverage legend"]')?.remove();
        return [label.textContent, value.textContent.trim()];
      }),
    );
    assert.equal(summary.get('Measured line coverage'), '<80% Lines (24002/30004)');
    assert.equal(summary.get('Measured branch coverage'), '33.3% Branches (1/3)');
    assert.equal(summary.get('Files below 80% target'), '2 of 7 files');

    document.querySelector('dl button').click();
    await waitForRows(2);
    const filter = document.querySelectorAll('#files [role=spinbutton]')[1];
    const setValue = Object.getOwnPropertyDescriptor(
      dom.window.HTMLInputElement.prototype,
      'value',
    ).set;
    filter.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
    );
    await waitForRows(4);
    assert.ok(
      calls.some((path) => new URL(path, 'http://localhost').searchParams.get('cutoff') === '85'),
    );
    document.querySelector('dl button').click();
    await waitForRows(2);
    assert.equal(document.querySelector('dl button').getAttribute('aria-pressed'), 'true');
    assert.match(document.querySelector('dl').textContent, /2 of 7 files/);
    filter.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
    );
    document.querySelector('dl button').click();
    await delay(300);
    assert.equal(filter.getAttribute('aria-valuenow'), '80');
    assert.equal(rows().length, 2);
    const historyLength = dom.window.history.length;
    const search = document.querySelector('input[type=search]');
    setValue.call(search, 'below-target ');
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await waitForRows(1);
    assert.equal(rows()[0].dataset.path, 'src/below-target.ts');
    assert.equal(search.value, 'below-target ');
    assert.equal(new URLSearchParams(dom.window.location.search).get('search'), 'below-target ');
    assert.ok(
      calls.some(
        (path) => new URL(path, 'http://localhost').searchParams.get('search') === 'below-target',
      ),
    );
    setValue.call(search, '');
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await waitForRows(2);
    assert.equal(dom.window.history.length, historyLength);
    const pathSort = [...document.querySelectorAll('th button')].find(
      (element) => element.textContent === 'Source file',
    );
    pathSort.click();
    await until(() => rows()[0].dataset.path === 'src/below-target.ts');
    assert.equal(pathSort.closest('th').getAttribute('aria-sort'), 'ascending');
    assert.equal(new URLSearchParams(dom.window.location.search).get('sort'), 'path-asc');
    dom.window.history.back();
    await until(() => rows()[0].dataset.path === 'src/zero.ts');
    assert.equal(search.value, '');
  } finally {
    dom.window.close();
  }
});

test('verified previews offer another improvement only while lines remain uncovered', async () => {
  const dom = new JSDOM(readFileSync('frontend/dist/index.html', 'utf8'), {
    url: 'http://localhost/?repo=demo%2Fparcel',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document } = dom.window;
  const lines = { covered: 5000, total: 10000 };
  const branches = { covered: 1, total: 4 };
  const files = ['src/full.ts', 'src/partial.ts'].map((path) => ({
    path,
    lines,
    branches,
    eligible: true,
  }));
  dom.window.fetch = async (path) =>
    dashboardResponse(path, {
      repository: 'demo/parcel',
      mode: 'github',
      threshold: 80,
      scan: { id: 'snapshot', sha: '123456789abc', branch: 'main', files },
      jobs: files.map(({ path }, i) => ({
        id: path,
        target: path,
        scanId: 'snapshot',
        kind: 'improvement',
        stage: 'preview ready',
        updatedAt: '2026-11-26T00:00:00Z',
        result: {
          sha: '123456789abc',
          before: lines,
          after: { covered: lines.total - i, total: lines.total },
          beforeBranches: branches,
          afterBranches: { covered: 2, total: 4 },
        },
      })),
    });
  try {
    const asset = document.querySelector('script[type=module]').getAttribute('src');
    dom.window.eval(readFileSync('frontend/dist' + asset, 'utf8'));
    for (let i = 0; i < 100 && !document.querySelector('tbody tr'); i++) await delay(40);
    const [full, partial] = document.querySelectorAll('tbody tr');
    assert.match(full.textContent, /\+5000 lines proposed → 100%/);
    assert.match(full.textContent, /Branches 25% \(1\/4\)/);
    assert.match(
      full.querySelector('[title*="Branches 25% → 50%"]').title,
      /Branches 25% → 50% \(2\/4\)/,
    );
    assert.match(full.textContent, /View test preview/);
    assert.equal(full.querySelector('button[aria-label="Improve src/full.ts"]'), null);
    assert.match(partial.textContent, /\+4999 lines proposed → <100%/);
    assert.equal(
      partial.querySelector('button[aria-label="Improve src/partial.ts"]')?.textContent,
      'Improve',
    );
    await until(() =>
      document.querySelector('#activity').textContent.includes('Branches 25% → 50% (2/4)'),
    );
  } finally {
    dom.window.close();
  }
});

test('dashboard pages files and activity independently and resets a stale file cursor', async () => {
  const dom = new JSDOM(readFileSync('frontend/dist/index.html', 'utf8'), {
    url: 'http://localhost/?repo=demo%2Flarge',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document } = dom.window;
  dom.window.matchMedia = () => ({ matches: true });
  const fileRows = (first, revision) =>
    Array.from({ length: 50 }, (_, index) => ({
      path: `src/${revision}-${first + index}.ts`,
      lines: { covered: 1, total: 2 },
      eligible: true,
    }));
  const activityEntries = (first, count) =>
    Array.from({ length: count }, (_, index) => {
      const sequence = first + index;
      return {
        id: 'job-' + sequence,
        kind: 'improvement',
        stage: 'failed',
        target: 'src/history-' + sequence + '.ts',
        updatedAt: '2026-11-26T00:00:00Z',
        result: null,
      };
    });
  let revision = 'original';
  let filePageError = 0;
  let filePageDelay = 0;
  let activityPageError = 0;
  let rejectedCutoff = false;
  dom.window.fetch = async (path) => {
    const url = new URL(path, 'http://localhost');
    if (url.pathname.endsWith('/coverage')) {
      const requested = url.searchParams.get('after');
      if (rejectedCutoff && url.searchParams.get('cutoff') === '75') {
        return Response.json({ message: 'Filter request failed' }, { status: 400 });
      }
      if (requested && filePageError) {
        if (filePageDelay) await delay(filePageDelay);
        return Response.json({ message: 'File page request failed' }, { status: filePageError });
      }
      const first = requested === revision + '-50' ? 50 : requested === revision + '-100' ? 100 : 0;
      const after = first ? requested : null;
      return Response.json({
        repository: 'demo/large',
        mode: 'github',
        threshold: 80,
        jobs: Array.from({ length: 2 }, (_, i) => ({
          id: 'file-job-' + i,
          kind: 'improvement',
          target: `src/${revision}-${i * 50 + 1}.ts`,
          scanId: revision,
          stage: 'failed',
        })),
        scan: {
          id: revision,
          sha: revision,
          branch: 'main',
          files: fileRows(first, revision),
        },
        filePage: { after, next: first < 100 ? revision + '-' + (first + 50) : null },
        summary: {
          files: 50000,
          belowTarget: 50000,
          lines: { covered: 50000, total: 100000 },
          pending: 0,
        },
      });
    }
    if (url.pathname.endsWith('/activity')) {
      const before = url.searchParams.get('before');
      if (before && activityPageError) {
        return Response.json(
          { message: 'Activity page request failed' },
          { status: activityPageError },
        );
      }
      return Response.json({
        entries: before ? activityEntries(30, 1) : activityEntries(0, 30),
        next: before ? null : 'history-30',
      });
    }
    return Response.json({});
  };
  const button = (label) => document.querySelector(`button[aria-label="${label}"]`);
  const returnToFirst = (label) =>
    [...document.querySelectorAll('button')].find(
      (element) => element.textContent === 'Return to first ' + label + ' page',
    );
  const rows = () => [...document.querySelectorAll('tbody tr')].map((row) => row.dataset.path);
  try {
    const asset = document.querySelector('script[type=module]').getAttribute('src');
    dom.window.eval(readFileSync('frontend/dist' + asset, 'utf8'));
    await until(() => rows()[0] === 'src/original-0.ts' && button('Next activity page'));
    assert.equal(rows().length, 50);
    assert.equal(document.querySelectorAll('#activity li').length, 30);
    assert.equal(document.querySelector('[aria-label="File updates"]').textContent, '');
    rejectedCutoff = true;
    const filter = document.querySelectorAll('#files [role=spinbutton]')[1];
    filter.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    await until(() => returnToFirst('file'));
    assert.equal(rows()[0], 'src/original-0.ts');
    returnToFirst('file').click();
    await until(() => filter.getAttribute('aria-valuenow') === '80' && !returnToFirst('file'));

    activityPageError = 400;
    button('Next activity page').click();
    await until(() => returnToFirst('activity'));
    assert.equal(
      document.querySelector('#activity [role=alert]').textContent,
      'Activity page request failed',
    );
    assert.equal(document.querySelectorAll('#activity li').length, 30);
    returnToFirst('activity').click();
    await until(() => !returnToFirst('activity'));

    activityPageError = 503;
    button('Next activity page').click();
    await until(() =>
      document.body.textContent.includes('Showing the last activity page while retrying.'),
    );
    assert.equal(document.querySelectorAll('#activity li').length, 30);
    assert.match(
      document.querySelector('[aria-label="activity pagination"]').textContent,
      /Page 1/,
    );
    assert.equal(button('Next activity page').getAttribute('aria-disabled'), 'true');
    activityPageError = 0;
    await until(() =>
      document.querySelector('#activity li')?.textContent.includes('src/history-30.ts'),
    );
    filePageError = 400;
    button('Next file page').click();
    await until(() => returnToFirst('file'));
    assert.equal(document.querySelector('[role=alert]').textContent, 'File page request failed');
    assert.equal(rows()[0], 'src/original-0.ts');
    assert.equal(button('Improve src/original-0.ts').getAttribute('aria-disabled'), 'true');
    assert.match(document.querySelector('#activity li').textContent, /src\/history-30.ts/);
    returnToFirst('file').click();
    await until(() => !returnToFirst('file'));

    filePageError = 503;
    filePageDelay = 500;
    button('Next file page').focus();
    button('Next file page').click();
    await until(() => button('Improve src/original-0.ts').getAttribute('aria-disabled') === 'true');
    assert.doesNotMatch(
      document.querySelector('#files tbody').textContent,
      /Loading the requested file page/,
    );
    await until(() => document.body.textContent.includes('Reconnecting to dashboard'));
    assert.equal(rows()[0], 'src/original-0.ts');
    assert.match(document.querySelector('[aria-label="file pagination"]').textContent, /Page 1/);
    assert.equal(button('Next file page').getAttribute('aria-disabled'), 'true');
    assert.equal(button('Improve src/original-0.ts').getAttribute('aria-disabled'), 'true');
    assert.match(document.querySelector('#activity li').textContent, /src\/history-30.ts/);
    filePageError = 0;
    await until(() => rows()[0] === 'src/original-50.ts');
    assert.equal(rows().length, 50);
    assert.equal(document.activeElement, button('Next file page'));
    assert.match(document.querySelector('dl').textContent, /50000 of 50000 files/);
    assert.equal(document.querySelectorAll('#activity li').length, 1);
    assert.equal(rows()[0], 'src/original-50.ts');
    assert.equal(document.querySelector('[aria-label="File updates"]').textContent, '');
    assert.equal(new URLSearchParams(dom.window.location.search).get('after'), 'original-50');
    dom.window.history.back();
    await until(() => rows()[0] === 'src/original-0.ts');
    dom.window.history.forward();
    await until(() => rows()[0] === 'src/original-50.ts');
    const announcements = document.querySelector('[aria-label="File updates"]');
    button('Next file page').click();
    await until(() => rows()[0] === 'src/original-100.ts');
    assert.deepEqual(new URLSearchParams(dom.window.location.search).getAll('after'), [
      'original-100',
    ]);
    assert.match(document.querySelector('[aria-label="file pagination"]').textContent, /Page 3/);
    assert.equal(document.querySelector('[aria-label="File updates"]'), announcements);
    button('Previous file page').click();
    await until(() => rows()[0] === 'src/original-50.ts');
    revision = 'updated';
    await until(() => rows()[0] === 'src/updated-0.ts');
    assert.equal(button('Previous file page').getAttribute('aria-disabled'), 'true');
    assert.equal(new URLSearchParams(dom.window.location.search).has('after'), false);
    assert.equal(document.activeElement, button('Next file page'));
    button('Previous activity page').click();
    await until(() => document.querySelectorAll('#activity li').length === 30);
  } finally {
    dom.window.close();
  }
});

test('built React dashboard sends the selected scan and displays persisted progress and the PR', async () => {
  const html = readFileSync('frontend/dist/index.html', 'utf8');
  const dom = new JSDOM(html, {
    url: 'http://localhost/?repo=demo%2Fparcel',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document } = dom.window;
  const file = { path: 'src/postage.ts', lines: { covered: 4, total: 6 }, eligible: true };
  const state = {
    repository: 'demo/parcel',
    mode: 'github',
    threshold: 80,
    scan: { id: 'snapshot', sha: '123456789abc', branch: 'main', files: [file] },
    jobs: [],
  };
  const calls = [];
  dom.window.fetch = async (path, options) => {
    if (options?.method === 'POST') {
      calls.push([path, JSON.parse(options.body)]);
      state.jobs = [
        {
          id: 'job',
          scanId: 'snapshot',
          kind: 'improvement',
          target: file.path,
          stage: 'verifying',
          updatedAt: new Date().toISOString(),
        },
      ];
      return Response.json({ jobId: 'job' }, { status: 202 });
    }
    return dashboardResponse(path, state);
  };
  try {
    const asset = document.querySelector('script[type=module]').getAttribute('src');
    dom.window.eval(readFileSync('frontend/dist' + asset, 'utf8'));
    const improve = () => document.querySelector('button[aria-label="Improve src/postage.ts"]');
    await until(improve);
    assert.deepEqual(
      [...document.querySelectorAll('nav a')].map((link) => [link.textContent, link.pathname]),
      [['Repositories', '/']],
    );
    assert.match(document.querySelector('tbody').textContent, /66\.7%/);
    improve().click();
    await until(() =>
      document.querySelector('[aria-label="File updates"]').textContent.includes('verifying'),
    );
    assert.deepEqual(calls, [
      ['/api/repositories/demo%2Fparcel/improvements', { scanId: 'snapshot', path: file.path }],
    ]);
    assert.equal(
      document.querySelector('tbody button[aria-disabled="true"]')?.textContent,
      'Verifying',
    );
    Object.assign(state.jobs[0], {
      stage: 'PR opened',
      url: 'https://github.com/demo/parcel/pull/2',
      headSha: 'a'.repeat(40),
      verifiedHeadSha: 'a'.repeat(40),
      baseBranch: 'main',
      verifiedBaseBranch: 'main',
      result: { sha: state.scan.sha, before: file.lines, after: { covered: 6, total: 6 } },
    });
    file.openPullUrl = state.jobs[0].url;
    await until(() => document.querySelector('#activity a'));
    assert.equal(document.querySelector('tbody a').href, state.jobs[0].url);
    assert.match(document.querySelector('#activity').textContent, /Lines 66\.7% → 100% \(6\/6\)/);
    const recordedTime = document.querySelector('#activity time');
    assert.equal(recordedTime.dateTime, state.jobs[0].updatedAt);
    assert.equal(
      recordedTime.title,
      new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(state.jobs[0].updatedAt),
      ),
    );
    assert.match(document.querySelector('tbody').textContent, /66\.7%/);
    assert.doesNotMatch(document.querySelector('tbody').textContent, /projected/);
    assert.equal(document.querySelector('tbody button'), null);
    state.scan.id = 'rescan-of-same-commit';
    await until(
      () => document.querySelector('tbody tr td:first-of-type strong').textContent === '66.7%',
    );
    assert.equal(document.querySelector('tbody a').href, state.jobs[0].url);
    assert.equal(document.querySelector('tbody button'), null);
    file.openPullUrl = null;
    await until(() => !document.querySelector('tbody a'));
    assert.ok(improve());
    assert.equal(document.querySelector('tbody tr td:first-of-type strong').textContent, '66.7%');
    assert.equal(document.querySelector('#activity a').href, state.jobs[0].url);
    assert.deepEqual(calls.length, 1);
  } finally {
    dom.window.close();
  }
});

test('pending coverage follows the verified default commit through staleness and merge', async () => {
  const dom = new JSDOM(readFileSync('frontend/dist/index.html', 'utf8'), {
    url: 'http://localhost/?repo=demo%2Fparcel',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document } = dom.window;
  const baseSha = 'original-base';
  const before = { covered: 4, total: 6 };
  const after = { covered: 5, total: 6 };
  const pull = {
    url: 'https://github.com/demo/parcel/pull/4',
    state: 'open',
    baseSha,
    before,
    after,
    baseBranch: 'main',
    verifiedBaseBranch: 'main',
    headSha: 'verified-head',
    verifiedHeadSha: 'verified-head',
  };
  const target = { path: 'src/postage.ts', lines: before, eligible: true, pull };
  const state = {
    repository: 'demo/parcel',
    mode: 'github',
    threshold: 80,
    jobs: [],
    summary: { files: 2, belowTarget: 2, lines: { covered: 4, total: 8 }, pending: 1 },
    scan: {
      id: 'original',
      sha: baseSha,
      branch: 'main',
      files: [target, { path: 'src/zone.ts', lines: { covered: 0, total: 2 }, eligible: true }],
    },
  };
  dom.window.fetch = async (path) => dashboardResponse(path, state);
  const row = () => document.querySelector('[data-path="src/postage.ts"]');
  function checkMeter(container, measured, combined) {
    const layers = container.querySelector('.coverage-meter');
    assert.ok(
      Math.abs(
        parseFloat(layers.querySelector('[data-layer=measured]').style.width) - 100 * measured,
      ) < 0.01,
    );
    assert.ok(
      Math.abs(
        parseFloat(layers.querySelector('[data-layer=projected]').style.width) - 100 * combined,
      ) < 0.01,
    );
  }
  function checkPending() {
    assert.match(row().textContent, /Lines 66.7% \(4\/6\)/);
    assert.match(row().textContent, /\+1 line proposed/);
    assert.match(document.querySelector('dl').parentElement.textContent, /\+1 line proposed/);
    checkMeter(row(), 4 / 6, 5 / 6);
    checkMeter(document.querySelector('dl'), 4 / 8, 5 / 8);
  }
  try {
    const asset = document.querySelector('script[type=module]').getAttribute('src');
    dom.window.eval(readFileSync('frontend/dist' + asset, 'utf8'));
    await until(row);
    checkPending();

    // An unrelated merge can move main while every measured line count stays the same.
    Object.assign(state.scan, { id: 'advanced', sha: 'different-base' });
    state.summary.pending = 0;
    await until(() => row().textContent.includes('Default branch changed since verification'));
    assert.match(
      row().querySelector('[title*="Verified on original-"]').title,
      /Verified on original- · 5\/6 lines/,
    );
    assert.equal(row().querySelector('a').href, pull.url);
    assert.doesNotMatch(row().textContent, /line proposed/);
    assert.doesNotMatch(
      document.querySelector('dl').parentElement.textContent,
      /\+1 line proposed/,
    );
    checkMeter(row(), 4 / 6, 4 / 6);
    checkMeter(document.querySelector('dl'), 4 / 8, 4 / 8);

    Object.assign(state.scan, { id: 'restored', sha: baseSha });
    pull.state = 'merging';
    state.summary.pending = 1;
    await until(() => row().textContent.includes('Awaiting measured coverage'));
    checkPending();

    showAllFiles(dom);
    Object.assign(state.scan, { id: 'merged', sha: 'merged-commit' });
    Object.assign(target, { lines: after, eligible: false });
    pull.state = 'merged';
    Object.assign(state.summary, { lines: { covered: 5, total: 8 }, belowTarget: 1, pending: 0 });
    await until(
      () =>
        row().textContent.includes('Lines 83.3% (5/6)') && !row().textContent.includes('proposed'),
    );
    assert.match(row().textContent, /History/);
    assert.equal(row().querySelector('a'), null);
    checkMeter(row(), 5 / 6, 5 / 6);
    checkMeter(document.querySelector('dl'), 5 / 8, 5 / 8);
  } finally {
    dom.window.close();
  }
});

test('out-of-order improvement responses keep feedback on the rejected file', async () => {
  const dom = new JSDOM(readFileSync('frontend/dist/index.html', 'utf8'), {
    url: 'http://localhost/?repo=demo%2Fparallel',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document } = dom.window;
  dom.window.matchMedia = () => ({ matches: true });
  const first = 'src/first.ts';
  const second = 'src/second.ts';
  const state = {
    repository: 'demo/parallel',
    mode: 'github',
    threshold: 80,
    jobs: [],
    scan: {
      id: 'snapshot',
      sha: '123456789abc',
      branch: 'main',
      hasBranchCoverage: true,
      files: [first, second].map((path) => ({
        path,
        eligible: true,
        lines: { covered: 1, total: 4 },
      })),
    },
  };
  let releaseFirst;
  let attempts = 0;
  let secondAccepted = false;
  const failure = 'The first file was rejected.';
  dom.window.fetch = async (path, options) => {
    if (
      path.endsWith('/improvements') &&
      JSON.parse(options.body).path === first &&
      ++attempts === 1
    ) {
      await new Promise((resolve) => {
        releaseFirst = resolve;
      });
      return Response.json({ message: failure }, { status: 400 });
    }
    if (path.endsWith('/improvements')) {
      if (JSON.parse(options.body).path === second) secondAccepted = true;
      return Response.json({ jobId: 'queued' }, { status: 202 });
    }
    return dashboardResponse(path, state);
  };
  const row = (path) =>
    [...document.querySelectorAll('tr')].find((element) => element.dataset.path === path);
  const action = (path, label) =>
    row(path)?.querySelector('button[aria-label="' + label + ' ' + path + '"]');
  try {
    const asset = document.querySelector('script[type=module]').getAttribute('src');
    dom.window.eval(readFileSync('frontend/dist' + asset, 'utf8'));
    await until(() => action(first, 'Improve'));
    action(first, 'Improve').click();
    await until(() => releaseFirst && action(first, 'Submitting…'));
    action(second, 'Improve').click();
    await until(() => secondAccepted && action(second, 'Improve'));
    assert.ok(action(first, 'Submitting…'));

    releaseFirst();
    await until(() => row(first)?.querySelector('[role="alert"]')?.textContent === failure);
    assert.equal(row(second).querySelector('[role="alert"]'), null);
    action(first, 'Improve').click();
    await until(() => attempts === 2 && !row(first).querySelector('[role="alert"]'));
  } finally {
    releaseFirst?.();
    dom.window.close();
  }
});

test('dashboard keeps navigation local and discloses bounded job output on demand', async () => {
  const dom = new JSDOM(readFileSync('frontend/dist/index.html', 'utf8'), {
    url: 'http://localhost/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document } = dom.window;
  dom.window.scrollTo = () => {};
  const repository = 'demo/unavailable';
  const job = { id: 'scan-failed', stage: 'failed', kind: 'scan', hasDetail: true };
  const queued = { id: 'scan-queued', stage: 'queued', kind: 'scan' };
  const running = {
    id: 'improvement-active',
    stage: 'verifying',
    kind: 'improvement',
    target: 'src/parcel.ts',
    updatedAt: new Date().toISOString(),
  };
  dom.window.TextEncoder = TextEncoder;
  dom.window.TextDecoder = TextDecoder;
  const firstMarker = '<img src=x> Jest found a failed test';
  let marker = firstMarker;
  const outputReady = Promise.withResolvers();
  const requests = [];
  let listed = true;
  let jobs = [queued, running, job];
  dom.window.fetch = async (path, options) => {
    requests.push([path, options.method]);
    if (path === '/api/repositories') {
      return Response.json(
        listed
          ? [
              {
                id: repository,
                mode: 'github',
                initialScanStage: 'failed',
                initialScanReason: 'Repository is private',
              },
            ]
          : [],
      );
    }
    if (path.startsWith('/api/jobs/scan-failed')) {
      if (marker !== firstMarker) {
        await outputReady.promise;
      }
      return Response.json({ detail: 'A'.repeat(8192) + marker });
    }
    if (path === '/api/jobs/scan-queued' && options.method === 'DELETE') {
      jobs = jobs.map((entry) =>
        entry.id === queued.id ? { ...entry, stage: 'cancelled' } : entry,
      );
      return new Response(null, { status: 204 });
    }
    if (path === '/api/jobs/improvement-active' && options.method === 'DELETE') {
      jobs = jobs.map((entry) =>
        entry.id === running.id ? { ...entry, cancelRequested: true } : entry,
      );
      return new Response(null, { status: 204 });
    }
    if (path === '/api/repositories/demo%2Funavailable' && options.method === 'DELETE') {
      listed = false;
      return new Response(null, { status: 204 });
    }
    if (path.includes('/coverage?'))
      return Response.json({ repository, mode: 'github', threshold: 80, jobs, filePage: {} });
    if (path.includes('/activity?')) return Response.json({ entries: jobs, next: null });
    return Response.json({});
  };
  const button = (label) =>
    [...document.querySelectorAll('button')].find((element) => element.textContent === label);
  try {
    const asset = document.querySelector('script[type=module]').getAttribute('src');
    dom.window.eval(readFileSync('frontend/dist' + asset, 'utf8'));
    await until(() => document.body.textContent.includes('Repository is private'));
    const navigation = document.querySelector('a[href*="?repo="]');
    navigation.dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    await until(
      () =>
        document.querySelector('h1').textContent === repository &&
        document.querySelector('#activity details'),
    );
    assert.equal(dom.window.location.search, '?repo=demo%2Funavailable');
    assert.ok(
      document.activeElement === document.querySelector('h1'),
      'focus moves to the repo heading',
    );
    dom.window.history.back();
    await until(() => document.querySelector('h1').textContent === 'Repositories');
    dom.window.history.forward();
    await until(
      () =>
        document.querySelector('h1').textContent === repository &&
        document.querySelector('#activity details'),
    );
    assert.equal(
      requests.some(([path]) => path === '/api/jobs/scan-failed'),
      false,
    );
    assert.match(document.querySelector('#activity').textContent, /Queue position 1/);
    assert.match(document.querySelector('#activity').textContent, /Step 4 of 5 · \d+ s/);
    document.querySelector('#activity details').open = true;
    await until(() => document.querySelector('#activity pre')?.textContent.endsWith(marker));
    assert.equal(document.querySelector('#activity pre').textContent.length, 8192);
    assert.equal(document.querySelector('#activity img'), null);
    marker = 'Jest found a different failure after retry';
    jobs = jobs.map((entry) =>
      entry.id === job.id ? { ...entry, updatedAt: new Date().toISOString() } : entry,
    );
    await until(() => requests.filter(([path]) => path === '/api/jobs/scan-failed').length > 1);
    await delay(40);
    assert.ok(document.querySelector('#activity pre')?.textContent.endsWith(firstMarker));
    outputReady.resolve();
    await until(() => document.querySelector('#activity pre')?.textContent.endsWith(marker));
    document.querySelector('button[aria-label="Cancel job for repository scan"]').click();
    await until(() => document.querySelector('#activity li').textContent.includes('Cancelled'));
    const runningCancel = document.querySelector(
      'button[aria-label="Cancel job for src/parcel.ts"]',
    );
    runningCancel.click();
    await until(() => runningCancel.textContent === 'Cancellation requested');
    assert.ok(runningCancel.disabled);
    dom.window.HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    document.querySelector('[aria-label="Repository options"]').click();
    await until(() => button('Remove repository'));
    button('Remove repository').click();
    assert.equal(
      requests.some(([path, method]) => path.includes('unavailable') && method === 'DELETE'),
      false,
    );
    await until(() => button('Confirm removal'));
    button('Confirm removal').click();
    await until(() => document.body.textContent.includes('No repositories yet.'));
    assert.equal(dom.window.location.search, '');
    dom.window.history.back();
    await delay(100);
    assert.equal(dom.window.location.search, '');
  } finally {
    outputReady.resolve();
    dom.window.close();
  }
});

test('repository state selects the applicable pause, retry and scan labels', async () => {
  const { createServer } = await import('vite');
  const vite = await createServer({
    root: 'frontend',
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    ssr: { external: ['@tscoverage/contract'] },
    server: { middlewareMode: true, watch: null, ws: false },
  });
  try {
    const { describeRepositoryState } = await vite.ssrLoadModule(
      '/src/views/repository/file-coverage/repository-state.ts',
    );
    const options = {
      reconnecting: false,
      signInRequired: false,
      rejectedPreviousPage: false,
      loadingFiles: false,
    };
    const failed = { kind: 'scan', stage: 'failed', reason: 'Jest failed' };
    const status = {
      mode: 'github',
      jobs: [failed],
      scan: { hasBranchCoverage: true },
      sync: { phase: 'current' },
    };
    const retry = describeRepositoryState(status, options);
    assert.equal(retry.scanAction, 'Retry scan');
    assert.equal(retry.retryReason, 'Jest failed');

    const paused = describeRepositoryState(
      { ...status, sync: { phase: 'pending' } },
      { ...options, signInRequired: true, reconnecting: true },
    );
    assert.equal(paused.improvePaused, 'Waiting for the dashboard to reconnect.');
    assert.equal(paused.scanPaused, paused.improvePaused);
    assert.equal(
      describeRepositoryState({ ...status, jobs: [] }, options).scanAction,
      'Rescan coverage',
    );
    const queued = describeRepositoryState(
      { ...status, jobs: [{ kind: 'scan', stage: 'queued' }] },
      options,
    );
    assert.equal(queued.scanLabel, 'Coverage scan queued');
    assert.equal(queued.scanAction, undefined);
  } finally {
    await vite.close();
  }
});

test('GitHub test previews require a separate publication request', async () => {
  const dom = new JSDOM(readFileSync('frontend/dist/index.html', 'utf8'), {
    url: 'http://localhost/?repo=demo%2Fpreview',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document, HTMLDialogElement } = dom.window;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const path = 'src/parcel.ts';
  const before = { covered: 1, total: 4 };
  const after = { covered: 4, total: 4 };
  const preview = {
    id: 'preview',
    kind: 'improvement',
    stage: 'preview ready',
    scanId: 'scan',
    target: path,
    result: { path, sha: 'baseline', before, after },
  };
  const state = {
    repository: 'demo/preview',
    mode: 'github',
    threshold: 80,
    jobs: [],
    scan: {
      id: 'scan',
      sha: 'baseline',
      branch: 'main',
      files: [{ path, lines: before, eligible: true }],
    },
  };
  const mutations = [];
  dom.window.fetch = async (url, options) => {
    if (options.method === 'POST') {
      mutations.push([url, JSON.parse(options.body)]);
      if (url.endsWith('/improvements')) state.jobs = [preview];
      if (url.endsWith('/publish')) state.jobs = [{ ...preview, stage: 'queued', result: null }];
      return Response.json({ jobId: preview.id }, { status: 202 });
    }
    if (url === '/api/jobs/preview/preview') {
      return Response.json({
        path: 'src/parcel.test.ts',
        content: 'test("parcel", () => expect(parcel()).toBe(4));',
        before: { lines: before },
        after: { lines: after },
      });
    }
    return dashboardResponse(url, state);
  };
  const button = (label) =>
    [...document.querySelectorAll('button')].find((element) => element.textContent === label);
  try {
    const asset = document.querySelector('script[type=module]').getAttribute('src');
    dom.window.eval(readFileSync('frontend/dist' + asset, 'utf8'));
    await until(() => button('Preview'));
    button('Preview').click();
    await until(() =>
      document.querySelector('#files').textContent.includes('lines proposed → 100%'),
    );
    assert.deepEqual(mutations, [
      ['/api/repositories/demo%2Fpreview/improvements', { scanId: 'scan', path, dryRun: true }],
    ]);
    [...document.querySelectorAll('#files button')]
      .find((element) => element.textContent === 'View test preview')
      .click();
    await until(() => button('Publish as pull request'));
    assert.match(
      document.querySelector('dialog[aria-labelledby=preview-title]').textContent,
      /src\/parcel.test.ts/,
    );
    assert.equal(mutations.length, 1);
    const dialog = document.querySelector('dialog[aria-labelledby=preview-title]');
    dialog.getBoundingClientRect = () => ({ left: 10, top: 10, right: 100, bottom: 100 });
    const mouse = (event, x) =>
      new dom.window.MouseEvent(event, { bubbles: true, clientX: x, clientY: x });
    dialog.querySelector('pre').dispatchEvent(mouse('mousedown', 30));
    dialog.dispatchEvent(mouse('mouseup', 0));
    dialog.dispatchEvent(mouse('click', 0));
    await delay(50);
    assert.ok(
      document.querySelector('dialog[aria-labelledby=preview-title]')?.open,
      'Selection drag should leave the dialog open',
    );
    button('Publish as pull request').click();
    await until(
      () =>
        !document.querySelector('dialog[aria-labelledby=preview-title]') &&
        document.querySelector('#activity').textContent.includes('Queued'),
    );
    assert.deepEqual(mutations.at(-1), ['/api/jobs/preview/publish', {}]);
  } finally {
    dom.window.close();
  }
});

test('an idle dashboard slows polling as soon as the event stream opens', async () => {
  const dom = new JSDOM(readFileSync('frontend/dist/index.html', 'utf8'), {
    url: 'http://localhost/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document } = dom.window;
  let stream;
  dom.window.EventSource = class {
    constructor() {
      stream = this;
      dom.window.setTimeout(() => this.onopen?.(), 0);
    }

    close() {}
  };
  let repositoryReads = 0;
  dom.window.fetch = async (path) => {
    if (path === '/api/repositories') {
      repositoryReads++;
      return Response.json([]);
    }
    return Response.json({});
  };
  try {
    const asset = document.querySelector('script[type=module]').getAttribute('src');
    dom.window.eval(readFileSync('frontend/dist' + asset, 'utf8'));
    await until(() => document.body.textContent.includes('No repositories yet.'));
    assert.ok(stream);
    await delay(2100);
    assert.equal(repositoryReads, 1);
    stream.onerror();
    await until(() => repositoryReads > 1);
  } finally {
    dom.window.close();
  }
});

test('the dashboard error boundary logs the exception and its component stack', async () => {
  const dom = new JSDOM(readFileSync('frontend/dist/index.html', 'utf8'), {
    url: 'http://localhost/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { document } = dom.window;
  const cause = new Error('Unexpected dashboard error');
  const entries = [];
  dom.window.console.error = (...args) => entries.push(args);
  dom.window.EventSource = class {
    constructor() {
      throw cause;
    }
  };
  dom.window.fetch = async () => Response.json([]);
  try {
    const asset = document.querySelector('script[type=module]').getAttribute('src');
    dom.window.eval(readFileSync('frontend/dist' + asset, 'utf8'));
    await until(() => document.querySelector('h1')?.textContent === 'The dashboard could not load');
    const logged = entries.find(([message]) => message === 'Dashboard render failed');
    assert.equal(logged?.[1], cause);
    assert.match(logged?.[2], /at /);
  } finally {
    dom.window.close();
  }
});
