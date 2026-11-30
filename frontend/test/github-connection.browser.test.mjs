import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { RepositoryDirectory } from '../../backend/dist/src/application/repositories.js';
import { Worker } from '../../backend/dist/src/application/worker.js';
import { Problem } from '../../backend/dist/src/domain/errors.js';
import { SqliteStore } from '../../backend/dist/src/infrastructure/sqlite.js';
import { GitHubBrowserSignIn } from '../../backend/dist/src/infrastructure/github-browser-sign-in.js';
import { createApi } from '../../backend/dist/src/presentation/http.js';

test('browser explains GitHub sign-in and resumes the same verified improvement after reconnecting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'github-connection-browser-'));
  const oldPath = process.env.PATH;
  const oldToken = process.env.GH_TOKEN;
  process.env.PATH = dir + delimiter + oldPath;
  process.env.GH_TOKEN = 'fixture-token-should-not-be-inherited';
  const approved = join(dir, 'approved');
  const attempts = join(dir, 'attempts');
  writeFileSync(
    join(dir, 'gh'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const assert = require('node:assert/strict');
assert.deepEqual(process.argv.slice(2),
  ['auth','login','--hostname','github.com','--git-protocol','https','--web','--clipboard=false']);
assert.equal(process.env.GH_TOKEN, undefined);
fs.appendFileSync(${JSON.stringify(attempts)}, 'started\\n');
process.stderr.write('An unrelated line with a private fixture token\\n! First copy your one-time ');
setTimeout(() => process.stderr.write('code: ABCD-1234\\n'), 50);
const timer = setInterval(() => {
  if (fs.existsSync(${JSON.stringify(approved)})) clearInterval(timer);
}, 25);
`,
    { mode: 0o700 },
  );
  const githubSignIn = new GitHubBrowserSignIn();
  const store = new SqliteStore(dir);
  const repo = 'demo/parcel';
  const file = 'src/postage.ts';
  const sha = 'base-sha';
  const proposal = 'proposal-sha';
  const url = 'https://github.com/demo/parcel/pull/1';
  const directory = new RepositoryDirectory(store, 80, { id: repo, mode: 'github' }, true);
  const service = directory.service(repo);
  const runner = {
    async measure(tree, placement) {
      const passed = [...tree.keys()].filter((path) => path.endsWith('.test.ts'));
      return {
        files: [
          {
            path: file,
            lines: { covered: passed.length ? 6 : 4, total: 6 },
            uncovered: passed.length ? [] : [3, 5],
          },
        ],
        passed,
        testDestination: placement && `src/postage.coverage-${placement.suffix}.test.ts`,
      };
    },
  };
  const source = {
    head: async () => ({ sha, branch: 'main' }),
    checkout: async () => new Map([[file, Buffer.from('fixture source')]]),
  };
  let generations = 0;
  const generator = {
    async generate() {
      generations++;
      return 'verified test bytes';
    },
  };
  let activeLogin = false;
  let published;
  const publisher = {
    async publish(_job, artifact, saveVerifiedHead) {
      saveVerifiedHead(proposal);
      if (!activeLogin) throw new Problem('github-auth', 'Sign in to GitHub again.');
      published = artifact;
      return { url, state: 'open', headSha: proposal, baseBranch: 'main' };
    },
  };
  const worker = new Worker(
    { store, repo: service.repo, threshold: service.threshold },
    source,
    runner,
    generator,
    publisher,
  );
  let app;
  let browser;
  try {
    store.setGitHubConnection('connected');
    service.scan();
    await worker.tick();
    app = await createApi(directory, resolve('frontend/dist'), undefined, githubSignIn);
    await app.listen(0, '127.0.0.1');
    browser = await chromium.launch({
      channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
    });
    const page = await browser.newPage();
    await page.goto((await app.getUrl()) + '/?repo=' + encodeURIComponent(repo));
    const improve = page.getByRole('button', { name: 'Improve ' + file });
    await improve.click();
    // Wait for the browser to observe the durable queue response before working the job.
    await page.getByRole('button', { name: 'Queued ' + file }).waitFor();
    const queued = service.status().jobs.find((job) => job.kind === 'improvement');
    assert.ok(queued);
    await assert.rejects(worker.tick(), { code: 'github-auth' });
    assert.equal(service.job(queued.id).stage, 'queued');
    assert.equal(service.job(queued.id).attempts, 0);
    assert.equal(service.job(queued.id).artifact?.content, 'verified test bytes');
    const banner = page.getByRole('region', { name: 'Reconnect GitHub' });
    await banner.getByText('GitHub sign-in required.', { exact: true }).waitFor();
    await page.locator('#files').getByText('Lines 66.7% (4/6)', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Retry scan' }).count(), 0);

    const signInUrl = (await app.getUrl()) + '/api/github/sign-in';
    const crossSite = await page.request.post(signInUrl, {
      data: {},
      headers: { Origin: 'https://outside.example' },
    });
    assert.equal(crossSite.status(), 403);
    assert.equal(existsSync(attempts), false);
    await banner.getByRole('button', { name: 'Reconnect GitHub' }).click();
    const deviceLink = banner.getByRole('link', { name: 'Continue on GitHub' });
    await deviceLink.waitFor();
    assert.equal(await deviceLink.getAttribute('href'), 'https://github.com/login/device');
    assert.equal(await banner.getByText('ABCD-1234', { exact: true }).count(), 1);
    const otherWindow = await browser.newPage();
    await otherWindow.goto(page.url());
    await otherWindow
      .getByRole('region', { name: 'Reconnect GitHub' })
      .getByText('ABCD-1234', { exact: true })
      .waitFor();
    await otherWindow.close();
    const secondRequest = await page.request.post(signInUrl, { data: {} });
    assert.equal(secondRequest.status(), 202);
    assert.deepEqual(await secondRequest.json(), { state: 'ready', code: 'ABCD-1234' });
    assert.equal(readFileSync(attempts, 'utf8'), 'started\n');
    await page.reload();
    await deviceLink.waitFor();
    assert.equal(await banner.getByText('ABCD-1234', { exact: true }).count(), 1);

    writeFileSync(approved, '');
    await banner.getByText(/Sign-in completed\./).waitFor();
    activeLogin = true;
    store.setGitHubConnection('connected');
    await worker.tick();
    await banner.waitFor({ state: 'hidden' });
    const link = page
      .getByRole('row')
      .filter({ hasText: file })
      .getByRole('link', { name: /View pull request #/ });
    await link.waitFor();
    assert.equal(await link.getAttribute('href'), url);
    assert.equal(service.job(queued.id).stage, 'PR opened');
    assert.equal(generations, 1);
    assert.equal(published.content, 'verified test bytes');
  } finally {
    githubSignIn.close();
    await browser?.close();
    await app?.close();
    store.close();
    process.env.PATH = oldPath;
    if (oldToken === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = oldToken;
    rmSync(dir, { recursive: true, force: true });
  }
});
