import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { RepositoryDirectory } from '../../backend/dist/src/application/repositories.js';
import { Worker } from '../../backend/dist/src/application/worker.js';
import { Problem } from '../../backend/dist/src/domain/errors.js';
import { dashboardChanges } from '../../backend/dist/src/infrastructure/dashboard-changes.js';
import { SqliteStore } from '../../backend/dist/src/infrastructure/sqlite.js';
import { DashboardEvents } from '../../backend/dist/src/presentation/dashboard-events.js';
import { createApi } from '../../backend/dist/src/presentation/http.js';

const repo = 'demo/shared-queue';
const snapshot = { id: 'baseline', sha: 'base-commit', branch: 'main' };
const first = 'src/first.ts';
const second = 'src/second.ts';
const third = 'src/third.ts';
const collisionMessage = (path) => 'An improvement is already in progress for ' + path + '.';

function fileRow(page, path) {
  return page
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: path, exact: true }) });
}

function improve(page, path) {
  return fileRow(page, path).getByRole('button', { name: 'Improve ' + path, exact: true });
}

async function clickImprove(page, path) {
  const response = page.waitForResponse(
    (result) => result.url().endsWith('/improvements') && result.request().method() === 'POST',
  );
  await improve(page, path).click();
  return response;
}

async function seeStage(page, path, stage) {
  const button = fileRow(page, path).getByRole('button', { name: stage + ' ' + path, exact: true });
  await button.waitFor();
  assert.equal(await button.getAttribute('aria-disabled'), 'true');
  assert.equal(await improve(page, path).count(), 0);
}

