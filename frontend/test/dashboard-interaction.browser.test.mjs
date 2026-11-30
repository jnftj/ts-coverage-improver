import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

async function dashboard(t) {
  const server = await preview({ root: 'frontend', preview: { host: '127.0.0.1', port: 0 } });
  let browser;
  t.after(async () => {
    await browser?.close();
    await new Promise((resolve, reject) =>
      server.httpServer.close((error) => (error ? reject(error) : resolve())),
    );
  });
  browser = await chromium.launch({
    channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
  });
  const repo = 'demo/parcel';
  const target = 'src/parcel.ts';
  const before = { covered: 1, total: 4 };
  const after = { covered: 4, total: 4 };
  const proposed = {
    id: 'proposal',
    kind: 'improvement',
    stage: 'preview ready',
    target,
    scanId: 'scan',
    result: { path: target, sha: 'baseline', before, after },
  };
  let job = proposed;
  let exists = true;
  const page = await browser.newPage({ viewport: { width: 375, height: 800 }, isMobile: true });
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/dashboard/events') return route.abort();
    if (path.endsWith('/publish')) {
      job = { ...proposed, stage: 'publishing' };
      return route.fulfill({ status: 202, json: { jobId: job.id } });
    }
    if (path.endsWith('/preview')) {
      return route.fulfill({
        json: {
          path: 'src/parcel.coverage.test.ts',
          before: { lines: before },
          after: { lines: after },
          content: 'test("parcel", () => expect(parcel()).toBe(4));',
        },
      });
    }
    if (route.request().method() === 'DELETE') {
      exists = false;
      return route.fulfill({ status: 204 });
    }
    if (path === '/api/repositories') {
      return route.fulfill({ json: exists ? [{ id: repo, mode: 'github' }] : [] });
    }
    if (path.endsWith('/activity')) return route.fulfill({ json: { entries: [job], next: null } });
    if (path.endsWith('/coverage')) {
      if (!exists) return route.fulfill({ status: 404, json: { message: 'Repository not found' } });
      return route.fulfill({
        json: {
          repository: repo,
          mode: 'github',
          threshold: 80,
          jobs: [job],
          filePage: { after: null, next: null },
          scan: {
            id: 'scan',
            sha: 'baseline',
            branch: 'main',
            hasBranchCoverage: true,
            files: [{ path: target, lines: before, eligible: true }],
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port);
  await page.getByRole('link', { name: repo }).click();
  const row = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: target }) });
  await row.waitFor();
  return { page, row };
}

test('browser returns focus to the file row after publishing and closes on backdrop click', async (t) => {
  const { page, row } = await dashboard(t);
  const trigger = row.getByRole('button', { name: 'View test preview' });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Test preview' });
  await dialog.getByRole('button', { name: 'Publish as pull request' }).waitFor();
  await page.mouse.click(2, 2);
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await trigger.evaluate((button) => button === document.activeElement));
  assert.ok(await row.evaluate((element) => element.getBoundingClientRect().right <= innerWidth));
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'the mobile dashboard fits the viewport',
  );
  await trigger.click();
  await dialog.getByRole('button', { name: 'Publish as pull request' }).click();
  await trigger.waitFor({ state: 'hidden' });
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await row.evaluate((element) => element.contains(document.activeElement)));
});

test('browser replaces removed repository entries when traversing history', async (t) => {
  const { page } = await dashboard(t);
  await page.getByRole('button', { name: 'Source file' }).click();
  await page.waitForURL(/sort=path-asc/);
  const options = page.getByRole('button', { name: 'Repository options' });
  const rescan = page.getByRole('button', { name: 'Rescan coverage' });
  const remove = page.getByRole('button', { name: 'Remove repository', exact: true });
  assert.equal(await page.getByText('Remove repository', { exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => window.find('Remove repository')), false);
  assert.equal(await options.getAttribute('aria-expanded'), 'false');
  await page.evaluate(() => document.fonts.ready);
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const trigger = await options.boundingBox();
    const scan = await rescan.boundingBox();
    assert.equal(trigger.height, scan.height);
    assert.equal(trigger.y, scan.y);
    await options.press('Enter');
    await remove.waitFor();
    const item = await remove.boundingBox();
    assert.ok(item.y >= trigger.y + trigger.height + 6);
    assert.ok(item.x >= 0 && item.x + item.width <= width);
    const padding = await remove.evaluate((button) => {
      const style = getComputedStyle(button);
      return [style.paddingTop, style.paddingBottom, style.paddingLeft, style.paddingRight];
    });
    assert.deepEqual(padding, ['8px', '8px', '12px', '12px']);
    await remove.press('Escape');
    await remove.waitFor({ state: 'detached' });
    assert.ok(await options.evaluate((element) => element === document.activeElement));
  }
  await options.click();
  await remove.click();
  await page.getByRole('button', { name: 'Confirm removal' }).click();
  await page.getByText(/^No repositories yet/).waitFor();
  await page.goBack();
  await page.getByRole('heading', { name: 'Repositories', exact: true }).waitFor({ timeout: 2500 });
  assert.equal(new URL(page.url()).search, '');
});
