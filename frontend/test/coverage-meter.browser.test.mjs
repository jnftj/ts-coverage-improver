import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { RepositoryDirectory } from '../../backend/dist/src/application/repositories.js';
import { SqliteStore } from '../../backend/dist/src/infrastructure/sqlite.js';
import { createApi } from '../../backend/dist/src/presentation/http.js';

test('coverage bars use the last fill colour at a 100% target', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-meter-browser-'));
  const store = new SqliteStore(dir);
  const repo = 'demo/parcel';
  const directory = new RepositoryDirectory(store, 100, { id: repo, mode: 'github' });
  const service = directory.service(repo);
  let app;
  let browser;
  t.after(async () => {
    await browser?.close();
    await app?.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const file = (name, covered, branches = null) => ({
    path: 'src/' + name + '.ts',
    lines: { covered, total: 6 },
    branches,
    uncovered: Array.from({ length: 6 - covered }, (_, i) => covered + i + 1),
  });
  const pending = file('pending', 4, { covered: 1, total: 4 });
  const snapshot = {
    id: 'snapshot',
    sha: 'a'.repeat(40),
    branch: 'main',
    repo,
    hasBranchCoverage: true,
    files: [
      file('empty', 0, { covered: 0, total: 0 }),
      file('partial', 4),
      file('full', 6, { covered: 1, total: 2 }),
      pending,
    ],
    measuredAt: new Date().toISOString(),
  };
  service.scan();
  const scan = store.claim(repo);
  store.update(scan, 'measuring');
  store.finishScan(scan, snapshot);
  service.improve(snapshot.id, pending.path);
  const proposal = store.claim(repo);
  store.update(proposal, 'publishing', {
    artifact: {
      sha: snapshot.sha,
      branch: snapshot.branch,
      before: pending,
      after: file('pending', 6, { covered: 4, total: 4 }),
      threshold: 100,
      path: 'src/pending.coverage.test.ts',
      content: 'test("example", () => expect(true).toBe(true));',
    },
  });
  const head = 'b'.repeat(40);
  store.saveVerifiedHead(proposal, head);
  store.finishPublication(
    proposal,
    {
      url: `https://github.com/${repo}/pull/1`,
      state: 'open',
      headSha: head,
      baseBranch: snapshot.branch,
    },
    store.pullRevision(repo),
  );

  app = await createApi(directory, resolve('frontend/dist'));
  await app.listen(0, '127.0.0.1');
  browser = await chromium.launch({
    channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
  });
  const page = await browser.newPage({ deviceScaleFactor: 2, reducedMotion: 'reduce' });
  await page.goto((await app.getUrl()) + '/?repo=' + encodeURIComponent(repo));

  const fileRow = (fileName) =>
    page
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: 'src/' + fileName + '.ts' }) });
  const meterFor = (fileName) => fileRow(fileName).locator('.coverage-meter');
  for (const [name, expected] of [
    ['empty', 'remaining'],
    ['partial', 'remaining'],
    ['full', 'measured'],
    ['pending', 'projected'],
  ]) {
    const meter = meterFor(name);
    await meter.waitFor();
    await meter.scrollIntoViewIfNeeded();
    const edge = await meter.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const painted = document.elementFromPoint(rect.right - 0.5, rect.top + rect.height / 2);
      return painted === el ? 'remaining' : (painted?.dataset.layer ?? painted?.tagName);
    });
    assert.equal(edge, expected, name + ' right edge');
    assert.equal(await meter.locator('i').count(), 0);
  }
  const full = fileRow('full');
  await full.getByText('Lines 100% (6/6)', { exact: true }).waitFor();
  await full.getByText('Branches 50% (1/2)', { exact: true }).waitFor();
  await fileRow('empty').getByText('Branches No branches', { exact: true }).waitFor();
  await fileRow('partial').getByText('Branches Unmeasured', { exact: true }).waitFor();
  await page.locator('dl').getByText('33.3%', { exact: true }).waitFor();
  await page.locator('dl').getByText('Branches (2/6)', { exact: true }).waitFor();
  await page.locator('#activity').getByText('Branches 25% → 100% (4/4)', { exact: true }).waitFor();
  assert.equal(await full.getByRole('cell').last().innerText(), '');

  const legend = page.getByRole('group', { name: 'Line coverage legend' });
  await legend.getByText('+2 lines proposed', { exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1280, 640, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const label = await page.getByText('Measured line coverage', { exact: true }).boundingBox();
    const key = await legend.boundingBox();
    const bar = await page.locator('dl .coverage-meter').first().boundingBox();
    assert.ok(key.x >= label.x + label.width, 'legend sits to the right of the measurement');
    assert.equal(key.y, label.y, 'legend starts at the top of the tile');
    assert.ok(key.y + key.height <= bar.y, 'legend stays above the coverage bar');
    assert.ok(key.x + key.width <= bar.x + bar.width, 'legend fits within the tile');
    if (width === 1280) assert.equal(key.height, label.height, 'legend fits on one desktop line');
  }
  await page.setViewportSize({ width: 1280, height: 844 });

  for (let i = 0; i < 4; i++)
    await page.getByRole('spinbutton', { name: 'Target' }).press('ArrowDown');
  await page.getByText('Saved', { exact: true }).waitFor();
  const mark = meterFor('partial').locator('i');
  await mark.waitFor();
  assert.equal(await mark.evaluate((el) => el.style.left), '80%');

  await page.getByRole('link', { name: 'Repositories', exact: true }).click();
  const card = page.getByRole('link', { name: /demo\/parcel/ });
  await card.getByText('Branches 33.3% (2/6)', { exact: true }).waitFor();
});
