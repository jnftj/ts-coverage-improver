import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { Generator, SourceHost as Repository } from '../src/application/ports';
import { Problem } from '../src/domain/errors';
import { relativeTestImport } from '../src/infrastructure/generation-prompt';

export class Fixture implements Repository, Generator {
  private readonly tree = new Map<string, Buffer>();
  private readonly sha: string;
  constructor(root: string) {
    const dir = mkdtempSync(join(tmpdir(), 'parcel-rules-'));
    try {
      for (const path of [
        'package.json',
        'package-lock.json',
        'tsconfig.json',
        'src/postage.ts',
        'src/zone.ts',
        'src/label.ts',
        'src/parcel.test.ts',
      ]) {
        const content = readFileSync(join(root, 'fixture', path));
        this.tree.set(path, content);
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), content);
      }
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
          cwd: dir,
          env: {
            PATH: process.env.PATH,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_AUTHOR_NAME: 'Fixture',
            GIT_AUTHOR_EMAIL: 'fixture@localhost',
            GIT_COMMITTER_NAME: 'Fixture',
            GIT_COMMITTER_EMAIL: 'fixture@localhost',
            GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
            GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
          },
        });
      git('init', '-q', '-b', 'main');
      git('add', '.');
      git('commit', '-qm', 'Parcel rules fixture');
      this.sha = git('rev-parse', 'HEAD').toString().trim();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  async head() {
    return { branch: 'main', sha: this.sha };
  }
  async checkout(sha: string) {
    if (sha !== this.sha) throw new Problem('conflict', 'Fixture revision changed');
    return new Map(this.tree);
  }
  async generate({ path, destination = path }: { path: string; destination?: string }) {
    const importPath = relativeTestImport(path, destination);
    const tests: Record<string, string> = {
      'src/postage.ts': `import { postage } from '${importPath}';\n\ntest('rejects non-positive weights', () => {\n  expect(() => postage(0)).toThrow(RangeError);\n});\n\ntest('charges the heavy parcel rate above two kilos', () => {\n  expect(postage(3)).toBe(8);\n});\n`,
      'src/zone.ts': `import { zone } from '${importPath}';\n\ntest('distinguishes domestic and international destinations', () => {\n  expect(zone('GB1')).toBe('domestic');\n  expect(zone('FR1')).toBe('international');\n});\n`,
      'src/label.ts': `import { label } from '${importPath}';\n\ntest('uses a fallback for a blank label', () => {\n  expect(label('  ')).toBe('UNKNOWN');\n});\n`,
    };
    if (!tests[path]) throw new Problem('execution', 'No fixture response for this file');
    return tests[path];
  }
  async publish() {
    return null;
  }
}
