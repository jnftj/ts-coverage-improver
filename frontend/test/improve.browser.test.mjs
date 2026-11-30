import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { createWebhookReceiver } from '../../backend/dist/src/presentation/webhook.js';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { CoverageService } from '../../backend/dist/src/application/service.js';
import { Worker } from '../../backend/dist/src/application/worker.js';
import { SqliteStore } from '../../backend/dist/src/infrastructure/sqlite.js';
import { Fixture } from '../../backend/dist/test/fixture.js';
import { Problem } from '../../backend/dist/src/domain/errors.js';
import { DockerRunner } from '../../backend/dist/src/infrastructure/docker.js';
import { RepositoryDirectory } from '../../backend/dist/src/application/repositories.js';
import { RepositoryReconciler } from '../../backend/dist/src/application/reconciliation.js';
import { GitHub } from '../../backend/dist/src/infrastructure/github.js';
import { createApi } from '../../backend/dist/src/presentation/http.js';

function coverageFilter(page) {
  return page
    .getByRole('spinbutton', { name: 'Coverage filter' })
    .and(page.locator('[aria-disabled="false"]'));
}

function colocatedTest(placement) {
  return placement?.target.replace(/\.tsx?$/, `.coverage-${placement.suffix}.test.ts`);
}

test(
  'browser Improve shows progress and opens the verified test from the same file row',
  { timeout: 180000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'coverage-browser-'));
    const store = new SqliteStore(dir);
    const unlock = store.lockWorker();
    const service = new CoverageService('fixture/parcel-rules', 80, 'fixture', store);
    const source = new Fixture(process.cwd());
    // Hold generation at its real port so the browser can reload during a running job.
    const generationStarted = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const generator = {
      async generate(input) {
        generationStarted.resolve();
        await resume.promise;
        return source.generate(input);
      },
    };
    const worker = new Worker(
      { store, repo: service.repo, threshold: service.threshold },
      source,
      new DockerRunner(process.env.REVIEW_RUNNER_IMAGE),
      generator,
      source,
    );
    const app = await createApi(
      new RepositoryDirectory(store, 80, { id: service.repo, mode: 'fixture' }),
      resolve('frontend/dist'),
    );
    let browser;
    t.after(async () => {
      try {
        await browser?.close();
        await app.close();
      } finally {
        unlock();
        store.db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });
    await app.listen(0, '127.0.0.1');
    // Prefer the pinned browser when installed. A local Chrome installation also supports the demo.
    const channel = existsSync(chromium.executablePath()) ? 'chromium' : 'chrome';
    browser = await chromium.launch({ channel });
    const page = await browser.newPage();
    await page.goto(await app.getUrl());
    const add = async (input) => {
      await page.getByLabel('GitHub repository').fill(input);
      await page.getByRole('button', { name: 'Add repository' }).click();
    };
    await add('https://example.com/wrong/host');
    await page
      .getByRole('alert')
      .getByText(/Enter a GitHub repository/)
      .waitFor();
    await add('https://github.com/example/second.git/');
    const other = page.getByRole('link', { name: /example\/second/i });
    await other.waitFor();
    await add('EXAMPLE/Second');
    await page.waitForFunction(() => document.getElementById('repository-url').value === '');
    await page.reload();
    await other.click();
    await page.getByRole('heading', { name: 'example/second' }).waitFor();
    const navigation = page.getByRole('navigation', { name: 'Breadcrumb' });
    assert.deepEqual(await navigation.getByRole('link').allTextContents(), ['Repositories']);
    assert.equal(await navigation.getByRole('link').getAttribute('href'), '/');
    await page.getByRole('heading', { name: 'File coverage' }).waitFor();
    await page.getByRole('heading', { name: 'Job activity' }).waitFor();
    await page.getByRole('status').getByText('Initial scan queued', { exact: true }).waitFor();
    assert.equal(store.activity('example/second', { scope: 'jobs' }).entries.length, 1);
    assert.equal(store.nextRepository().id, 'example/second');
    await page.getByRole('link', { name: 'Repositories', exact: true }).click();
    service.scan();
    await page.getByRole('link', { name: /fixture\/parcel-rules/ }).click();
    await page.getByRole('status').getByText('Initial scan queued', { exact: true }).waitFor();
    await worker.tick();
    await coverageFilter(page).press('End');
    const label = page.getByRole('row').filter({
      has: page.getByRole('rowheader', { name: 'src/label.ts' }),
    });
    await label.getByText('80% target met', { exact: true }).waitFor();
    assert.equal(await label.getByText(/lines? uncovered/).count(), 0);
    assert.equal(await label.getByRole('button').count(), 0);
    const originalScan = store.latestScan(service.repo).id;
    const baseUrl = await app.getUrl();
    const endpoint = baseUrl + '/api/repositories/' + encodeURIComponent(service.repo);
    const targetInput = page.getByRole('spinbutton', { name: 'Target' });
    const saveTarget = async (value) => {
      const previous = Number(await targetInput.getAttribute('aria-valuenow'));
      const direction = value > previous ? 'ArrowUp' : 'ArrowDown';
      for (let i = 0; i < Math.abs(value - previous) / 5; i++) await targetInput.press(direction);
      await page.getByText('Saved', { exact: true }).waitFor();
    };
    for (const invalid of [0, 101, 80.5, '90', null]) {
      const response = await page.request.put(endpoint + '/coverage-target', {
        data: { threshold: invalid },
      });
      assert.equal(response.status(), 400);
    }
    assert.equal(service.status().threshold, 80);
    const otherTab = await browser.newPage();
    await otherTab.goto(page.url());
    await otherTab.getByText('Files below 80% target').waitFor();
    await saveTarget(90);
    await label.getByRole('button', { name: 'Improve src/label.ts', exact: true }).waitFor();
    await otherTab.getByRole('button', { name: 'Improve src/label.ts', exact: true }).waitFor();
    await otherTab.close();
    assert.equal(store.latestScan(service.repo).id, originalScan);
    const otherCoverage = await page.request.get(
      baseUrl + '/api/repositories/example%2Fsecond/coverage',
    );
    assert.equal((await otherCoverage.json()).threshold, 80);
    await page.reload();
    const improveLabel = label.getByRole('button', { name: 'Improve src/label.ts', exact: true });
    await improveLabel.waitFor();
    assert.equal(await targetInput.getAttribute('aria-valuenow'), '90');
    const labelQueued = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/improvements'),
    );
    await improveLabel.click();
    const labelResponse = await labelQueued;
    assert.equal(labelResponse.status(), 202);
    const { jobId: labelJob } = await labelResponse.json();
    await saveTarget(80);
    await worker.tick();
    assert.equal(
      store.get(labelJob).reason,
      'This file already meets the current coverage target.',
    );
    await page.getByRole('button', { name: 'Files below 80% target' }).click();
    await label.waitFor({ state: 'hidden' });
    await coverageFilter(page).press('End');
    await label
      .getByText('This file already meets the current coverage target.', { exact: true })
      .waitFor();
    assert.equal(store.latestScan(service.repo).id, originalScan);
    const rejected = await page.request.post(endpoint + '/improvements', {
      data: { scanId: originalScan, path: 'src/label.ts' },
    });
    assert.equal(rejected.status(), 400);
    const row = page
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: 'src/postage.ts' }) });
    const queued = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/improvements'),
    );
    await row.getByRole('button', { name: 'Improve src/postage.ts', exact: true }).click();
    assert.equal((await queued).status(), 202);
    await row.getByText('Queued', { exact: true }).waitFor({ timeout: 5000 });
    const queuedButton = row.getByRole('button', { name: 'Queued src/postage.ts' });
    assert.ok(await queuedButton.evaluate((button) => button === document.activeElement));
    const running = worker.tick();
    try {
      await Promise.race([
        generationStarted.promise,
        running.then(() => {
          throw Error('Worker finished before reaching test generation');
        }),
      ]);
      await row.getByText('Generating', { exact: true }).waitFor();
      await page.reload();
      await row.getByText('Generating', { exact: true }).waitFor();
      assert.equal(await page.getByRole('status', { name: 'File updates' }).innerText(), '');
    } finally {
      resume.resolve();
      await running;
    }
    const coverage = row.getByRole('cell').first();
    await coverage.getByText('+2 lines proposed → 100%', { exact: true }).waitFor();
    await coverage.getByText('Lines 66.7% (4/6)', { exact: true }).waitFor();
    await page.reload();
    await coverage.getByText('+2 lines proposed → 100%', { exact: true }).waitFor();
    await coverage.getByText('Lines 66.7% (4/6)', { exact: true }).waitFor();
    assert.equal(
      await row.getByRole('button', { name: 'Improve src/postage.ts', exact: true }).count(),
      0,
    );
    const openPreview = row.getByRole('button', { name: 'View test preview' });
    await openPreview.click();
    const preview = page.getByRole('dialog', { name: 'Test preview' });
    await preview.getByText(/expect\(\(\) => postage\(0\)\)\.toThrow/).waitFor();
    await preview.getByText('Lines 66.7% → 100% (6/6)', { exact: true }).waitFor();
    await preview.getByText('Branches 0% → 100% (2/2)', { exact: true }).waitFor();
    await preview.getByRole('button', { name: 'Close' }).click();
    assert.equal(await preview.count(), 0);
    assert.ok(await openPreview.evaluate((button) => button === document.activeElement));
    const filter = coverageFilter(page);
    const paths = page.getByRole('rowheader');
    const allPaths = ['src/zone.ts', 'src/postage.ts', 'src/label.ts'];
    assert.equal(await filter.getAttribute('aria-valuetext'), '100%, all files');
    await filter.press('ArrowDown');
    assert.equal(await filter.getAttribute('aria-valuenow'), '95');
    await page.waitForURL(/cutoff=95/);
    await page.getByRole('rowheader', { name: 'src/label.ts' }).waitFor();
    assert.deepEqual(await paths.allTextContents(), allPaths);
    for (let i = 0; i < 3; i++) await filter.press('ArrowDown');
    assert.equal(await filter.getAttribute('aria-valuenow'), '80');
    await page.getByRole('rowheader', { name: 'src/label.ts' }).waitFor({ state: 'hidden' });
    assert.deepEqual(await paths.allTextContents(), ['src/zone.ts', 'src/postage.ts']);
    await filter.press('Home');
    assert.equal(await filter.getAttribute('aria-valuenow'), '5');
    await page.waitForURL(/cutoff=5/);
    await page.getByRole('rowheader', { name: 'src/postage.ts' }).waitFor({ state: 'hidden' });
    assert.deepEqual(await paths.allTextContents(), ['src/zone.ts']);
    await filter.press('End');
    await page.getByRole('rowheader', { name: 'src/label.ts' }).waitFor();
    assert.equal(await filter.getAttribute('aria-valuetext'), '100%, all files');
    assert.deepEqual(await paths.allTextContents(), allPaths);
    await page.getByRole('link', { name: 'Repositories', exact: true }).click();
    await other.click();
    await page.getByRole('status').getByText('Initial scan queued', { exact: true }).waitFor();
    assert.equal(await page.getByRole('rowheader', { name: 'src/postage.ts' }).count(), 0);
  },
);

