import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Problem } from '../domain/errors';
import { dockerEnvironment } from './docker-environment';

const exec = promisify(execFile);

async function cleanupDocker(args: string[], timeout: number) {
  try {
    return await exec('docker', args, { env: dockerEnvironment(), timeout });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'EACCES')
      throw new Problem('execution', 'Docker CLI is missing or cannot be executed.');
    throw new Problem('transient', 'Docker cleanup is unavailable. Waiting to retry.');
  }
}

export interface WorkerScratchSpace {
  readonly dir: string;
  packages(): string;
  checkout(): string;
  reserveContainer(): string;
  releaseContainer(name: string): Promise<void>;
}

// Only the process holding this database's exclusive worker lock may recover this directory.
export class WorkerResources implements WorkerScratchSpace {
  readonly dir: string;
  constructor(dataDir: string) {
    this.dir = join(dataDir, 'worker-scratch');
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }
  packages() {
    return mkdtempSync(join(this.dir, 'packages-'));
  }
  checkout() {
    return mkdtempSync(join(this.dir, 'checkout-'));
  }
  reserveContainer() {
    const name = 'tscoverage-' + randomUUID();
    writeFileSync(join(this.dir, name), '', { flag: 'wx', mode: 0o600 });
    return name;
  }
  async releaseContainer(name: string) {
    // Verify the label before removing. Leave the receipt for recovery if Docker is unavailable.
    const { stdout } = await cleanupDocker(
      [
        'ps',
        '-aq',
        '--no-trunc',
        '--filter',
        'name=^/' + name + '$',
        '--filter',
        'label=tscoverage.run=' + name,
      ],
      10000,
    );
    const id = stdout.trim();
    if (id) await cleanupDocker(['rm', '-f', id], 15000);
    rmSync(join(this.dir, name), { force: true });
  }
  async recover() {
    const names = readdirSync(this.dir);
    for (const name of names.filter((n) => /^tscoverage-[a-f\d-]{36}$/.test(n)))
      await this.releaseContainer(name);
    for (const name of names.filter((n) => /^(packages|checkout)-[\w-]+$/.test(n)))
      rmSync(join(this.dir, name), { recursive: true, force: true });
  }
}
