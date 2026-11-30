import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHub } from '../src/infrastructure/github';
import { readGitCommit } from '../src/infrastructure/git-checkout';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Artifact } from '../src/domain/coverage';
import { JobRecord as Job, publicationFailure } from '../src/domain/job';
import { CoverageService } from '../src/application/service';
import { Worker } from '../src/application/worker';
import { SqliteStore } from '../src/infrastructure/sqlite';

test('read-only GitHub repositories can be scanned but fail before an improvement checkout', async () => {
  const calls: string[] = [];
  const github = new GitHub('demo/read-only', 'test', async (url) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    if (path.endsWith('/git/ref/heads/main')) return Response.json({ object: { sha: 'base' } });
    return Response.json({ default_branch: 'main', permissions: { push: false } });
  });
  await assert.rejects(github.head({ requirePush: true }), /no push access/);
  assert.deepEqual(calls, ['/repos/demo/read-only']);
  assert.deepEqual(await github.head(), { branch: 'main', sha: 'base' });
});

test('the improvement worker fails before checking out or generating against a read-only repository', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-readonly-'));
  const store = new SqliteStore(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const repo = 'demo/read-only';
  const target = 'src/counter.ts';
  const service = new CoverageService(repo, 80, 'github', store);
  const scan = store.enqueue(repo, 'scan');
  const claimed = store.claim(repo)!;
  store.update(claimed, 'measuring');
  store.finishScan(claimed, {
    id: scan.id,
    repo,
    sha: 'base',
    branch: 'main',
    measuredAt: new Date().toISOString(),
    files: [{ path: target, lines: { covered: 1, total: 2 }, uncovered: [2] }],
  });
  const adapter = new GitHub(repo, 'test', async () =>
    Response.json({ default_branch: 'main', permissions: { push: false } }),
  );
  const checkout = t.mock.method(adapter, 'checkout', async () => new Map<string, Buffer>());
  const measure = t.mock.fn(async () => ({ files: [], passed: [] }));
  const generate = t.mock.fn(async () => '');
  const publish = t.mock.fn(async () => null);
  const worker = new Worker(
    { store, repo, threshold: 80 },
    adapter,
    { measure },
    { generate },
    { publish },
  );
  const job = service.improve(scan.id, target);
  await worker.tick();
  const failed = store.get(job.id);
  assert.equal(failed?.stage, 'failed');
  assert.match(failed?.reason ?? '', /no push access/);
  for (const step of [checkout, measure, generate, publish]) assert.equal(step.mock.callCount(), 0);
});

