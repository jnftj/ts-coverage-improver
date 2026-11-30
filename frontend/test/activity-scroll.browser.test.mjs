import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { RepositoryDirectory } from '../../backend/dist/src/application/repositories.js';
import { SqliteStore } from '../../backend/dist/src/infrastructure/sqlite.js';
import { createApi } from '../../backend/dist/src/presentation/http.js';

test('job activity scrolls with the wheel and keyboard without trapping the page', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-activity-scroll-'));
  const store = new SqliteStore(dir);
  let app;
  let browser;
  t.after(async () => {
    await browser?.close();
    await app?.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const repo = 'demo/activity';
  const directory = new RepositoryDirectory(store, 80, { id: repo, mode: 'github' });
  const files = Array.from({ length: 35 }, (_, index) => ({
    path: 'src/file-' + index + '.ts',
    lines: { covered: 1, total: 2 },
    uncovered: [2],
  }));
  const scan = store.claim(repo);
  store.update(scan, 'measuring');
  store.finishScan(scan, {
    id: 'snapshot',
    repo,
    sha: 'baseline',
    branch: 'main',
    files,
    measuredAt: scan.createdAt,
  });
  for (let index = 0; index < 2; index++) {
    store.enqueue(repo, 'scan');
    const unchanged = store.claim(repo);
    store.update(unchanged, 'measuring');
    store.finishScan(unchanged);
  }
  for (const file of files) {
    store.enqueue(repo, 'improvement', { target: file.path });
    store.update(store.claim(repo), 'failed', { reason: 'Example job' });
  }
  store.replaceOpenPulls(repo, [
    {
      target: files[0].path,
      url: 'https://github.com/' + repo + '/pull/1',
      headSha: 'proposal',
      baseBranch: 'main',
    },
  ]);

  app = await createApi(directory, resolve('frontend/dist'));
  await app.listen(0, '127.0.0.1');
  const url = (await app.getUrl()) + '/?repo=' + encodeURIComponent(repo);
  browser = await chromium.launch({
    channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
  });
  const desktop = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  desktop.setDefaultTimeout(5000);
  await desktop.goto(url);
  const activity = desktop.getByRole('region', { name: 'Job activity' });
  const panel = activity.getByRole('region', { name: 'Activity entries' });
  await desktop.getByRole('rowheader').nth(4).waitFor();
  await panel.getByText('src/file-34.ts', { exact: true }).waitFor();
  await desktop.evaluate(() => document.fonts.ready);
  const fifthRow = await desktop.getByRole('rowheader').nth(4).boundingBox();
  const activityBox = await activity.boundingBox();
  assert.ok(fifthRow.y + fifthRow.height <= 900, 'five file rows are visible without scrolling');
  assert.ok(
    activityBox.y + activityBox.height <= 900,
    'the entire activity panel fits the viewport',
  );
  const wheelPage = async (page, target) => {
    await target.hover();
    const before = await page.evaluate(() => window.scrollY);
    await page.mouse.wheel(0, 100);
    await page.waitForFunction((offset) => window.scrollY > offset, before, { timeout: 2500 });
  };

  await activity.getByRole('button', { name: 'Pull requests' }).click();
  await panel.getByRole('link', { name: 'View pull request #1 (opens in a new tab)' }).waitFor();
  const openPull = panel.getByRole('img', { name: 'PR open', exact: true });
  await openPull.waitFor();
  assert.equal(await openPull.getAttribute('title'), 'PR open');
  assert.equal(await panel.evaluate((el) => el.scrollHeight - el.clientHeight), 0);
  await wheelPage(desktop, panel);

  await activity.getByRole('button', { name: 'All jobs' }).click();
  await panel.getByText('src/file-34.ts', { exact: true }).waitFor();
  assert.ok(await panel.evaluate((el) => el.scrollHeight > el.clientHeight));
  await panel.focus();
  await desktop.keyboard.press('PageDown');
  await desktop.waitForFunction(() => document.activeElement.scrollTop > 0);
  await panel.hover();
  const afterKeyboard = await panel.evaluate((el) => el.scrollTop);
  await desktop.mouse.wheel(0, 100);
  await desktop.waitForFunction(
    (offset) => document.activeElement.scrollTop > offset,
    afterKeyboard,
  );
  await desktop.keyboard.press('End');
  await desktop.waitForFunction(() => {
    const area = document.activeElement;
    return area.scrollTop >= area.scrollHeight - area.clientHeight - 1;
  });
  await wheelPage(desktop, panel.getByText('src/file-5.ts', { exact: true }));
  const atEnd = await panel.evaluate((el) => el.scrollTop);
  await desktop.waitForResponse((response) => response.url().endsWith('/activity?scope=jobs'));
  assert.equal(await panel.evaluate((el) => el.scrollTop), atEnd);
  await activity.getByRole('button', { name: 'Next activity page' }).click();
  await panel.getByText('src/file-4.ts', { exact: true }).waitFor();
  const unchanged = panel.locator('details').filter({ hasText: '2 scans, no change' });
  await unchanged.locator('summary').click();
  await unchanged.getByText('Scanned', { exact: false }).first().waitFor();
  const scanned = panel.getByRole('img', { name: 'Scanned', exact: true });
  await scanned.waitFor();
  assert.equal(await scanned.getAttribute('title'), 'Scanned');
  assert.ok(await scanned.evaluate((el) => el.matches('.text-verified')));
  assert.equal(await scanned.locator('svg.lucide-check').count(), 1);
  assert.equal(await unchanged.locator('ol li').count(), 2);
  assert.equal(await panel.getByText('Repository scan', { exact: true }).count(), 1);
  await activity.getByRole('button', { name: 'Previous activity page' }).click();
  await panel.getByText('src/file-34.ts', { exact: true }).waitFor();
  assert.equal(await panel.evaluate((el) => el.scrollTop), 0);

  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  mobile.setDefaultTimeout(5000);
  await mobile.goto(url);
  const mobileList = mobile.getByRole('region', { name: 'Activity entries' });
  const firstEntry = mobileList.getByText('src/file-34.ts', { exact: true });
  // Coverage and activity load independently. The table above must finish layout before the swipe.
  await mobile.getByRole('rowheader', { name: 'src/file-34.ts' }).waitFor();
  await mobile.evaluate(() => document.fonts.ready);
  assert.equal(await mobileList.evaluate((el) => el.scrollHeight - el.clientHeight), 0);
  const session = await mobile.context().newCDPSession(mobile);
  const { x, startY, beforeSwipe } = await firstEntry.evaluate((el) => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const box = el.getBoundingClientRect();
    return {
      x: Math.round(box.x + box.width / 2),
      startY: Math.round(box.y + box.height / 2),
      beforeSwipe: scrollY,
    };
  });
  assert.ok(startY > 160 && startY < mobile.viewportSize().height);
  await session.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x, y: startY }],
  });
  for (let distance = 25; distance <= 150; distance += 25) {
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: startY - distance }],
    });
    await mobile.evaluate(() => new Promise(requestAnimationFrame));
  }
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await mobile.waitForFunction((offset) => window.scrollY > offset + 30, beforeSwipe);
});
