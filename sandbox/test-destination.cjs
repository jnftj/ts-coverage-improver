const { runChild } = require('./child.cjs');
const { safeRepositoryPath } = require('./path.cjs');
const { lstatSync, mkdirSync, writeFileSync } = require('node:fs');
const { basename, dirname, isAbsolute, join, relative, sep } = require('node:path');

function candidateDirectories(root, target, paths, tests, configs) {
  const tracked = new Set(paths.map((path) => join(root, path)));
  const sourceDir = dirname(join(root, target));
  const directories = new Set();
  const append = (dir) => {
    const path = relative(root, dir);
    if (isAbsolute(path) || path === '..' || path.startsWith('../')) return;
    if (!path.split(sep).includes('node_modules') && !tracked.has(dir)) directories.add(dir);
  };
  const appendLayout = (dir) => {
    append(dir);
    for (const name of ['__tests__', 'test', 'tests']) append(join(dir, name));
  };
  appendLayout(sourceDir);
  const distance = (dir) => relative(sourceDir, dir).split(sep).length;
  const existing = tests
    .filter((path) => tracked.has(path))
    .map(dirname)
    .sort((a, b) => distance(a) - distance(b) || a.localeCompare(b));
  for (const dir of existing) append(dir);
  for (const config of configs) {
    for (const dir of [config.rootDir, ...config.roots]) {
      if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) appendLayout(dir);
    }
  }
  return directories;
}

async function listTests(jest, args, timeout) {
  const output = await runChild(process.execPath, [jest, ...args, '--listTests'], {
    timeout,
    captureStdout: true,
  });
  const tests = JSON.parse(output);
  if (!Array.isArray(tests) || !tests.every((path) => typeof path === 'string'))
    throw Error('Invalid Jest test discovery report');
  return tests;
}

async function findTestDestination(
  root,
  jest,
  args,
  paths,
  tests,
  configs,
  { target, suffix },
  timeout,
) {
  const stem = basename(target).replace(/\.tsx?$/, '');
  const candidates = [];
  const directories = [...candidateDirectories(root, target, paths, tests, configs)]
    .slice(0, 128)
    .filter((dir) => {
      const existing = lstatSync(dir, { throwIfNoEntry: false });
      return !existing || existing.isDirectory();
    });
  const extensions = target.endsWith('.tsx') ? ['tsx', 'ts'] : ['ts'];
  for (const extension of extensions) {
    for (const name of [stem, `${stem}.coverage-${suffix}`]) {
      for (const dir of directories) {
        for (const kind of ['test', 'spec']) {
          const file = `${name}.${kind}.${extension}`;
          const path = join(dir, file);
          if (
            Buffer.byteLength(file) > 255 ||
            !safeRepositoryPath(relative(root, path)) ||
            lstatSync(path, { throwIfNoEntry: false })
          )
            continue;
          // Jest can crawl these probes in the disposable checkout.
          mkdirSync(dir, { recursive: true });
          writeFileSync(path, '', { flag: 'wx' });
          candidates.push(path);
        }
      }
    }
  }
  if (!candidates.length) return null;
  const found = new Set(await listTests(jest, args, timeout));
  const destination = candidates.find((path) => found.has(path));
  return destination ? relative(root, destination) : null;
}

module.exports = { findTestDestination, listTests };
