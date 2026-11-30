import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const sandbox = resolve(__dirname, '../../../../sandbox');

export function runnerImageTag(directory = sandbox) {
  const hash = createHash('sha256');
  const inputs = readdirSync(directory)
    .filter((name) => name === 'Dockerfile' || name.endsWith('.cjs'))
    .sort();
  for (const name of inputs) {
    const content = readFileSync(join(directory, name));
    hash.update(JSON.stringify([name, content.length]));
    hash.update(content);
  }
  return 'tscoverage-runner:' + hash.digest('hex').slice(0, 16);
}

if (require.main === module) {
  if (process.argv.includes('--tag')) console.log(runnerImageTag());
  else
    execFileSync('docker', ['build', '-t', runnerImageTag(), '--target', 'runner', sandbox], {
      stdio: 'inherit',
    });
}
