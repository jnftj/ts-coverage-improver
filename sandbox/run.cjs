const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { runChild } = require('./child.cjs');
const restoreTree = require('./restore-tree.cjs');
async function main() {
  const [rawOptions, target, suffix] = process.argv.slice(2);
  const options = JSON.parse(rawOptions);
  const paths = await restoreTree(process.stdin);
  // Install the exact tarballs by integrity from a read-only mount, then restore the measured lockfile.
  const original = fs.readFileSync('package-lock.json');
  const lock = JSON.parse(original);
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path || pkg.inBundle === true) continue;
    const name = createHash('sha256').update(new URL(pkg.resolved).href).digest('hex');
    const tarball = '/packages/' + name + '.tgz';
    if (fs.existsSync(tarball)) pkg.resolved = 'file:' + tarball;
    else if (pkg.optional !== true) throw Error('Missing locked tarball');
  }
  fs.writeFileSync('package-lock.json', JSON.stringify(lock));
  await runChild(
    'npm',
    ['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--cache=/tmp/npm-cache'],
    { timeout: options.installTimeoutMs },
  );
  fs.writeFileSync('package-lock.json', original);
  await require('./measure.cjs')(
    paths,
    target === undefined ? undefined : { target, suffix },
    options,
  );
}
main().catch((error) => {
  process.stderr.write(error.message + '\n');
  process.exitCode = error.code === 'CHILD_KILLED' ? 137 : 20;
});