test('resolution updates the same PR branch and recovers without a second push', async () => {
  const repo = 'acme/parcel';
  const url = 'https://github.com/' + repo + '/pull/1';
  const file = { path: 'src/a.ts', lines: { covered: 1, total: 2 }, uncovered: [2] };
  const artifact: Artifact = {
    sha: 'new-base',
    branch: 'trunk',
    before: file,
    after: { ...file, lines: { covered: 2, total: 2 } },
    threshold: 80,
    path: 'src/a.coverage-2.test.ts',
    content: 'verified test on the new base',
    resolution: { headSha: 'old-head', originalPath: 'src/a.coverage-1.test.ts' },
  };
  const job = { id: '2', url } as Job;
  const savedHead = 'resolved-head';
  const save = (sha: string) => {
    job.verifiedHeadSha = sha;
  };
  let head = 'old-head';
  let base = artifact.sha;
  let extraFile = false;
  let commits = 0;
  let pushes = 0;
  const github = new GitHub(repo, 'dummy', async (input, init) => {
    const request = new URL(String(input));
    const path = request.pathname.split('/repos/' + repo)[1];
    const body = () => JSON.parse(String(init?.body));
    if (path === '/pulls/1')
      return Response.json({
        state: 'open',
        html_url: url,
        base: { ref: 'trunk' },
        head: { ref: 'coverage/job-1', sha: head, repo: { full_name: repo } },
      });
    if (path === '/pulls/1/files')
      return Response.json([
        { filename: artifact.resolution!.originalPath, status: 'added' },
        ...(extraFile ? [{ filename: 'src/a.ts', status: 'modified' }] : []),
      ]);
    if (path === '') return Response.json({ default_branch: 'trunk' });
    if (path === '/git/ref/heads/trunk') return Response.json({ object: { sha: base } });
    if (path === '/git/commits/new-base') return Response.json({ tree: { sha: 'new-base-tree' } });
    if (path === '/git/trees') {
      assert.deepEqual(body(), {
        base_tree: 'new-base-tree',
        tree: [{ path: artifact.path, mode: '100644', type: 'blob', content: artifact.content }],
      });
      return Response.json({ sha: 'resolved-tree' });
    }
    if (path === '/git/commits') {
      assert.equal(body().tree, 'resolved-tree');
      assert.deepEqual(body().parents, ['old-head', 'new-base']);
      commits++;
      return Response.json({ sha: savedHead });
    }
    if (path === '/git/commits/' + savedHead)
      return Response.json({
        tree: { sha: 'resolved-tree' },
        parents: [{ sha: 'old-head' }, { sha: 'new-base' }],
      });
    if (path === '/git/refs/heads/coverage/job-1') {
      assert.equal(init?.method, 'PATCH');
      assert.deepEqual(body(), { sha: savedHead, force: false });
      assert.equal(job.verifiedHeadSha, savedHead);
      head = savedHead;
      pushes++;
      throw Error('Response lost after the ref advanced');
    }
    assert.fail('Unexpected GitHub route ' + path);
  });
  extraFile = true;
  await assert.rejects(github.publishResolution(job, artifact, save), /contains other changes/);
  extraFile = false;
  base = 'newer-base';
  await assert.rejects(github.publishResolution(job, artifact, save), /default branch changed/);
  base = artifact.sha;
  assert.equal(commits, 0);
  assert.equal(pushes, 0);
  await assert.rejects(github.publishResolution(job, artifact, save), /network request failed/);
  assert.deepEqual(await github.publishResolution({ ...job }, artifact, save), {
    url,
    state: 'open',
    headSha: savedHead,
    baseBranch: 'trunk',
  });
  head = 'concurrent-edit';
  await assert.rejects(github.publishResolution(job, artifact, save), /PR branch changed/);
  assert.equal(commits, 1);
  assert.equal(pushes, 1);
});

