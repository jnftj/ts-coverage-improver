import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const longPath =
  'src/shipping/providers/international/fulfillment/calculate-customs-threshold-for-perishable-and-temperature-controlled-products.ts';

async function verifyColumnResizing(page, row) {
  const columnWidths = () =>
    row.evaluate((element) =>
      Array.from(element.cells, (cell) => cell.getBoundingClientRect().width),
    );
  const defaults = await columnWidths();
  const [defaultSource, defaultCoverage, defaultMeter, defaultImprovement] = defaults;
  const source = page.getByRole('separator', { name: 'Resize source file divider' });
  const coverage = page.getByRole('separator', { name: 'Resize coverage divider' });
  const meter = page.getByRole('separator', { name: 'Resize line coverage bar divider' });
  const grip = await source.boundingBox();
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 80, { steps: 4 });
  await page.mouse.up();
  const [widerSource, narrowerCoverage, sameMeter, sameImprovement] = await columnWidths();
  assert.ok(widerSource > defaultSource && narrowerCoverage < defaultCoverage);
  assert.ok(Math.abs(sameMeter - defaultMeter) < 0.25);
  assert.ok(
    Math.abs(sameImprovement - defaultImprovement) < 0.25,
    'dragging moves only one divider',
  );

  await coverage.press('End');
  assert.ok((await columnWidths())[2] < defaultMeter);
  assert.equal(
    await coverage.getAttribute('aria-valuenow'),
    await coverage.getAttribute('aria-valuemax'),
  );
  await meter.press('End');
  assert.ok((await columnWidths())[3] < defaultImprovement);
  await source.press('ArrowLeft');
  assert.ok((await columnWidths())[0] < widerSource);

  await page.getByRole('button', { name: 'Column widths' }).click();
  const slider = page.getByRole('slider', { name: 'Source file divider' });
  const track = await slider.boundingBox();
  const beforeClick = (await columnWidths())[0];
  await slider.click({ position: { x: track.width / 4, y: track.height / 2 } });
  assert.ok(
    (await columnWidths())[0] < beforeClick,
    'a click on the track resizes without dragging',
  );
  await page.getByRole('button', { name: 'Reset widths' }).click();
  assert.deepEqual(await columnWidths(), defaults);
  await page.keyboard.press('Escape');
  await slider.waitFor({ state: 'hidden' });
}

async function verifyWrappedPath(page) {
  const code = page.getByRole('rowheader', { name: longPath, exact: true }).locator('code');
  assert.equal(await code.textContent(), longPath);
  assert.ok(
    await code.evaluate((element) => {
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight);
      return (
        element.clientWidth >= element.scrollWidth &&
        element.clientHeight >= 2 * lineHeight &&
        element.clientHeight === element.scrollHeight
      );
    }),
    'the full path wraps across multiple lines without clipping',
  );
}

