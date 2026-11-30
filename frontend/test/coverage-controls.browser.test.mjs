import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

test('coverage controls share a toolbar and save the final step while the filter can detach', async (t) => {
  const server = await preview({ root: 'frontend', preview: { host: '127.0.0.1', port: 0 } });
  let browser;
  t.after(async () => {
    await browser?.close();
    await new Promise((resolve) => server.httpServer.close(resolve));
  });
  browser = await chromium.launch({
    channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
  });

  const repo = 'demo/parcel';
  let threshold = 83;
  let rejectTarget = false;
  const writes = [];
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/dashboard/events') return route.abort();
    if (path === '/api/repositories')
      return route.fulfill({ json: [{ id: repo, mode: 'github' }] });
    if (path.endsWith('/coverage-target')) {
      if (rejectTarget)
        return route.fulfill({ status: 400, json: { message: 'Could not save the target.' } });
      threshold = route.request().postDataJSON().threshold;
      writes.push(threshold);
      return route.fulfill({ json: { threshold } });
    }
    if (path.endsWith('/activity')) return route.fulfill({ json: { entries: [], next: null } });
    if (path.endsWith('/coverage')) {
      return route.fulfill({
        json: {
          repository: repo,
          mode: 'github',
          threshold,
          jobs: [],
          filePage: { after: null, next: null },
          scan: {
            id: 'scan',
            sha: 'baseline',
            branch: 'main',
            files: [{ path: 'src/parcel.ts', lines: { covered: 1, total: 4 }, eligible: true }],
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port);
  await page.getByRole('link', { name: repo }).click();

  const target = page.getByRole('spinbutton', { name: 'Target', exact: true });
  const filter = page.getByRole('spinbutton', { name: 'Coverage filter' });
  const tableHeading = page.getByRole('heading', { name: 'File coverage' });
  const search = page.getByRole('searchbox', { name: 'Search paths' });
  for (const control of [target, filter, tableHeading, search]) await control.waitFor();
  const centers = await Promise.all(
    [target, filter, tableHeading, search].map(async (control) => {
      const { y, height } = await control.boundingBox();
      return y + height / 2;
    }),
  );
  assert.ok(Math.max(...centers) - Math.min(...centers) < 2, 'toolbar fits on one line at 1280 px');

  assert.equal(await target.getAttribute('aria-valuenow'), '83');
  assert.equal(await filter.getAttribute('aria-valuenow'), '83');
  await target.press('ArrowUp');
  assert.equal(await target.getAttribute('aria-valuenow'), '85');
  await target.press('ArrowUp');
  assert.equal(await target.getAttribute('aria-valuenow'), '90');
  const saved = page.getByText('Saved', { exact: true });
  await saved.waitFor();
  assert.deepEqual(writes, [90]);
  assert.equal(await filter.getAttribute('aria-valuenow'), '90');
  const filterPosition = await filter.boundingBox();
  await saved.waitFor({ state: 'hidden', timeout: 5000 });
  assert.deepEqual(await filter.boundingBox(), filterPosition);
  assert.equal(await target.getAttribute('aria-valuenow'), '90');

  await filter.press('ArrowDown');
  assert.equal(await filter.getAttribute('aria-valuenow'), '85');
  await page.waitForURL(/cutoff=85/);
  assert.equal(await page.getByRole('button', { name: 'All files' }).count(), 0);
  await filter.press('End');
  await page.waitForURL(/cutoff=100/);
  assert.equal(await filter.getAttribute('aria-valuetext'), '100%, all files');
  await filter.press('ArrowDown');
  await page.waitForURL(/cutoff=95/);
  assert.equal(await filter.getAttribute('aria-valuetext'), 'Below 95%');
  await filter.press('Home');
  assert.equal(await filter.getAttribute('aria-valuenow'), '5');
  rejectTarget = true;
  await target.press('ArrowUp');
  await page.getByRole('alert').getByText('Could not save the target.').waitFor();
  assert.equal(await target.getAttribute('aria-valuenow'), '90');
  rejectTarget = false;
  await target.press('ArrowUp');
  await saved.waitFor();
  assert.equal(await target.getAttribute('aria-valuenow'), '95');
  assert.deepEqual(writes, [90, 95]);

  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok((await search.boundingBox()).y > (await target.boundingBox()).y);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});
