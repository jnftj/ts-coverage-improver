import { posix } from 'node:path';
import { Problem } from '../domain/errors';
import { safePath } from '../domain/paths';
import type { Tree } from './ports';

export function testDestination(
  tree: Tree,
  path: string,
  suffix: string,
  suggested?: string | null,
) {
  if (!suggested)
    throw new Problem(
      'execution',
      'Jest did not discover a new TypeScript test beside the target or in a test directory',
    );
  const destination = safePath(suggested);
  const stem = posix.basename(path).replace(/\.tsx?$/, '');
  const names = [stem, `${stem}.coverage-${suffix}`];
  const extensions = path.endsWith('.tsx')
    ? ['.test.tsx', '.spec.tsx', '.test.ts', '.spec.ts']
    : ['.test.ts', '.spec.ts'];
  if (
    !names.some((name) =>
      extensions.some((extension) => posix.basename(destination) === name + extension),
    ) ||
    destination.split('/').includes('node_modules') ||
    !availablePath(tree, destination)
  )
    throw new Problem('execution', 'Jest returned an invalid generated test path');
  return destination;
}
export function availablePath(tree: Tree, destination: string) {
  const candidate = destination.toLowerCase();
  return ![...tree.keys()].some((path) => {
    const existing = path.toLowerCase();
    return (
      candidate === existing ||
      candidate.startsWith(existing + '/') ||
      existing.startsWith(candidate + '/')
    );
  });
}
