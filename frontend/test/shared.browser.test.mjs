import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { RepositoryDirectory } from '../../backend/dist/src/application/repositories.js';
import { Worker } from '../../backend/dist/src/application/worker.js';
import { DockerRunner } from '../../backend/dist/src/infrastructure/docker.js';
import { Fixture } from '../../backend/dist/test/fixture.js';
import { SqliteStore } from '../../backend/dist/src/infrastructure/sqlite.js';
import { dashboardChanges } from '../../backend/dist/src/infrastructure/dashboard-changes.js';
import { DashboardEvents } from '../../backend/dist/src/presentation/dashboard-events.js';
import { createApi } from '../../backend/dist/src/presentation/http.js';
import { createWebhookReceiver } from '../../backend/dist/src/presentation/webhook.js';

test(
  'two dashboard windows see shared imports, targets, improvement progress and merged coverage',
  { timeout: 180000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'coverage-shared-browser-'));
    const store = new SqliteStore(dir);
    const repo = 'demo/parcel-rules';
    const directory = new RepositoryDirectory(store, 80, { id: repo, mode: 'github' });
    const service = directory.service(repo);
    const fixture = new Fixture(process.cwd());
    const base = await fixture.head();
    const mergedSha = 'a'.repeat(40);
    const prUrl = 'https://github.com/' + repo + '/pull/1';
    const proposalHead = 'b'.repeat(40);
    const generation = Promise.withResolvers();
    let generated = 0;
    let proposal, pull;
    let merged = false;
    const worker = new Worker(
      { store, repo: service.repo, threshold: service.threshold },
      {
        head: async () => (merged ? { ...base, sha: mergedSha } : base),
        async checkout(sha) {
          const tree = await fixture.checkout(base.sha);
          if (sha === mergedSha) tree.set(proposal.path, Buffer.from(proposal.content));
          return tree;
        },
      },
      new DockerRunner(process.env.REVIEW_RUNNER_IMAGE),
      {
        async generate(input) {
          generated++;
          await generation.promise;
          return fixture.generate(input);
        },
      },
      {
        openPulls: async () => (pull && !merged ? [pull] : []),
        async publish(job, artifact, saveVerifiedHead) {
          proposal = artifact;
          saveVerifiedHead(proposalHead);
          pull = {
            url: prUrl,
            headSha: proposalHead,
            baseBranch: base.branch,
            state: 'open',
            target: job.target,
            jobId: job.id,
          };
          return pull;
        },
      },
    );
    const events = new DashboardEvents(dashboardChanges(dir));
    const app = await createApi(
      directory,
      resolve('frontend/dist'),
      undefined,
      undefined,
      events,
      undefined,
      true,
    );
    const secret = 'shared-window-webhook';
    const receiver = await createWebhookReceiver(directory, secret);
    const allowPosts = Promise.withResolvers();
    const allowPolls = Promise.withResolvers();
    let browser, running;
    t.after(async () => {
      allowPosts.resolve();
      allowPolls.resolve();
      generation.resolve();
      await running;
      await browser?.close();
      await app.close();
      await receiver.close();
      store.db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    await app.listen(0, '127.0.0.1');
    await receiver.listen(0, '127.0.0.1');
    const dashboard = await app.getUrl();
    await worker.tick();
    browser = await chromium.launch({
      channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
    });
    const pages = await Promise.all(
      Array.from({ length: 2 }, async () => {
        const context = await browser.newContext();
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        await page.addInitScript(() => {
          window.dashboardMessages = 0;
          window.EventSource = class extends EventSource {
            constructor(url, options) {
              super(url, options);
              this.addEventListener('message', () => {
                window.dashboardMessages++;
              });
            }
          };
        });
        await page.goto(dashboard);
        await page.waitForFunction(() => window.dashboardMessages > 0);
        return page;
      }),
    );
    // An untouched repository directory also receives changes from the other window.
    await pages[0].getByLabel('GitHub repository').fill('demo/shared-repository');
    await pages[0].getByRole('button', { name: 'Add repository' }).click();
    await pages[1]
      .getByRole('link', { name: /demo\/shared-repository/ })
      .getByText('Initial scan queued', { exact: true })
      .waitFor();
    await pages[1].waitForFunction(() => window.dashboardMessages >= 2);
    await Promise.all(
      pages.map((page) => page.getByRole('link', { name: new RegExp(repo) }).click()),
    );
    await pages[0].getByRole('spinbutton', { name: 'Target' }).press('ArrowUp');
    await pages[0].getByRole('spinbutton', { name: 'Target' }).press('ArrowUp');
    await pages[1].getByText('Files below 90% target').waitFor();
    assert.equal(
      await pages[1].getByRole('spinbutton', { name: 'Target' }).getAttribute('aria-valuenow'),
      '90',
    );
    const target = 'src/postage.ts';
    const rows = pages.map((page) =>
      page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: target }) }),
    );
    const buttons = rows.map((row) =>
      row.getByRole('button', { name: 'Improve ' + target, exact: true }),
    );
    await Promise.all(buttons.map((button) => button.waitFor()));
    const navigations = [];
    let arrivals = 0;
    // Align the real POST requests and delay status reads until the loser has seen its response.
    for (const page of pages) {
      page.on('request', (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame())
          navigations.push(request.url());
      });
      await page.route('**/improvements', async (route) => {
        if (++arrivals === pages.length) allowPosts.resolve();
        await allowPosts.promise;
        await route.continue();
      });
      await page.route(/\/coverage\?/, async (route) => {
        await allowPolls.promise;
        await route.continue();
      });
    }
    const responses = await Promise.all(
      pages.map(async (page, i) => {
        const response = page.waitForResponse(
          (r) => r.url().endsWith('/improvements') && r.request().method() === 'POST',
        );
        await buttons[i].click();
        return response;
      }),
    );
    assert.deepEqual(responses.map((r) => r.status()).sort(), [202, 409]);
    const winner = responses.findIndex((r) => r.status() === 202);
    const loser = 1 - winner;
    const { jobId } = await responses[winner].json();
    const rejection = await responses[loser].json();
    assert.equal(rejection.jobId, jobId);
    assert.equal(rejection.message, 'An improvement is already in progress for ' + target + '.');
    await rows[loser].getByRole('alert').filter({ hasText: rejection.message }).waitFor();
    assert.equal(await rows[loser].getByRole('button').getAttribute('aria-disabled'), 'true');
    assert.equal(service.status().jobs.filter((job) => job.kind === 'improvement').length, 1);
    allowPolls.resolve();
    await Promise.all(
      rows.map((row) => row.getByRole('button', { name: 'Queued ' + target }).waitFor()),
    );
    running = worker.tick();
    await Promise.all(
      rows.map((row) => row.getByRole('button', { name: 'Generating ' + target }).waitFor()),
    );
    generation.resolve();
    await running;
    assert.equal(generated, 1);
    assert.equal(service.job(jobId).stage, 'PR opened');
    await Promise.all(
      rows.map(async (row) => {
        await row.getByText('+2 lines proposed → 100%').waitFor();
        assert.equal(
          await row.getByRole('link', { name: /View pull request #1/ }).getAttribute('href'),
          prUrl,
        );
      }),
    );
    assert.equal(await rows[loser].getByRole('alert').count(), 0);
    merged = true;
    const body = JSON.stringify({
      action: 'closed',
      number: 1,
      repository: { full_name: repo, default_branch: base.branch },
      pull_request: { merged: true, base: { ref: base.branch }, head: { sha: proposalHead } },
    });
    const delivered = await fetch((await receiver.getUrl()) + '/webhooks/github', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'pull_request',
        'X-GitHub-Delivery': randomUUID(),
        'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
      },
      body,
    });
    assert.equal(delivered.status, 202);
    await Promise.all(rows.map((row) => row.getByText('Awaiting measured coverage').waitFor()));
    await worker.tick();
    await Promise.all(
      pages.map((page) => page.getByRole('spinbutton', { name: 'Coverage filter' }).press('End')),
    );
    await Promise.all(
      rows.map(async (row, index) => {
        await row.getByText('Lines 100% (6/6)', { exact: true }).waitFor();
        assert.equal(await row.getByText(/lines? proposed/).count(), 0);
        await row.getByRole('button', { name: 'History for ' + target }).click();
        const history = pages[index].locator('#activity');
        const prLink = history.getByRole('link', {
          name: 'View pull request #1 (opens in a new tab)',
        });
        await prLink.waitFor();
        assert.equal(await prLink.getAttribute('href'), prUrl);
      }),
    );
    assert.deepEqual(navigations, []);
  },
);