test('publishes the measured tree and recovers a lost PR response without a duplicate', async () => {
  const repo = 'acme/parcel',
    url = 'https://github.com/' + repo + '/pull/1';
  const file = { path: 'src/a.ts', lines: { covered: 1, total: 2 }, uncovered: [2] };
  const artifact: Artifact = {
    sha: 'base',
    branch: 'trunk',
    before: file,
    after: { ...file, lines: { covered: 2, total: 2 } },
    threshold: 80,
    coverageBudget: { before: 'unmet', after: 'unmet' },
    path: 'src/a.coverage-1.test.ts',
    content: 'verified bytes',
  };
  const job = { id: '1', target: 'src/a.ts', artifact } as Job;
  let proposalHead = 'proposal';
  let targetBranch = 'trunk';
  const checkpoint = (sha: string) => {
    job.verifiedHeadSha = sha;
  };
  const expected = { url, state: 'open', headSha: 'proposal', baseBranch: 'trunk' };
  const pull = () => ({
    state: 'open',
    html_url: url,
    base: { ref: targetBranch },
    head: { ref: 'coverage/job-1', sha: proposalHead, repo: { full_name: repo } },
  });
  let loseResponse = true;
  let loseRefResponse = false;
  let hasRef = false,
    hasPull = false,
    pulls = 0,
    deletedRefs = 0,
    refHead = 'proposal',
    head = 'base';
  const github = new GitHub(repo, 'dummy', async (input, init) => {
    const path = String(input).split('/repos/' + repo)[1];
    assert.ok(path !== undefined);
    const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (path === '/git/commits/base') return reply({ tree: { sha: 'base-tree' } });
    if (path === '/git/trees') {
      assert.deepEqual(JSON.parse(String(init!.body)), {
        base_tree: 'base-tree',
        tree: [{ path: artifact.path, mode: '100644', type: 'blob', content: artifact.content }],
      });
      return reply({ sha: 'proposed-tree' });
    }
    if (path === '/git/commits/proposal')
      return reply({ tree: { sha: 'proposed-tree' }, parents: [{ sha: 'base' }] });
    if (path.startsWith('/pulls?')) {
      const query = new URLSearchParams(path.split('?')[1]);
      assert.equal(query.get('head'), 'acme:coverage/job-1');
      assert.equal(query.get('sort'), 'created');
      assert.equal(query.get('direction'), 'asc');
      if (!hasPull || (query.has('base') && query.get('base') !== targetBranch)) return reply([]);
      // A second user-created PR can use the same head; creation order preserves our original URL.
      return reply([pull(), { ...pull(), html_url: url.replace('/1', '/2') }]);
    }
    if (path === '') return reply({ default_branch: 'trunk' });
    if (path === '/git/ref/heads/trunk') return reply({ object: { sha: head } });
    if (path === '/git/ref/heads/coverage/job-1') {
      if (hasRef && loseRefResponse) throw new Error('Worker interrupted after creating ref');
      return reply(hasRef ? { object: { sha: refHead } } : {}, hasRef ? 200 : 404);
    }
    if (path === '/git/refs/heads/coverage/job-1') {
      assert.equal(init?.method, 'DELETE');
      deletedRefs++;
      hasRef = false;
      return new Response(null, { status: 204 });
    }
    if (path === '/git/commits') return reply({ sha: 'proposal' });
    if (path === '/git/refs') {
      assert.equal(job.verifiedHeadSha, 'proposal');
      hasRef = true;
      if (loseRefResponse) throw new Error('Worker interrupted after creating ref');
      return reply({ object: { sha: 'proposal' } });
    }
    if (path === '/labels/coverage-improvement') return reply({}, 404);
    if (path === '/labels') {
      assert.equal(JSON.parse(String(init!.body)).name, 'coverage-improvement');
      return reply({});
    }
    if (path === '/issues/1/labels') {
      assert.deepEqual(JSON.parse(String(init!.body)), { labels: ['coverage-improvement'] });
      return reply([]);
    }
    if (path === '/pulls') {
      const { body } = JSON.parse(String(init!.body));
      assert.ok(
        body.includes(
          '<!-- tscoverage-file-encoded: ' + Buffer.from('src/a.ts').toString('base64url') + ' -->',
        ),
      );
      assert.match(body, /Verified proposal commit: `proposal`/);
      assert.match(
        body,
        /Repository Jest coverage budget: unmet on the base, unmet with this test/,
      );
      pulls++;
      hasPull = true;
      assert.equal(job.verifiedHeadSha, 'proposal');
      if (!loseResponse) return reply(pull());
      targetBranch = 'release'; // Retarget the PR before recovery observes the successful POST.
      throw Error('Response lost after creation');
    }
    throw Error('Unexpected route ' + path);
  });
  const retargeted = await github.publish(job, artifact, checkpoint);
  assert.deepEqual(retargeted, { ...expected, baseBranch: 'release' });
  assert.match(publicationFailure(job, retargeted, retargeted)!, /measured base branch/);
  // A new worker using the saved head and artifact must find the same retargeted PR.
  assert.deepEqual(await github.publish({ ...job }, artifact, checkpoint), retargeted);
  assert.equal(pulls, 1);
  head = 'new-main';
  targetBranch = 'trunk';
  assert.deepEqual(await github.publish(job, artifact, checkpoint), expected);
  assert.equal(pulls, 1);
  // A successful POST can already report the changed base or a different head.
  head = 'base';
  hasPull = false;
  loseResponse = false;
  targetBranch = 'release';
  const created = await github.publish(job, artifact, checkpoint);
  assert.deepEqual(created, retargeted);
  assert.match(publicationFailure(job, created, created)!, /measured base branch/);
  targetBranch = 'trunk';
  hasPull = false;
  proposalHead = 'unverified';
  const changed = { ...expected, headSha: proposalHead };
  assert.deepEqual(await github.publish(job, artifact, checkpoint), changed);
  assert.deepEqual(await github.publish(job, artifact, checkpoint), changed);
  assert.equal(pulls, 3);
  head = 'new-main';
  hasPull = false;
  refHead = 'external-edit';
  await assert.rejects(() => github.publish(job, artifact, checkpoint), /Stale base/);
  assert.equal(deletedRefs, 0, 'an edited branch must be kept');
  refHead = 'proposal';
  await assert.rejects(() => github.publish(job, artifact, checkpoint), /Stale base/);
  assert.equal(deletedRefs, 1, 'a stale retry cleans its orphaned proposal branch');
  assert.equal(hasRef, false);
  head = 'base';
  job.verifiedHeadSha = null;
  loseRefResponse = true;
  await assert.rejects(() => github.publish(job, artifact, checkpoint), /network request failed/);
  assert.equal(hasRef, true);
  assert.equal(hasPull, false);
  assert.equal(job.verifiedHeadSha, 'proposal');
  loseRefResponse = false;
  head = 'moved-after-interruption';
  await assert.rejects(() => github.publish(job, artifact, checkpoint), /Stale base/);
  assert.equal(deletedRefs, 2, 'the saved checkpoint identifies the orphan on restart');
  assert.equal(hasRef, false);
});

