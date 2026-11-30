import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { get } from 'node:http';
import { Observable } from 'rxjs';
import { RepositoryDirectory } from '../src/application/repositories';
import { SqliteStore } from '../src/infrastructure/sqlite';
import { Problem } from '../src/domain/errors';
import { createApi } from '../src/presentation/http';
import { DashboardEvents } from '../src/presentation/dashboard-events';

test('the loopback dashboard serves clients without login and rejects cross-origin writes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-loopback-'));
  const store = new SqliteStore(dir);
  const directory = new RepositoryDirectory(store, 80);
  const ui = join(dir, 'public');
  mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<title>Coverage</title>');
  mkdirSync(join(ui, 'assets'));
  writeFileSync(join(ui, 'assets', 'index-aBcDef_1.js'), 'export {};');
  writeFileSync(join(ui, 'assets', 'plain.js'), 'export {};');
  const app = await createApi(directory, ui);
  t.after(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const shell = await fetch(base);
  assert.equal(shell.headers.get('cache-control'), 'no-store');
  assert.equal(await shell.text(), '<title>Coverage</title>');
  const hashed = await fetch(base + '/assets/index-aBcDef_1.js');
  assert.equal(hashed.status, 200);
  assert.equal(hashed.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  const etag = hashed.headers.get('etag');
  assert.ok(etag);
  const unchanged = await app.inject({
    url: '/assets/index-aBcDef_1.js',
    headers: { 'if-none-match': etag },
  });
  assert.equal(unchanged.statusCode, 304);
  assert.equal(unchanged.headers['cache-control'], 'public, max-age=31536000, immutable');
  const missing = await fetch(base + '/assets/missing-aBcDef_1.js');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
  assert.equal((await missing.json()).code, 'http_404');
  const plain = await fetch(base + '/assets/plain.js');
  assert.equal(plain.headers.get('cache-control'), 'no-store');
  const initial = await fetch(base + '/api/repositories');
  assert.equal(initial.status, 200);
  assert.equal(initial.headers.get('set-cookie'), null);
  assert.equal(initial.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(base + '/auth/session')).status, 404);
  for (const legacy of [
    '/repositories',
    '/jobs/missing',
    '/github/connection',
    '/dashboard/events',
  ]) {
    assert.equal((await fetch(base + legacy)).status, 404);
  }
  assert.equal(
    (
      await fetch(base + '/api/repositories/demo%2Fshared/coverage-target', {
        method: 'POST',
        headers: {
          origin: base,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ threshold: 90 }),
      })
    ).status,
    404,
  );
  const foreignHost = await new Promise<number | undefined>((resolve, reject) => {
    get(base + '/api/repositories', { headers: { Host: 'elsewhere.example' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(foreignHost, 403);
  const add = (origin: string) =>
    fetch(base + '/api/repositories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ url: 'demo/shared' }),
    });
  const denied = await add('https://elsewhere.example');
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), {
    code: 'origin_denied',
    message: 'Use the local dashboard origin',
  });
  assert.deepEqual(directory.list(), []);
  const saved = await add(base);
  assert.equal(saved.status, 201);
  assert.equal(saved.headers.get('set-cookie'), null);
  const coverage = await fetch(base + '/api/repositories/demo%2Fshared/coverage');
  assert.equal(coverage.status, 200);
  assert.equal((await coverage.json()).jobs[0].stage, 'queued');
  const longId = 'demo/' + 'a'.repeat(100);
  assert.equal(
    (
      await fetch(base + '/api/repositories', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          origin: base,
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify({ url: longId }),
      })
    ).status,
    201,
  );
  assert.equal(
    (await fetch(base + '/api/repositories/' + encodeURIComponent(longId) + '/coverage')).status,
    200,
  );
});

test('dashboard maps application failures and logs unexpected errors with their stack', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-http-errors-'));
  const store = new SqliteStore(dir);
  const directory = new RepositoryDirectory(store, 80);
  let failure: Error;
  directory.list = () => {
    throw failure;
  };
  const failures: unknown[] = [];
  const app = await createApi(directory, undefined, undefined, undefined, undefined, {
    log(_level, event, _fields, error) {
      if (event === 'dashboard.request_failed') failures.push(error);
    },
  });
  t.after(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  await app.listen(0, '127.0.0.1');
  const url = (await app.getUrl()) + '/api/repositories';
  for (const [code, status] of [
    ['execution', 502],
    ['transient', 503],
    ['github-auth', 401],
  ] as const) {
    failure = new Problem(code, 'Boundary problem');
    const response = await fetch(url);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { code, message: 'Boundary problem' });
  }
  failure = new Error('Unexpected dashboard failure');
  const response = await fetch(url);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    code: 'http_500',
    message: 'Internal Server Error',
  });
  assert.ok(failures.includes(failure));
  assert.ok(failure.stack?.includes('\n    at '));
});

test(
  'a dashboard SSE disconnect releases the change subscription',
  { timeout: 5000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'coverage-sse-'));
    const store = new SqliteStore(dir);
    let disconnected!: () => void;
    const teardown = new Promise<void>((resolve) => {
      disconnected = resolve;
    });
    const events = new DashboardEvents(
      new Observable<void>((subscriber) => {
        subscriber.next();
        return disconnected;
      }),
    );
    const app = await createApi(
      new RepositoryDirectory(store, 80),
      undefined,
      undefined,
      undefined,
      events,
    );
    const abort = new AbortController();
    t.after(async () => {
      abort.abort();
      await app.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });
    await app.listen(0, '127.0.0.1');
    const url = (await app.getUrl()) + '/api/dashboard/events';
    const response = await fetch(url, { signal: abort.signal });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let data = '';
    while (!data.includes('data: refresh')) {
      const next = await reader.read();
      assert.equal(next.done, false);
      data += decoder.decode(next.value, { stream: true });
    }
    abort.abort();
    await teardown;
  },
);