test('browser imports, retries and refreshes coverage automatically after GitHub changes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-pr-browser-'));
  const store = new SqliteStore(dir);
  const id = 'demo/parcel';
  const directory = new RepositoryDirectory(store, 80);
  const service = new CoverageService(id, 80, 'github', store);
  const fixture = new Fixture(process.cwd());
  const original = await fixture.head();
  let revision = original;
  const source = { head: async () => revision, checkout: () => fixture.checkout(original.sha) };
  const pr = 'https://github.com/demo/parcel/pull/12';
  const headSha = 'a'.repeat(40);
  let open = true;
  const github = new GitHub(id, 'test-only', async (input) => {
    const url = new URL(input);
    if (url.pathname === '/repos/demo/parcel/pulls/12') {
      return Response.json({
        state: open ? 'open' : 'closed',
        merged: false,
        base: { ref: 'main' },
        head: { sha: headSha },
      });
    }
    assert.equal(url.pathname, '/repos/demo/parcel/pulls');
    assert.equal(url.searchParams.get('state'), 'open');
    return Response.json(
      open
        ? [
            {
              html_url: pr,
              body: '<!-- tscoverage-file: src/postage.ts -->',
              base: { ref: 'main' },
              head: { sha: headSha, ref: 'coverage/job-existing', repo: { full_name: id } },
            },
          ]
        : [],
    );
  });
  let fail = true;
  let measurements = 0;
  const worker = new Worker(
    { store, repo: service.repo, threshold: service.threshold },
    source,
    {
      async measure() {
        measurements++;
        if (fail) throw new Problem('execution', 'Jest could not measure this revision');
        const covered = revision === original ? 4 : 5;
        return {
          files: ['src/postage.ts', 'src/zone.ts'].map((path) => ({
            path,
            lines: { covered, total: 6 },
            branches: { covered: 0, total: 2 },
            uncovered: [3, 6],
          })),
          passed: [],
          hasBranchCoverage: true,
        };
      },
    },
    fixture,
    github,
  );
  let now = Date.now();
  const reconciler = new RepositoryReconciler(
    store,
    () => ({
      head: source.head,
      openPulls: () => github.openPulls(),
      inspectPull: (url) => github.inspectPull(url),
    }),
    { intervalMs: 60000, now: () => now },
  );
  const app = await createApi(directory, resolve('frontend/dist'));
  const secret = 'push-browser-test';
  const receiver = await createWebhookReceiver(directory, secret);
  let browser;
  t.after(async () => {
    await browser?.close();
    await receiver.close();
    await app.close();
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await app.listen(0, '127.0.0.1');
  await receiver.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  browser = await chromium.launch({
    channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
  });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: 'reduce',
  });
  await page.goto(base);
  await page.getByLabel('GitHub repository').fill(id);
  await page.getByRole('button', { name: 'Add repository' }).click();
  const queued = page.getByRole('status').getByText('Initial scan queued', { exact: true });
  await queued.waitFor();
  await page.getByRole('link', { name: new RegExp(id) }).click();
  await queued.waitFor();
  assert.equal(
    await queued.locator('svg').evaluate((icon) => getComputedStyle(icon).animationName),
    'none',
  );
  const scanJobs = () => service.status().jobs.filter((job) => job.kind === 'scan');
  assert.equal(scanJobs().length, 1);
  const retry = page.getByRole('button', { name: 'Retry scan' });
  assert.equal(await retry.count(), 0);
  await worker.tick();
  await page
    .getByRole('alert')
    .getByText(/Jest could not measure/)
    .waitFor();
  await retry.focus();
  await retry.press('Enter');
  await queued.waitFor();
  fail = false;
  await worker.tick();
  const row = page
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: 'src/postage.ts' }) });
  const link = row.getByRole('link', { name: /View pull request #/ });
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), pr);
  assert.equal(await row.getByRole('button').count(), 0);
  await page.getByRole('button', { name: 'Improve src/zone.ts' }).waitFor();
  await coverageFilter(page).press('End');
  const rejected = await fetch(base + '/api/repositories/demo%2Fparcel/improvements', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scanId: service.status().scan.id, path: 'src/postage.ts' }),
  });
  assert.equal(rejected.status, 409);
  assert.match((await rejected.json()).message, /pull\/12/);
  assert.equal(
    await page.getByRole('button', { name: /(?:Scan repository|Retry scan)/ }).count(),
    0,
  );
  assert.equal(scanJobs().length, 2);
  const baseline = service.status().scan.id;
  await reconciler.tick();
  open = false;
  now += 60001;
  await reconciler.tick();
  await row.getByRole('button', { name: 'Improve src/postage.ts' }).waitFor();
  await row.getByText('PR closed', { exact: true }).waitFor();
  assert.equal(await link.count(), 0);
  service.scan();
  await worker.tick();
  assert.equal(measurements, 2);
  assert.equal(service.status().scan.id, baseline);

  revision = { ...original, sha: 'b'.repeat(40) };
  const delivery = randomUUID();
  const send = async (ref, idempotencyKey = delivery) => {
    const body = JSON.stringify({
      ref,
      deleted: false,
      repository: { full_name: id, default_branch: original.branch },
    });
    const response = await fetch((await receiver.getUrl()) + '/webhooks/github', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'push',
        'X-GitHub-Delivery': idempotencyKey,
        'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
      },
      body,
    });
    assert.equal(response.status, 202);
    return response.json();
  };
  assert.deepEqual(await send('refs/heads/feature'), { status: 'ignored' });
  assert.equal(await reconciler.tick(), false);
  assert.deepEqual(await send('refs/heads/' + original.branch), { status: 'checking' });
  assert.deepEqual(await send('refs/heads/' + original.branch), { status: 'ignored' });
  await reconciler.tick();
  await page
    .getByRole('status')
    .getByText(/Catching up with GitHub/)
    .waitFor();
  await row.getByText('Lines 66.7% (4/6)', { exact: true }).waitFor();
  fail = true;
  await worker.tick();
  await page
    .getByRole('status')
    .getByText(/Coverage scan failed/)
    .waitFor();
  await retry.waitFor();
  await row.getByText('Lines 66.7% (4/6)', { exact: true }).waitFor();
  await retry.click();
  await page
    .getByRole('status')
    .getByText(/Catching up with GitHub/)
    .waitFor();
  fail = false;
  await worker.tick();
  await row.getByText('Lines 83.3% (5/6)', { exact: true }).waitFor();
  assert.equal(measurements, 4);
  assert.equal(service.status().scan.sha, revision.sha);
  await send('refs/heads/' + original.branch, randomUUID());
  assert.equal(await reconciler.tick(), true);
  assert.equal(await worker.tick(), false);
  assert.equal(measurements, 4);
});