test('browser coverage row holds its height through all job states and keeps row actions usable', async (t) => {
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
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(12000);
  const repository = 'demo/parcel';
  const target = 'src/shipping/coverage-row-target.ts';
  const scanId = 'scan';
  const sha = 'a'.repeat(40);
  const baseBranch = 'main';
  const lines = { covered: 4, total: 6 };
  const after = { covered: 6, total: 6 };
  const headSha = 'b'.repeat(40);
  const url = 'https://github.com/demo/parcel/pull/12';
  const updatedAt = new Date().toISOString();
  let job;
  let pull;
  const submission = Promise.withResolvers();
  const finishSubmission = Promise.withResolvers();
  let cancelled;
  const jobAt = (stage, extra = {}) => ({
    kind: 'improvement',
    stage,
    updatedAt,
    target,
    scanId,
    ...extra,
    id: extra.id ?? 'improvement',
  });
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path === '/api/dashboard/events') return route.abort();
    if (path === '/api/repositories') {
      return route.fulfill({ json: [{ id: repository, mode: 'github' }] });
    }
    if (path.endsWith('/improvements') && method === 'POST') {
      submission.resolve(route.request().postDataJSON());
      await finishSubmission.promise;
      job = jobAt('queued');
      return route.fulfill({ status: 202, json: { jobId: job.id } });
    }
    if (path === '/api/jobs/improvement' && method === 'DELETE') {
      cancelled = true;
      job = { ...job, cancelRequested: true };
      return route.fulfill({ json: { jobId: job.id } });
    }
    if (path.endsWith('/activity')) {
      return route.fulfill({ json: { entries: job ? [job] : [], next: null } });
    }
    if (path.endsWith('/coverage')) {
      return route.fulfill({
        json: {
          repository,
          mode: 'github',
          threshold: 80,
          jobs: job ? [job] : [],
          filePage: { after: null, next: null },
          scan: {
            id: scanId,
            sha,
            branch: baseBranch,
            files: [
              { path: target, lines, eligible: true, branches: { covered: 2, total: 4 }, pull },
              { path: longPath, lines, eligible: true },
            ],
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port);
  await page.getByRole('link', { name: repository }).click();
  const row = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: target }) });
  const rowHeight = () =>
    row.evaluate((element) => Math.round(element.getBoundingClientRect().height * 100) / 100);
  const action = (name) => row.getByRole('button', { name: name + ' ' + target, exact: true });
  const improve = action('Improve');
  await improve.waitFor();
  const previewAction = action('Preview for');
  await previewAction.waitFor();
  assert.equal(await previewAction.textContent(), 'Preview');
  const buttonStyle = (button) =>
    button.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        fill: style.backgroundColor,
        border: style.borderTopStyle,
        underline: style.textDecorationLine,
        height: element.getBoundingClientRect().height,
      };
    });
  const primary = await buttonStyle(improve);
  const secondary = await buttonStyle(previewAction);
  assert.notEqual(primary.fill, secondary.fill);
  assert.equal(primary.underline, 'none');
  assert.equal(secondary.underline, 'none');
  assert.equal(secondary.border, 'solid');
  assert.equal(primary.height, secondary.height);
  const lineMetric = row.getByText('Lines 66.7% (4/6)', { exact: true });
  const branchMetric = row.getByText('Branches 50% (2/4)', { exact: true });
  await lineMetric.waitFor();
  await branchMetric.waitFor();
  assert.equal(await row.getByText(/lines? uncovered/).count(), 0);
  await page.evaluate(() => document.fonts.ready);
  const linesBox = await lineMetric.boundingBox();
  const branchesBox = await branchMetric.boundingBox();
  const meterBox = await row.locator('.coverage-meter').boundingBox();
  const actionBox = await improve.boundingBox();
  assert.ok(
    actionBox.width <= 100,
    'the Improve button fits its label instead of reserving a wide slot',
  );
  const rowCenter = actionBox.y + actionBox.height / 2;
  assert.equal(linesBox.x, branchesBox.x, 'line and branch measurements share a left edge');
  assert.ok(Math.abs(meterBox.y + meterBox.height / 2 - rowCenter) < 1);
  assert.ok(meterBox.x >= linesBox.x + linesBox.width);
  assert.ok(branchesBox.y - (linesBox.y + linesBox.height) <= 3, 'metrics stay close together');
  assert.ok(Math.abs((linesBox.y + branchesBox.y + branchesBox.height) / 2 - rowCenter) < 1);
  assert.equal(await improve.getAttribute('title'), 'Generate a test and open a pull request');
  await verifyWrappedPath(page);
  await verifyColumnResizing(page, row);
  await page.setViewportSize({ width: 640, height: 900 });
  assert.equal((await improve.boundingBox()).y, (await previewAction.boundingBox()).y);
  const narrowMeter = await row.locator('.coverage-meter').boundingBox();
  const narrowMetrics = await lineMetric.boundingBox();
  assert.ok(narrowMeter.x >= narrowMetrics.x + narrowMetrics.width);
  await page.setViewportSize({ width: 1280, height: 900 });
  const originalHeight = await rowHeight();
  await improve.focus();
  await page.keyboard.press('Enter');
  try {
    assert.deepEqual(await submission.promise, { scanId, path: target });
    await action('Submitting…').waitFor();
    assert.equal(await rowHeight(), originalHeight, 'submitting');
  } finally {
    finishSubmission.resolve();
  }

  await action('Queued').waitFor();
  assert.equal(await rowHeight(), originalHeight);
  await row.getByRole('button', { name: 'Cancel job for ' + target }).click();
  await row.getByText('Cancellation requested', { exact: true }).waitFor();
  assert.ok(cancelled);
  assert.equal(await rowHeight(), originalHeight);

  for (const stage of ['Preparing', 'Measuring', 'Generating', 'Verifying', 'Publishing']) {
    job = jobAt(stage.toLowerCase(), { id: 'later-job' });
    await action(stage).waitFor();
    assert.equal(await rowHeight(), originalHeight, stage);
  }

  job = jobAt('failed', { id: 'later-job', reason: 'Test suite failed. '.repeat(52).trim() });
  await action('Retry').waitFor();
  assert.equal(await rowHeight(), originalHeight, 'failed');
  const details = row.getByRole('button', { name: 'Failure details for ' + target });
  await details.focus();
  await page.keyboard.press('Enter');
  const failedEntry = page.locator('[data-activity-id="later-job"]');
  await failedEntry.waitFor();
  await page.waitForFunction(() => document.activeElement?.dataset.activityId === 'later-job');
  await details.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.dataset.activityId === 'later-job');

  job = jobAt('preview ready', {
    id: 'later-job',
    result: { sha, before: lines, after },
  });
  await row.getByRole('button', { name: 'View test preview' }).waitFor();
  assert.equal(await rowHeight(), originalHeight, 'preview ready');

  pull = {
    state: 'open',
    url,
    before: lines,
    after,
    baseSha: sha,
    baseBranch,
    verifiedBaseBranch: baseBranch,
    headSha,
    verifiedHeadSha: headSha,
    hasPreviousPull: true,
  };
  job = jobAt('PR opened', { id: 'later-job', prUrl: url });
  const link = row.getByRole('link', { name: /View pull request #12/ });
  await link.waitFor();
  assert.equal(await rowHeight(), originalHeight, 'PR opened');
  await row.getByText('+2 lines proposed → 100%', { exact: true }).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.getByRole('separator', { name: /Resize .* divider/ }).count(), 0);
  await verifyWrappedPath(page);
  const history = action('History for');
  await history.waitFor();
  const geometry = await row.evaluate((element) => {
    const [, coverage, meter, improvement] = element.cells;
    const bounds = improvement.getBoundingClientRect();
    const link = improvement.querySelector('a').getBoundingClientRect();
    const history = improvement.querySelector('button').getBoundingClientRect();
    return {
      belowCoverage: bounds.top >= coverage.getBoundingClientRect().bottom,
      meterBesideCoverage:
        meter.getBoundingClientRect().left >= coverage.getBoundingClientRect().right,
      actionsAligned: Math.abs(link.top + link.height / 2 - (history.top + history.height / 2)) < 1,
      actionsFit: history.right <= bounds.right && bounds.right <= innerWidth,
    };
  });
  assert.deepEqual(geometry, {
    belowCoverage: true,
    meterBesideCoverage: true,
    actionsAligned: true,
    actionsFit: true,
  });
  await history.focus();
  assert.equal(await history.evaluate((element) => element.matches(':focus-visible')), true);
});