test('an empty GitHub repository fails without a transient retry', async () => {
  const github = new GitHub('acme/empty', undefined, async (input) =>
    String(input).endsWith('/git/ref/heads/main')
      ? Response.json({ message: 'Git Repository is empty.' }, { status: 409 })
      : Response.json({ default_branch: 'main' }),
  );
  await assert.rejects(github.head(), {
    code: 'execution',
    message: 'The GitHub repository is empty.',
  });
});

test('downloads the pinned revision and preserves the committed bytes and mode', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coverage-git-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', ...args],
      {
        cwd: directory,
        env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
        encoding: 'utf8',
      },
    ).trim();
  git('init', '--quiet', '--template=');
  writeFileSync(join(directory, '.gitattributes'), 'script.sh export-ignore\n');
  const script = join(directory, 'script.sh');
  const content = Buffer.from([0, 10, 13, 255]);
  writeFileSync(script, content);
  chmodSync(script, 0o755);
  git('add', '.');
  git('commit', '--quiet', '-m', 'Pinned revision');
  const pinned = git('rev-parse', 'HEAD');
  writeFileSync(script, 'different bytes');
  git('commit', '--quiet', '-am', 'Move branch');

  const checkout = await readGitCommit(directory, pinned);
  try {
    assert.deepEqual(checkout.get('script.sh'), content);
    assert.equal(checkout.executable?.('script.sh'), true);
    assert.equal(checkout.has('.gitattributes'), true);
  } finally {
    await checkout.close?.();
  }
  assert.throws(() => checkout.get('script.sh'), /ENOENT/);
});

test('GitHub rate limits retain the provider retry deadline', async () => {
  const api = new GitHub(
    'acme/parcel',
    'dummy',
    async () => new Response('{}', { status: 403, headers: { 'retry-after': '60' } }),
  );
  const earliest = Date.now() + 60000;
  await assert.rejects(
    api.head(),
    (err: { code?: string; retryAt?: number }) =>
      err.code === 'transient' && (err.retryAt ?? 0) >= earliest,
  );
});

test('open PR reconciliation rejects a partial result at its request limit', async () => {
  const fetcher = test.mock.fn(async () =>
    Response.json(Array.from({ length: 100 }, () => ({ head: { ref: 'unrelated-branch' } }))),
  );
  const github = new GitHub('demo/parcel', 'dummy', fetcher);
  await assert.rejects(github.openPulls(), /requires fewer than 1,000 open pull requests/);
  assert.equal(fetcher.mock.callCount(), 10);
});