test('browser hides stale PR coverage and restores it after one Resolve action', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-pr-head-browser-'));
  const store = new SqliteStore(dir);
  const repo = 'demo/parcel';
  const directory = new RepositoryDirectory(store, 80, { id: repo, mode: 'github' });
  const service = directory.service(repo);
  const fixture = new Fixture(process.cwd());
  const base = await fixture.head();
  const target = 'src/postage.ts';
  const pr = `https://github.com/${repo}/pull/12`;
  const verifiedHeadSha = 'a'.repeat(40);
  let headSha = verifiedHeadSha;
  let baseBranch = base.branch;
  let defaultSha = base.sha;
  let publishedJob;
  let previousTest;
  let adaptations = 0;
  const repair = '\n// Adapted to the latest default branch.\n';
  const source = {
    head: async () => ({ ...base, sha: defaultSha }),
    checkout: async (sha) => {
      assert.equal(sha, defaultSha);
      return fixture.checkout(base.sha);
    },
  };
  const github = new GitHub(repo, 'test-only', async (input) => {
    const url = new URL(input);
    switch (url.pathname) {
      case `/repos/${repo}`:
        return Response.json({ default_branch: base.branch });
      case `/repos/${repo}/git/ref/heads/${base.branch}`:
        return Response.json({ object: { sha: defaultSha } });
      case `/repos/${repo}/pulls`:
        assert.equal(url.searchParams.get('state'), 'open');
        return Response.json(
          publishedJob
            ? [
                {
                  html_url: pr,
                  body: `<!-- tscoverage-file: ${target} -->`,
                  base: { ref: baseBranch },
                  head: {
                    ref: `coverage/job-${publishedJob}`,
                    sha: headSha,
                    repo: { full_name: repo },
                  },
                },
              ]
            : [],
        );
      default:
        assert.fail('Unexpected GitHub request ' + url.pathname);
    }
  });
  const worker = new Worker(
    { store, repo: service.repo, threshold: service.threshold },
    source,
    {
      async measure(tree, placement) {
        const passed = [...tree.keys()].filter((path) => path.includes('.coverage-'));
        if (
          defaultSha !== base.sha &&
          passed.some((path) => tree.get(path).toString() === previousTest)
        )
          throw new Problem(
            'candidate',
            'The old test assertion fails on the latest default branch.',
          );
        const lines = { covered: passed.length ? 6 : 4, total: 6 };
        return {
          files: [{ path: target, lines, uncovered: passed.length ? [] : [3, 6] }],
          passed,
          testDestination: colocatedTest(placement),
        };
      },
    },
    {
      async generate(input) {
        const generated = await fixture.generate(input);
        if (input.previousTest === undefined) return generated;
        assert.equal(input.previousTest, previousTest);
        adaptations++;
        return generated + repair;
      },
    },
    {
      openPulls: () => github.openPulls(),
      async publish(job, artifact, saveVerifiedHead) {
        saveVerifiedHead(verifiedHeadSha);
        publishedJob = job.id;
        previousTest = artifact.content;
        return { url: pr, headSha, baseBranch, state: 'open' };
      },
      async resolutionSource(url, branch, path) {
        assert.equal(url, pr);
        assert.equal(branch, base.branch);
        assert.equal(path, service.job(publishedJob).artifact.path);
        return { headSha, content: Buffer.from(previousTest) };
      },
      async publishResolution(job, artifact, saveVerifiedHead) {
        assert.equal(job.url, pr);
        assert.equal(artifact.sha, defaultSha);
        assert.equal(artifact.resolution.headSha, headSha);
        assert.equal(artifact.content, previousTest + repair);
        headSha = 'c'.repeat(40);
        saveVerifiedHead(headSha);
        return { url: pr, headSha, baseBranch, state: 'open' };
      },
    },
  );
  const api = await createApi(directory, resolve('frontend/dist'));
  let browser;
  t.after(async () => {
    await browser?.close();
    await api.close();
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  service.scan();
  await worker.tick();
  const scanId = service.status().scan.id;
  const job = service.improve(scanId, target);
  await worker.tick();
  assert.equal(service.job(job.id).stage, 'PR opened', service.job(job.id).reason);
  await api.listen(0, '127.0.0.1');
  browser = await chromium.launch({
    channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
  });
  const page = await browser.newPage();
  await page.goto((await api.getUrl()) + '/?repo=' + encodeURIComponent(repo));
  const row = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: target }) });
  const link = row.getByRole('link', { name: /View pull request #/ });
  const pending = page.getByText('+2 lines proposed', { exact: true });
  const projected = row.getByText('+2 lines proposed → 100%', { exact: true });
  const width = (meter, layer) =>
    meter.locator(`[data-layer=${layer}]`).evaluate((el) => el.style.width);
  const measuredLines = page.locator('dl > div').filter({ hasText: 'Measured line coverage' });
  const meters = [row, measuredLines];
  async function checkProjection() {
    await pending.waitFor();
    await projected.waitFor();
    assert.equal(await link.getAttribute('href'), pr);
    for (const meter of meters) {
      assert.equal(await width(meter, 'projected'), '100%');
      const track = meter.locator('.coverage-meter');
      await track.scrollIntoViewIfNeeded();
      const painted = await track.evaluate(async (el) => {
        const measured = el.querySelector('[data-layer=measured]');
        const projected = el.querySelector('[data-layer=projected]');
        await Promise.all(
          el.getAnimations({ subtree: true }).map((animation) => animation.finished),
        );
        const rect = el.getBoundingClientRect();
        const hit = (fraction) =>
          document.elementFromPoint(rect.left + fraction * rect.width, rect.top + rect.height / 2)
            ?.dataset.layer;
        return {
          measured: hit(0.3),
          pending: hit(0.9),
          distinct:
            getComputedStyle(measured).backgroundColor !==
            getComputedStyle(projected).backgroundColor,
          pendingVisible: getComputedStyle(projected).backgroundColor !== 'rgba(0, 0, 0, 0)',
        };
      });
      assert.deepEqual(painted, {
        measured: 'measured',
        pending: 'projected',
        distinct: true,
        pendingVisible: true,
      });
    }
  }
  async function checkHistorical(notice, originalRevision) {
    await row.getByText(notice, { exact: true }).waitFor();
    assert.ok(
      (await page.getByRole('status', { name: 'File updates' }).innerText()).includes(notice),
    );
    await row.getByTitle(new RegExp('Previously verified on ' + originalRevision)).waitFor();
    await row.getByText('Lines 66.7% (4/6)', { exact: true }).waitFor();
    await page
      .locator('#activity')
      .getByText(/Lines 66.7% → 100% \(6\/6\)/)
      .waitFor();
    assert.equal(await link.getAttribute('href'), pr);
    assert.equal(await row.getByRole('button', { name: /^Improve/ }).count(), 0);
    assert.equal(await projected.count(), 0);
    assert.equal(await pending.count(), 0);
    for (const meter of meters) {
      assert.equal(await width(meter, 'projected'), await width(meter, 'measured'));
    }
  }
  let now = Date.now();
  const intervalMs = 1000;
  const reconciler = new RepositoryReconciler(store, () => github, { intervalMs, now: () => now });
  async function reconcile() {
    assert.equal(await reconciler.tick(), true);
    now += intervalMs;
    const status = service.status();
    assert.equal(status.sync.phase, 'current', status.sync.reason);
    assert.equal(status.scan.id, scanId);
    assert.equal(status.scan.sha, base.sha);
  }

  await checkProjection();
  baseBranch = 'release';
  await reconcile();
  const baseRevision = base.sha.slice(0, 9);
  await checkHistorical('PR retargeted to release', base.branch + ' at ' + baseRevision);
  assert.equal(
    await row.getByRole('button', { name: 'Resolve ' + target, exact: true }).count(),
    0,
  );
  baseBranch = base.branch;
  await reconcile();
  await checkProjection();
  assert.equal(await row.getByText('PR retargeted to release', { exact: true }).count(), 0);
  headSha = 'b'.repeat(40);
  await reconcile();
  await checkHistorical('PR head changed since verification', baseRevision);

  defaultSha = 'd'.repeat(40);
  assert.equal(await reconciler.tick(), true);
  assert.equal(await worker.tick(), true);
  const currentScan = service.status().scan;
  assert.equal(currentScan.sha, defaultSha);
  assert.notEqual(currentScan.id, scanId);
  const second = await browser.newPage();
  await second.goto((await api.getUrl()) + '/?repo=' + encodeURIComponent(repo));
  const resolveButton = page.getByRole('button', { name: 'Resolve ' + target, exact: true });
  const secondResolve = second.getByRole('button', { name: 'Resolve ' + target, exact: true });
  await secondResolve.waitFor();
  await page.getByText(defaultSha.slice(0, 9), { exact: true }).waitFor();
  const submitted = page.waitForResponse((response) => response.url().endsWith('/resolutions'));
  await resolveButton.click();
  const accepted = await submitted;
  assert.equal(accepted.status(), 202, await accepted.text());
  await second.getByRole('button', { name: 'Queued ' + target, exact: true }).waitFor();
  const endpoint =
    (await api.getUrl()) + '/api/repositories/' + encodeURIComponent(repo) + '/resolutions';
  const duplicate = await second.request.post(endpoint, {
    headers: { Origin: await api.getUrl() },
    data: { scanId: currentScan.id, path: target, url: pr },
  });
  assert.equal(duplicate.status(), 409);
  const resolution = service.status().jobs.find((job) => job.kind === 'resolution');
  assert.equal(resolution.stage, 'queued');
  assert.ok(JSON.stringify(await duplicate.json()).includes(resolution.id));
  assert.equal(await worker.tick(), true);
  assert.equal(service.job(resolution.id).stage, 'PR updated', service.job(resolution.id).reason);
  assert.equal(adaptations, 1);
  await checkProjection();
  await second.getByText('+2 lines proposed → 100%', { exact: true }).waitFor();
  await second
    .locator('#activity')
    .getByText(/PR updated/)
    .waitFor();
  assert.equal(await resolveButton.count(), 0);
});

