import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { dashboardOriginAllowed } from '../src/presentation/dashboard-origin';
import { createApi } from '../src/presentation/http';

test('live dashboard mutations require a local origin even from clients without fetch metadata', () => {
  const host = '127.0.0.1:4317';
  const origin = 'http://' + host;
  assert.equal(dashboardOriginAllowed('GET', { host }, true), true);
  assert.equal(dashboardOriginAllowed('POST', { host }, true), false);
  assert.equal(dashboardOriginAllowed('POST', { host, origin }, true), true);
  assert.equal(
    dashboardOriginAllowed('PATCH', { host, origin: 'http://localhost:4317' }, true),
    false,
  );
  assert.equal(
    dashboardOriginAllowed('DELETE', { host, origin, 'sec-fetch-site': 'cross-site' }, true),
    false,
  );
  assert.equal(dashboardOriginAllowed('GET', { host: 'remote.example' }, true), false);
});

test('a direct unauthenticated originless mutation is denied before reaching the repository store', async (t) => {
  let reached = false;
  const api = await createApi(
    () => {
      reached = true;
      throw new Error('Directory is deliberately unavailable');
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
  );
  t.after(() => api.close());
  await api.init();
  const denied = await api.inject({
    method: 'POST',
    url: '/api/repositories',
    headers: { host: 'localhost' },
    payload: { url: 'https://github.com/demo/repo' },
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(reached, false);
});
