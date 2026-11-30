import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
  renameSync,
} from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const { values: options, positionals } = parseArgs({
  options: {
    base: { type: 'string' },
    list: { type: 'boolean' },
    'checks-only': { type: 'boolean' },
    record: { type: 'boolean' },
  },
  allowPositionals: true,
});
const modes = [options.list, options['checks-only'], options.record].filter(Boolean);
if (modes.length > 1 || positionals.length !== (options.record ? 2 : 0)) {
  throw Error('See docs/reviews/procedure.md for review:pr options.');
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const tree = git('write-tree');
const receiptDir = resolve(git('rev-parse', '--git-path', 'tscoverage-reviews'));
const receipt = join(receiptDir, tree + '.json');
const catalog = git('show', tree + ':docs/reviews/requirements.md');
const names = [...catalog.matchAll(/\.\.\/\.\.\/\.agents\/skills\/([\w-]+)\/SKILL\.md/g)].map(
  (m) => m[1],
);
if (!names.length || new Set(names).size !== names.length)
  throw Error('Invalid requirement skill catalog');
const discovered = git('ls-tree', '-d', '--name-only', tree + ':.agents/skills')
  .split('\n')
  .sort();
if (names.slice().sort().join() !== discovered.join())
  throw Error('Catalog and staged skills differ');

function validate(reviews) {
  if (!Array.isArray(reviews) || reviews.length !== names.length)
    throw Error('Supply one verdict per requirement');
  for (const name of names) {
    const entries = reviews.filter((r) => r.skill === name);
    if (entries.length !== 1) throw Error('Missing or duplicate review for ' + name);
    const { verdict, evidence } = entries[0];
    if (verdict !== 'pass')
      throw Error('Unresolved requirement: ' + name + ' (' + verdict + '). ' + evidence);
    if (typeof evidence !== 'string' || !evidence.trim())
      throw Error('Missing review evidence for ' + name);
  }
}
function save(reviews) {
  validate(reviews);
  mkdirSync(receiptDir, { recursive: true, mode: 0o700 });
  const temp = receipt + '.' + process.pid;
  writeFileSync(temp, JSON.stringify({ tree, reviews }, null, 2), { mode: 0o600 });
  renameSync(temp, receipt);
}
if (options.record) {
  const [reviewedTree, findings] = positionals;
  if (reviewedTree !== tree)
    throw Error('Index changed. Review the current git write-tree before recording verdicts.');
  const reviews = JSON.parse(readFileSync(findings, 'utf8'));
  save(reviews);
  console.log('Recorded ' + names.length + ' requirement verdicts for ' + tree);
  process.exit(0);
}
if (options.list) {
  console.log(tree + '\n' + names.join('\n'));
  process.exit(0);
}

const dir = mkdtempSync(join(tmpdir(), 'tscoverage-review-'));
const snapshot = join(dir, 'source');
mkdirSync(snapshot);
try {
  // Pin even if a second Git process changes the real index during the review.
  const indexEnv = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
  execFileSync('git', ['read-tree', tree], { env: indexEnv });
  execFileSync('git', ['checkout-index', '--all', '--prefix=' + snapshot + sep], { env: indexEnv });
  const notes = existsSync(receipt) ? JSON.parse(readFileSync(receipt, 'utf8')) : null;
  if (notes) {
    if (notes.tree !== tree) throw Error('Receipt belongs to another tree');
    validate(notes.reviews);
  }
  // Use the PR's merge base so the review includes earlier commits on this branch.
  const baseTree = options['checks-only'] || notes ? null : reviewBaseTree();
  const env = {};
  for (const key of [
    'PATH',
    'HOME',
    'TMPDIR',
    'DOCKER_HOST',
    'DOCKER_CONTEXT',
    'DOCKER_CONFIG',
    'SYSTEMROOT',
  ])
    if (process.env[key]) env[key] = process.env[key];
  writeFileSync(join(dir, 'verdicts.json'), JSON.stringify(notes?.reviews ?? []));
  // The child receives neither operator credentials nor the parent Git index.
  execFileSync(process.execPath, ['scripts/review/run.mjs', join(dir, 'verdicts.json')], {
    cwd: snapshot,
    env,
    stdio: 'inherit',
  });
  if (git('write-tree') !== tree) throw Error('Staged tree changed during review');
  if (baseTree) {
    const reviewSource = join(dir, 'review-source');
    mkdirSync(reviewSource);
    execFileSync('git', ['checkout-index', '--all', '--prefix=' + reviewSource + sep], {
      env: indexEnv,
    });
    const { reviewWithCodex } = await import(
      pathToFileURL(join(reviewSource, 'scripts/review/agent.mjs'))
    );
    const tracked = execFileSync('git', ['ls-tree', '-r', '--name-only', '-z', tree], {
      encoding: 'utf8',
    })
      .split('\0')
      .filter(Boolean);
    const changes = git('diff', '--name-status', baseTree, tree);
    const changedPaths = execFileSync(
      'git',
      ['diff', '--no-renames', '--name-only', '-z', baseTree, tree],
      { encoding: 'utf8' },
    )
      .split('\0')
      .filter(Boolean);
    const baseFile = join(receiptDir, baseTree + '.json');
    const previous = existsSync(baseFile) ? JSON.parse(readFileSync(baseFile, 'utf8')) : null;
    const reviewerEnv = { PATH: env.PATH, HOME: env.HOME };
    if (process.env.CODEX_HOME) reviewerEnv.CODEX_HOME = process.env.CODEX_HOME;
    let reviews;
    try {
      reviews = reviewWithCodex({
        snapshot: reviewSource,
        dir,
        tracked,
        changes,
        changedPaths,
        previous,
        names,
        env: reviewerEnv,
      });
    } catch (error) {
      throw Error(
        'Automatic qualitative review failed. Use a signed-in Codex CLI or record this tree’s in-session review. ' +
          error.message.split('\n')[0],
        { cause: error },
      );
    }
    if (git('write-tree') !== tree) throw Error('Staged tree changed during qualitative review');
    validate(reviews);
    save(reviews);
    for (const result of reviews) console.log(result.verdict, result.skill, '—', result.evidence);
  }
  console.log('Reviewed staged tree ' + tree);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

function reviewBaseTree() {
  const originMain = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'origin/main^{commit}']);
  const target = options.base ?? (originMain.status === 0 ? 'origin/main' : 'HEAD');
  const base = git('rev-parse', '--verify', '--end-of-options', target + '^{commit}');
  return git('rev-parse', git('merge-base', 'HEAD', base) + '^{tree}');
}
