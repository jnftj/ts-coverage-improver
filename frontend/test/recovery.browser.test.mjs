import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { RepositoryReconciler } from '../../backend/dist/src/application/reconciliation.js';
import { RepositoryDirectory } from '../../backend/dist/src/application/repositories.js';
import { Worker } from '../../backend/dist/src/application/worker.js';
import { SqliteStore } from '../../backend/dist/src/infrastructure/sqlite.js';
import { dashboardChanges } from '../../backend/dist/src/infrastructure/dashboard-changes.js';
import { DashboardEvents } from '../../backend/dist/src/presentation/dashboard-events.js';
import { createApi } from '../../backend/dist/src/presentation/http.js';

async function step(label, action) {
  let timer;
  try {
    return await Promise.race([
      action(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Exceeded 20 seconds')), 20000);
      }),
    ]);
  } catch (cause) {
    throw new Error(label + ' — ' + cause.message, { cause });
  } finally {
    clearTimeout(timer);
  }
}

function seeStatus(pages, label) {
  return Promise.all(
    pages.map((page, i) =>
      page
        .getByText(label, { exact: true })
        .describe(label + ' in tab ' + (i + 1))
        .waitFor(),
    ),
  );
}

test(
  'two dashboards preserve coverage through an outage and catch up to the same revision',
  { timeout: 90000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'coverage-recovery-browser-'));
    const store = new SqliteStore(dir);
    const repo = 'demo/outage-recovery';
    const path = 'src/rate.ts';
    const first = 'a'.repeat(40);
    const changed = 'b'.repeat(40);
    let sha = first;
    const source = {
      head: async () => ({ sha, branch: 'main' }),
      checkout: async (revision) => new Map([[path, Buffer.from(revision)]]),
      openPulls: async () => [],
    };
    const runner = {
      async measure(tree) {
        const covered = tree.get(path).toString() === first ? 1 : 3;
        return { files: [{ path, lines: { covered, total: 4 }, uncovered: [] }], passed: [] };
      },
    };
    const directory = new RepositoryDirectory(store, 80, { id: repo, mode: 'github' });
    const service = directory.service(repo);
    const worker = new Worker(
      { store, repo: service.repo, threshold: service.threshold },
      source,
      runner,
      {},
      source,
    );
    let now = Date.now();
    const reconciler = new RepositoryReconciler(store, () => source, {
      now: () => now,
      intervalMs: 60000,
    });
    let app, browser;
    async function startAPI(port) {
      const events = new DashboardEvents(dashboardChanges(dir));
      app = await createApi(
        () => {
          store.checkIdentity();
          return directory;
        },
        resolve('frontend/dist'),
        undefined,
        undefined,
        events,
      );
      await app.listen(port, '127.0.0.1');
      return app.getUrl();
    }
    async function stopAPI() {
      if (!app) return;
      // Simulate a stopped process, including connections held by polling browsers.
      const server = app.getHttpServer();
      server.close();
      server.closeAllConnections();
      await app.close();
      app = undefined;
    }
    t.after(async () => {
      try {
        await step('Close recovery test browsers and listener', () =>
          Promise.all([stopAPI(), browser?.close()]),
        );
      } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });
    service.scan();
    await worker.tick();
    await reconciler.tick();
    assert.equal(service.status().sync.phase, 'current');
    const base = await step('Start the dashboard API', () => startAPI(0));
    browser = await chromium.launch({
      timeout: 15000,
      channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
    });
    const pages = await step('Open the repository in two independent browsers', () =>
      Promise.all(
        Array.from({ length: 2 }, async () => {
          const context = await browser.newContext();
          context.setDefaultTimeout(15000);
          const page = await context.newPage();
          await page.goto(base);
          await page.getByRole('link', { name: new RegExp(repo) }).click();
          return page;
        }),
      ),
    );
    const home = await pages[0].context().newPage();
    await home.goto(base);
    await home.getByLabel('GitHub repository').fill('demo/another');
    const views = [...pages, home];
    const rows = pages.map((page) =>
      page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: path }) }),
    );
    const improve = rows.map((row) => row.getByRole('button', { name: 'Improve ' + path }));
    await step('Show the baseline in both repositories and the directory', () =>
      seeStatus(pages, 'Up to date with GitHub'),
    );
    for (const view of pages) await view.locator('time[title]').first().waitFor();
    assert.equal(await home.getByText('Up to date with GitHub').count(), 0);
    const navigations = [];
    for (const view of views)
      view.on('framenavigated', (frame) => {
        if (frame === view.mainFrame()) navigations.push(frame.url());
      });

    // Unmount only this test database. Even a freshly opened tab must recover on its own.
    const cold = await pages[0].context().newPage();
    renameSync(dir, dir + '-offline');
    try {
      await cold.goto(base);
      await step('Report the missing volume in all four tabs', () =>
        seeStatus([...views, cold], 'Database unavailable'),
      );
      for (const [index, row] of rows.entries()) {
        await row.getByText('Lines 25% (1/4)', { exact: true }).waitFor();
        assert.ok(await improve[index].isDisabled());
      }
      assert.ok(await home.getByRole('button', { name: 'Add repository' }).isDisabled());
    } finally {
      renameSync(dir + '-offline', dir);
    }
    // Recovery banners are transient. Observe them as soon as the volume returns.
    await step('Restore both cached views and the fresh dashboard', () =>
      Promise.all([
        seeStatus(views, 'Connection restored'),
        cold.getByRole('link', { name: new RegExp(repo) }).waitFor(),
      ]),
    );
    await cold.close();

    // Stop the actual test HTTP listener; no webhook can deliver the new upstream commit.
    await step('Stop the API and disconnect its clients', stopAPI);
    sha = changed;
    await step('Show the disconnected API state in all three tabs', () =>
      seeStatus(views, 'Reconnecting to dashboard'),
    );
    for (const [index, row] of rows.entries()) {
      await row.getByText('Lines 25% (1/4)', { exact: true }).waitFor();
      assert.ok(await improve[index].isDisabled());
      assert.match(
        await improve[index].evaluate(
          (button) => document.getElementById(button.getAttribute('aria-describedby')).textContent,
        ),
        /Waiting for the dashboard to reconnect/,
      );
      assert.equal(
        await improve[index].evaluate((el) => getComputedStyle(el).cursor),
        'not-allowed',
      );
    }
    assert.ok(await home.getByRole('button', { name: 'Add repository' }).isDisabled());
    await home.getByText('Lines 25% (1/4)').waitFor();
    now += 60001;
    await reconciler.tick();
    assert.equal(service.status().sync.phase, 'pending');
    await step('Restart the API on the same origin', () => startAPI(Number(new URL(base).port)));
    await step('Show reconnection and the missed GitHub change', () =>
      Promise.all([
        seeStatus(views, 'Connection restored'),
        seeStatus(views, 'Catching up with GitHub'),
      ]),
    );
    for (const [index, row] of rows.entries()) {
      await row.getByText('Lines 25% (1/4)', { exact: true }).waitFor();
      assert.ok(await improve[index].isDisabled());
    }
    assert.match(
      await improve[0].evaluate(
        (button) => document.getElementById(button.getAttribute('aria-describedby')).textContent,
      ),
      /Waiting for updated coverage/,
    );
    assert.equal(await improve[0].evaluate((el) => getComputedStyle(el).cursor), 'not-allowed');
    await worker.tick();
    assert.equal(service.status().jobs.filter((job) => job.kind === 'scan').length, 2);
    await step('Show the completed catch-up scan in all three tabs', () =>
      seeStatus(pages, 'Up to date with GitHub'),
    );
    for (const [index, row] of rows.entries()) {
      await row.getByText('Lines 75% (3/4)', { exact: true }).waitFor();
      await pages[index].getByText(changed.slice(0, 9), { exact: true }).waitFor();
      assert.ok(await improve[index].isEnabled());
    }
    await home.getByText('Lines 75% (3/4)').waitFor();
    assert.ok(await home.getByRole('button', { name: 'Add repository' }).isEnabled());
    assert.deepEqual(navigations, []);
  },
);