async function openQueue(t, paths) {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-browser-queue-'));
  const store = new SqliteStore(dir);
  const directory = new RepositoryDirectory(store, 80, { id: repo, mode: 'github' });
  const scan = store.claim(repo);
  store.update(scan, 'measuring');
  const files = paths.map((path) => ({ path, lines: { covered: 1, total: 2 }, uncovered: [2] }));
  store.finishScan(scan, { ...snapshot, repo, files, measuredAt: scan.createdAt });

  const events = new DashboardEvents(dashboardChanges(dir));
  const app = await createApi(directory, resolve('frontend/dist'), undefined, undefined, events);
  let browser;
  t.after(async () => {
    await browser?.close();
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  await app.listen(0, '127.0.0.1');
  browser = await chromium.launch({
    channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
  });
  const url = (await app.getUrl()) + '/?repo=' + encodeURIComponent(repo);
  const pages = await Promise.all(
    Array.from({ length: 2 }, async () => {
      const page = await browser.newPage();
      page.setDefaultTimeout(8000);
      await page.goto(url);
      await Promise.all(paths.map((path) => improve(page, path).waitFor()));
      return page;
    }),
  );
  return { pages, store, service: directory.service(repo) };
}

async function pauseCoverage(pages, release) {
  await Promise.all(
    pages.map((page) =>
      page.route(/\/coverage\?/, async (route) => {
        await release.promise;
        await route.continue();
      }),
    ),
  );
}

test(
  'two windows show a busy repository queue, collision feedback and a failed job',
  { timeout: 40000 },
  async (t) => {
    const { pages, store, service } = await openQueue(t, [first, second, third]);
    const [one, two] = pages;
    const allowFailure = Promise.withResolvers();
    const allowReads = Promise.withResolvers();
    const allowPosts = Promise.withResolvers();
    const failure = 'The full Jest suite failed or timed out';
    const detail = 'Jest found a failed assertion in parcel.test.ts.';
    const worker = new Worker(
      { repo, store, threshold: service.threshold },
      {
        head: async () => snapshot,
        checkout: async () => new Map([[first, Buffer.from('export const first = 1;')]]),
      },
      {
        async measure() {
          await allowFailure.promise;
          throw new Problem('execution', failure, undefined, detail);
        },
      },
      {},
      {},
    );
    const navigations = [];
    for (const page of pages)
      page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame()) navigations.push(frame.url());
      });

    let running;
    try {
      const response = await clickImprove(one, first);
      assert.equal(response.status(), 202);
      const { jobId: firstJob } = await response.json();
      await seeStage(two, first, 'Queued');
      running = worker.tick();
      await Promise.all(pages.map((page) => seeStage(page, first, 'Measuring')));

      const waiting = await clickImprove(one, second);
      assert.equal(waiting.status(), 202);
      const { jobId: secondJob } = await waiting.json();
      await seeStage(two, second, 'Queued');
      await fileRow(two, second).getByTitle('Waiting for first.ts', { exact: true }).waitFor();
      await fileRow(two, second).getByText('Queue position 1', { exact: true }).waitFor();

      await pauseCoverage(pages, allowReads);
      let arrivals = 0;
      await Promise.all(
        pages.map((page) =>
          page.route('**/improvements', async (route) => {
            if (++arrivals === 2) allowPosts.resolve();
            await allowPosts.promise;
            await route.continue();
          }),
        ),
      );

      const responses = await Promise.all(pages.map((page) => clickImprove(page, third)));
      assert.deepEqual(responses.map((result) => result.status()).sort(), [202, 409]);
      const winner = responses.findIndex((result) => result.status() === 202);
      const { jobId: thirdJob } = await responses[winner].json();
      assert.deepEqual(await responses[1 - winner].json(), {
        code: 'conflict',
        jobId: thirdJob,
        message: collisionMessage(third),
      });
      const conflict = fileRow(pages[1 - winner], third).getByRole('alert');
      const message = conflict.getByText(collisionMessage(third), { exact: true });
      await message.waitFor();
      assert.equal(
        await conflict.evaluate((element) => getComputedStyle(element).color),
        'rgb(129, 30, 43)',
      );
      assert.ok(await message.evaluate((element) => element.scrollWidth <= element.clientWidth));
      assert.equal(await fileRow(pages[winner], third).getByRole('alert').count(), 0);

      allowReads.resolve();
      await Promise.all(
        pages.map(async (page, index) => {
          await seeStage(page, first, 'Measuring');
          await seeStage(page, second, 'Queued');
          await seeStage(page, third, 'Queued');
          if (index === winner)
            await fileRow(page, third).getByText('Queue position 2', { exact: true }).waitFor();
          else
            await fileRow(page, third)
              .getByRole('alert')
              .getByText(collisionMessage(third))
              .waitFor();
        }),
      );
      const jobs = service.status().jobs.filter((job) => job.kind === 'improvement');
      assert.deepEqual(
        new Set(jobs.map((job) => job.id)),
        new Set([firstJob, secondJob, thirdJob]),
      );

      allowFailure.resolve();
      await running;
      for (const page of pages) {
        const failed = fileRow(page, first);
        await failed
          .getByText('Baseline measurement failed. ' + failure, { exact: true })
          .waitFor();
        await failed.getByRole('button', { name: 'Retry ' + first }).waitFor();
      }
      const activity = two.getByRole('region', { name: 'Job activity' });
      const failedJob = activity.locator('li').filter({ hasText: first });
      await failedJob.getByText('Show output', { exact: true }).click();
      await failedJob.getByText(detail, { exact: true }).waitFor();
      assert.deepEqual(navigations, []);
    } finally {
      allowPosts.resolve();
      allowReads.resolve();
      allowFailure.resolve();
      await running;
    }
  },
);

test(
  'two stale windows cannot enqueue an improvement for a file already running',
  { timeout: 30000 },
  async (t) => {
    const { pages, store, service } = await openQueue(t, [first]);
    const allowReads = Promise.withResolvers();
    try {
      await pauseCoverage(pages, allowReads);
      // Another client has started the work, but these two windows still show their last read.
      const existing = service.improve(snapshot.id, first);
      const claimed = store.claim(repo);
      assert.equal(claimed.id, existing.id);
      store.update(claimed, 'measuring');

      const responses = await Promise.all(pages.map((page) => clickImprove(page, first)));
      for (const [index, response] of responses.entries()) {
        assert.equal(response.status(), 409);
        assert.equal((await response.json()).jobId, existing.id);
        await fileRow(pages[index], first)
          .getByRole('alert')
          .getByText(collisionMessage(first))
          .waitFor();
      }
      allowReads.resolve();
      await Promise.all(pages.map((page) => seeStage(page, first, 'Measuring')));
      assert.deepEqual(
        service
          .status()
          .jobs.filter((job) => job.kind === 'improvement')
          .map((job) => job.id),
        [existing.id],
      );
    } finally {
      allowReads.resolve();
    }
  },
);