test('finds open coverage PRs across pages with exact paths and supports pre-label PRs', async () => {
  const repo = 'demo/parcel';
  const pull = (id: number, body: string, ref: string, owner = repo) => ({
    html_url: 'https://github.com/demo/parcel/pull/' + id,
    body,
    base: { ref: 'release' },
    head: { sha: 'sha', ref, repo: { full_name: owner } },
  });
  const github = new GitHub(repo, 'dummy', async (input) => {
    const url = new URL(String(input));
    assert.equal(url.searchParams.get('state'), 'open');
    if (url.searchParams.get('page') === '1')
      return Response.json(Array.from({ length: 100 }, (_, i) => pull(i + 1, '', 'feature')));
    assert.equal(url.searchParams.get('page'), '2');
    return Response.json([
      pull(101, '<!-- tscoverage-file: src/A.ts -->', 'coverage/job-first'),
      pull(102, 'Generated tests for `lib/A.ts` on `older`.', 'coverage/job-old'),
      pull(103, '<!-- tscoverage-file: src/A.ts -->', 'coverage/job-other', 'fork/parcel'),
      pull(104, 'Edited body', 'coverage/job-local'),
    ]);
  });
  assert.deepEqual(
    (await github.openPulls()).map((p) => [p.jobId, p.target, p.baseBranch]),
    [
      ['first', 'src/A.ts', 'release'],
      ['old', 'lib/A.ts', 'release'],
      ['local', undefined, 'release'],
    ],
  );
});

test('a missing open PR is inspected for a confirmed merge into the default branch', async () => {
  const url = 'https://github.com/demo/bookings/pull/3';
  const response = {
    head: { sha: 'final' },
    state: 'closed',
    merged: true,
    base: { ref: 'trunk' },
  };
  const calls: string[] = [];
  const github = new GitHub('demo/bookings', 'test', async (input) => {
    const path = new URL(String(input)).pathname;
    calls.push(path);
    return Response.json(path.endsWith('/pulls/3') ? response : { default_branch: 'trunk' });
  });
  assert.deepEqual(await github.inspectPull(url), {
    state: 'merged',
    headSha: 'final',
    baseBranch: 'trunk',
  });
  response.base.ref = 'develop';
  assert.deepEqual(await github.inspectPull(url), {
    state: 'closed',
    headSha: 'final',
    baseBranch: 'develop',
  });
  response.merged = false;
  assert.deepEqual(await github.inspectPull(url), {
    state: 'closed',
    headSha: 'final',
    baseBranch: 'develop',
  });
  response.state = 'open';
  assert.deepEqual(await github.inspectPull(url), {
    state: 'open',
    headSha: 'final',
    baseBranch: 'develop',
  });
  assert.equal(calls.length, 6);
  await assert.rejects(github.inspectPull(url + '/untrusted'), /Invalid tracked/);
  assert.equal(calls.length, 6);
});

test('GitHub OAuth detects invalid credentials and checks the new saved login', async () => {
  const { GitHubLogin } = await import('../src/infrastructure/github-login.js');
  let token = 'expired-test-login';
  let calls = 0;
  const login = new GitHubLogin(
    async () => token,
    async (url, request) => {
      assert.equal(url, 'https://api.github.com/user');
      assert.equal((request?.headers as Record<string, string>).Authorization, 'Bearer ' + token);
      calls++;
      return new Response(null, { status: token === 'expired-test-login' ? 401 : 200 });
    },
  );
  assert.deepEqual(await login.check(), { state: 'sign-in-required' });
  assert.deepEqual(await login.check(), { state: 'sign-in-required' });
  assert.equal(calls, 1, 'the rejected credential should not keep hitting GitHub');
  token = 'renewed-test-login';
  assert.deepEqual(await login.check(), { state: 'connected', token });
  const github = new GitHub('demo/parcel', token, async () => new Response(null, { status: 401 }));
  await assert.rejects(github.head(), { code: 'github-auth' });
});