test(
  'a signed merge updates measured coverage in the open browser without a manual scan',
  { timeout: 180000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'coverage-merge-browser-'));
    const store = new SqliteStore(dir);
    const directory = new RepositoryDirectory(store, 80, { id: 'demo/parcel', mode: 'github' });
    const service = directory.service('demo/parcel');
    const fixture = new Fixture(process.cwd());
    const original = await fixture.head();
    const target = 'src/postage.ts';
    const other = 'src/zone.ts';
    const pulls = [];
    let merged;
    const source = {
      async head() {
        return merged ? { branch: 'main', sha: 'merged-revision' } : original;
      },
      async checkout(sha) {
        const tree = await fixture.checkout(original.sha);
        if (sha === 'merged-revision') {
          tree.set(merged.artifact.path, Buffer.from(merged.artifact.content));
          // Same baseline counts, different behavior from the open zone PR's verified base.
          tree.set(other, Buffer.from(tree.get(other).toString().replace("'GB'", "'FR'")));
        }
        return tree;
      },
    };
    const generation = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const worker = new Worker(
      { store, repo: service.repo, threshold: service.threshold },
      source,
      new DockerRunner(process.env.REVIEW_RUNNER_IMAGE),
      {
        async generate(input) {
          if (input.path === target) {
            generation.resolve();
            await resume.promise;
          }
          return fixture.generate(input);
        },
      },
      {
        openPulls: async () => pulls.filter((pull) => pull !== merged),
        async publish(job, artifact, saveVerifiedHead) {
          const url = 'https://github.com/demo/parcel/pull/' + (10 + pulls.length);
          const headSha = String(10 + pulls.length).padStart(40, '0');
          const publication = { url, headSha, baseBranch: artifact.branch, state: 'open' };
          saveVerifiedHead(headSha);
          pulls.push({ jobId: job.id, target: job.target, artifact, ...publication });
          return publication;
        },
      },
    );
    const api = await createApi(directory, resolve('frontend/dist'));
    const secret = 'browser-hook-test';
    const receiver = await createWebhookReceiver(directory, secret);
    let browser;
    t.after(async () => {
      await browser?.close();
      await receiver.close();
      await api.close();
      store.db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    await api.listen(0, '127.0.0.1');
    await receiver.listen(0, '127.0.0.1');
    service.scan();
    await worker.tick();
    browser = await chromium.launch({
      channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
    });
    const page = await browser.newPage();
    await page.goto((await api.getUrl()) + '/?repo=demo%2Fparcel');
    await coverageFilter(page).press('End');
    const sorted = page.waitForResponse(
      (response) => new URL(response.url()).searchParams.get('sort') === 'path-asc',
    );
    await page.getByRole('button', { name: 'Source file' }).click();
    await sorted;
    const row = page
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: target }) });
    await row.getByText('Lines 66.7% (4/6)', { exact: true }).waitFor();
    const secondRow = page
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: other }) });
    await row.getByRole('button', { name: 'Improve ' + target }).click();
    await row.getByText('Queued', { exact: true }).waitFor();
    const firstRun = worker.tick();
    try {
      await Promise.race([
        generation.promise,
        firstRun.then(() => {
          throw Error('Generation did not start');
        }),
      ]);
      await row.getByText('Generating', { exact: true }).waitFor();
      await secondRow.getByRole('button', { name: 'Improve ' + other }).click();
      await secondRow.getByText('Queued', { exact: true }).waitFor();
      await secondRow.getByTitle('Waiting for postage.ts', { exact: true }).waitFor();
    } finally {
      resume.resolve();
      await firstRun;
    }
    await row.getByRole('link', { name: /View pull request #/ }).waitFor();
    await row.getByText('+2 lines proposed → 100%').waitFor();
    await worker.tick();
    await secondRow.getByRole('link', { name: /View pull request #/ }).waitFor();
    await page.getByText('+4 lines proposed', { exact: true }).waitFor();
    merged = pulls[0];
    const body = JSON.stringify({
      action: 'closed',
      number: 10,
      pull_request: { merged: true, base: { ref: 'main' }, head: { sha: merged.headSha } },
      repository: { full_name: 'demo/parcel', default_branch: 'main' },
    });
    const response = await fetch((await receiver.getUrl()) + '/webhooks/github', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'pull_request',
        'X-GitHub-Delivery': randomUUID(),
        'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
      },
      body,
    });
    assert.equal(response.status, 202);
    const { jobId } = await response.json();
    await row.getByRole('link', { name: /View pull request #/ }).waitFor();
    await row.getByText('Awaiting measured coverage', { exact: true }).waitFor();
    await row.getByText('+2 lines proposed → 100%').waitFor();
    const meter = row.locator('.coverage-meter');
    const measured = meter.locator('[data-layer=measured]');
    assert.equal(
      await meter.locator('[data-layer=projected]').evaluate((el) => el.style.width),
      '100%',
    );
    assert.equal(await measured.evaluate((el) => parseFloat(el.style.width).toFixed(1)), '66.7');
    await measured.evaluate((el) => {
      window.mergedSweep = new Promise((resolve) =>
        el.addEventListener(
          'transitionrun',
          (event) => {
            // Sample in the middle of the actual CSS transition to avoid timing-sensitive sleeps.
            const transition = el
              .getAnimations()
              .find((animation) => animation.transitionProperty === 'width');
            transition.pause();
            transition.currentTime = transition.effect.getTiming().duration / 2;
            const track = el.parentElement;
            resolve({
              property: event.propertyName,
              combined:
                track.querySelector('[data-layer=projected]').getBoundingClientRect().width /
                track.clientWidth,
              measured: el.getBoundingClientRect().width / track.clientWidth,
            });
            transition.play();
          },
          { once: true },
        ),
      );
    });
    await worker.tick();
    assert.equal(service.job(jobId).stage, 'scanned', service.job(jobId).reason);
    await row.getByText('Lines 100% (6/6)', { exact: true }).waitFor();
    const mergedActivity = page.locator('#activity li').filter({ hasText: target });
    await mergedActivity.getByText(/Lines 66.7% → 100% \(6\/6\)/).waitFor();
    const sweep = await page.evaluate(() =>
      Promise.race([
        window.mergedSweep,
        new Promise((_, reject) =>
          setTimeout(() => reject(Error('Coverage fill did not animate')), 6000),
        ),
      ]),
    );
    assert.equal(sweep.property, 'width');
    assert.ok(Math.abs(sweep.combined - 1) < 0.01);
    assert.ok(sweep.measured > 4 / 6 && sweep.measured < 1);
    assert.equal(await measured.evaluate((el) => el.style.width), '100%');
    await secondRow
      .getByText('Default branch changed since verification', { exact: true })
      .waitFor();
    await secondRow.getByTitle(new RegExp('Verified on ' + original.sha.slice(0, 9))).waitFor();
    await secondRow.getByRole('link', { name: /View pull request #/ }).waitFor();
    assert.equal(await secondRow.getByText(/lines proposed/).count(), 0);
    assert.equal(await page.getByText('+2 lines proposed', { exact: true }).count(), 0);
    assert.equal(
      await page
        .locator('dl [data-layer=projected]')
        .first()
        .evaluate((el) => el.style.width),
      await page
        .locator('dl [data-layer=measured]')
        .first()
        .evaluate((el) => el.style.width),
    );
    assert.equal(await row.getByText('Awaiting measured coverage', { exact: true }).count(), 0);
    assert.equal(await row.getByRole('link', { name: /View pull request #/ }).count(), 0);
    await row.getByRole('button', { name: 'History for ' + target }).waitFor();
    assert.equal(await row.getByRole('button', { name: /Improve/ }).count(), 0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await measured.evaluate((el) => getComputedStyle(el).transitionDuration), '0s');
    assert.equal(service.status().scan.sha, 'merged-revision');
  },
);

test('post-merge file actions use the new measured coverage and latest scan', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-merge-outcomes-browser-'));
  const store = new SqliteStore(dir);
  const repo = 'demo/parcel';
  const directory = new RepositoryDirectory(store, 80, { id: repo, mode: 'github' });
  const service = directory.service(repo);
  const target = 'src/postage.ts';
  const atTarget = 'src/zone.ts';
  const complete = 'src/label.ts';
  const unmeasured = 'src/unmeasured.ts';
  const ignored = 'src/ignored.ts';
  const measured = [
    [target, 7],
    [atTarget, 8],
    [complete, 10],
  ];
  const openPulls = [];
  let pullNumber = 12;
  let merged = false;
  let repeatMerged = false;
  const worker = new Worker(
    { store, repo: service.repo, threshold: service.threshold },
    {
      async head() {
        return {
          sha: repeatMerged
            ? 'second-merged-revision'
            : merged
              ? 'merged-revision'
              : 'original-revision',
          branch: 'main',
        };
      },
      async checkout() {
        return new Map(
          [...measured.map(([path]) => path), unmeasured, ignored].map((path) => [
            path,
            Buffer.from('export const value = 1;'),
          ]),
        );
      },
    },
    {
      async measure(tree, placement) {
        const passed = [...tree.keys()].filter((path) => path.endsWith('.test.ts'));
        const files = measured.map(([path, after]) => {
          const candidate = passed.some((testPath) =>
            testPath.startsWith(path.replace(/\.ts$/, '.coverage-')),
          );
          const covered = merged
            ? after + Number(candidate) + Number(path === target && repeatMerged)
            : candidate
              ? after
              : 6;
          return {
            path,
            lines: { covered, total: 10 },
            uncovered: Array.from({ length: 10 - covered }, (_, index) => covered + index + 1),
          };
        });
        files.push(
          { path: unmeasured, lines: null, uncovered: [] },
          { path: ignored, lines: null, uncovered: [], excludedBy: 'Jest coverage rules' },
        );
        return { files, passed, testDestination: colocatedTest(placement) };
      },
    },
    {
      async generate() {
        return "test('value', () => expect(1).toBe(1));";
      },
    },
    {
      async openPulls() {
        return openPulls;
      },
      async publish(job, artifact, saveVerifiedHead) {
        const headSha = String(pullNumber).padStart(40, '0');
        const url = `https://github.com/${repo}/pull/${pullNumber++}`;
        const publication = { url, headSha, baseBranch: artifact.branch, state: 'open' };
        saveVerifiedHead(headSha);
        openPulls.push({ jobId: job.id, target: job.target, ...publication });
        return publication;
      },
    },
  );
  const api = await createApi(directory, resolve('frontend/dist'));
  let browser;
  t.after(async () => {
    await browser?.close();
    await api.close();
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await api.listen(0, '127.0.0.1');
  const base = await api.getUrl();
  service.scan();
  await worker.tick();
  const originalScan = service.status().scan.id;
  for (const [path] of measured) {
    const job = service.improve(originalScan, path);
    await worker.tick();
    assert.equal(service.job(job.id).stage, 'PR opened', service.job(job.id).reason);
  }
  browser = await chromium.launch({
    channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
  });
  const page = await browser.newPage();
  await page.goto(base + '/?repo=' + encodeURIComponent(repo));
  const row = (path) =>
    page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: path, exact: true }) });
  const targetRow = row(target);
  const open = targetRow.getByRole('link', { name: /View pull request #/ });
  const improvements = base + '/api/repositories/' + encodeURIComponent(repo) + '/improvements';
  async function assertDuplicateRejected(scanId, reason) {
    const response = await page.request.post(improvements, {
      data: { scanId, path: target },
    });
    assert.equal(response.status(), 409);
    assert.match((await response.json()).message, reason);
  }
  await open.waitFor();
  assert.equal(await targetRow.getByRole('button').count(), 0);
  await assertDuplicateRejected(originalScan, /already open/);

  merged = true;
  let refresh;
  for (const { url, headSha, baseBranch } of openPulls.splice(0)) {
    refresh = store.receivePullClosure(
      repo,
      randomUUID(),
      url,
      true,
      undefined,
      headSha,
      baseBranch,
    );
  }
  const mergedLink = row(complete).getByRole('link', { name: /View pull request #/ });
  await mergedLink.waitFor();
  const mergedUrl = service.status().scan.files.find((file) => file.path === complete).pull.url;
  assert.equal(await mergedLink.getAttribute('href'), mergedUrl);
  await row(complete).getByText('Awaiting measured coverage', { exact: true }).waitFor();
  await page.reload();
  await targetRow.getByText('Awaiting measured coverage', { exact: true }).waitFor();
  assert.equal(await targetRow.getByRole('button').count(), 0);
  await assertDuplicateRejected(originalScan, /wait for the new coverage scan/i);

  await worker.tick();
  assert.equal(service.job(refresh).stage, 'scanned');
  const currentScan = service.status().scan.id;
  assert.notEqual(currentScan, originalScan);
  await coverageFilter(page).press('End');
  await targetRow.getByText('Lines 70% (7/10)', { exact: true }).waitFor();
  assert.equal(await targetRow.getByText(/lines? uncovered/).count(), 0);
  await row(atTarget).getByText('80% target met', { exact: true }).waitFor();
  assert.equal(
    await row(atTarget)
      .getByText(/lines? uncovered/)
      .count(),
    0,
  );
  await row(complete).getByText('Lines 100% (10/10)', { exact: true }).waitFor();
  assert.equal(await mergedLink.count(), 0);
  await page.reload();
  await row(complete).getByText('Lines 100% (10/10)', { exact: true }).waitFor();
  assert.equal(await row(complete).getByText('All lines executed', { exact: true }).count(), 0);
  assert.equal(await mergedLink.count(), 0);
  assert.equal(
    await row(complete).getByText('Awaiting measured coverage', { exact: true }).count(),
    0,
  );
  const activity = page.locator('#activity');
  for (const [path] of measured) {
    await row(path)
      .getByRole('button', { name: 'History for ' + path })
      .waitFor();
    const history = activity.locator('li').filter({ hasText: path });
    const mergedStatus = history.getByRole('img', { name: 'PR merged', exact: true });
    await mergedStatus.waitFor();
    assert.equal(await mergedStatus.getAttribute('title'), 'PR merged');
    assert.equal(await mergedStatus.locator('svg.lucide-git-merge').count(), 1);
    assert.ok(await mergedStatus.evaluate((badge) => badge.matches('.text-merged')));
  }
  assert.equal(
    await row(atTarget)
      .getByRole('button', { name: /Improve/ })
      .count(),
    0,
  );
  assert.equal(
    await row(complete)
      .getByRole('button', { name: /Improve/ })
      .count(),
    0,
  );
  for (const [path, label] of [
    [unmeasured, 'Lines Unmeasured'],
    [ignored, 'Ignored'],
  ]) {
    await row(path).getByText(label, { exact: true }).waitFor();
    assert.equal(
      await row(path)
        .getByText(/target met/)
        .count(),
      0,
    );
    assert.equal(await row(path).getByRole('button').count(), 0);
  }

  const improve = targetRow.getByRole('button', { name: 'Improve ' + target, exact: true });
  const openHistory = async (path) => {
    const button = row(path).getByRole('button', { name: 'History for ' + path });
    assert.deepEqual(
      await button.evaluate((element) => {
        const { gap, fontSize, fontWeight } = window.getComputedStyle(element);
        return { gap, fontSize, fontWeight };
      }),
      { gap: '4px', fontSize: '12px', fontWeight: '500' },
    );
    await button.click();
  };
  await openHistory(complete);
  const historyHeader = activity.getByRole('heading', { name: 'Job activity' });
  assert.equal(await historyHeader.evaluate((el) => el === document.activeElement), true);
  assert.equal(
    await activity.getByRole('button', { name: 'Pull requests' }).getAttribute('aria-pressed'),
    'true',
  );
  await activity.locator('li a').waitFor();
  assert.deepEqual(
    await activity.locator('li a').evaluateAll((links) => links.map((link) => link.href)),
    [mergedUrl],
  );
  await openHistory(target);
  await activity
    .locator('li')
    .getByText(/Lines 60% → 70% \(7\/10\)/)
    .waitFor();
  const firstTargetUrl = await activity.locator('li a').getAttribute('href');
  assert.equal(await improve.innerText(), 'Improve');
  const enqueued = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().endsWith('/improvements'),
  );
  await improve.click();
  const response = await enqueued;
  assert.equal(response.status(), 202);
  assert.deepEqual(response.request().postDataJSON(), { scanId: currentScan, path: target });
  await targetRow.getByText('Queued', { exact: true }).waitFor();
  await worker.tick();
  await open.waitFor();
  const reopened = await browser.newPage();
  await reopened.goto(base + '/?repo=' + encodeURIComponent(repo));
  await reopened.getByRole('button', { name: 'History for ' + target }).click();
  await reopened.locator('#activity').getByRole('img', { name: 'PR open', exact: true }).waitFor();
  assert.equal(await reopened.locator('#activity').locator('li a').count(), 2);
  await reopened.close();
  await assertDuplicateRejected(currentScan, /already open/);

  const [repeated] = openPulls.splice(0);
  await activity.getByRole('img', { name: 'PR open', exact: true }).waitFor();
  assert.deepEqual(
    await activity.locator('li a').evaluateAll((links) => links.map((link) => link.href)),
    [repeated.url, firstTargetUrl],
  );
  repeatMerged = true;
  store.receivePullClosure(
    repo,
    randomUUID(),
    repeated.url,
    true,
    undefined,
    repeated.headSha,
    repeated.baseBranch,
  );
  await worker.tick();
  await targetRow.getByText('Lines 80% (8/10)', { exact: true }).waitFor();
  await activity
    .locator('li')
    .getByText(/Lines 70% → 80% \(8\/10\)/)
    .waitFor();
  assert.equal(await activity.getByRole('img', { name: 'PR merged', exact: true }).count(), 2);
  await activity.getByRole('button', { name: 'Clear file filter' }).click();
  await activity
    .locator('li')
    .getByText(/Lines 60% → 100% \(10\/10\)/)
    .waitFor();
});
