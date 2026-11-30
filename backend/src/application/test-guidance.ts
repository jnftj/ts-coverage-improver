import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { Tree } from './ports';
import { markdownExcerptBytes, markdownTestGuidance } from './markdown-test-guidance';

export type GuidanceDocument = { path: string; text: string };
export type RepositoryGuidance = { fingerprint: string; documents: GuidanceDocument[] };

const guidanceNames = [
  'agents.override.md',
  'agents.md',
  'testing.md',
  'context.md',
  'contributing.md',
];
const repositoryWideGuides = new Set(['docs/testing.md', '.github/contributing.md']);
const guidanceBudgetBytes = 12_288;

export function collectTestGuidance(tree: Tree): RepositoryGuidance {
  const paths = [...tree.keys()]
    .filter((path) => posix.extname(path).toLowerCase() === '.md')
    .sort();
  const hash = createHash('sha256');
  const documents: GuidanceDocument[] = [];
  for (const path of paths) {
    const content = tree.get(path)!;
    const explicit = guidanceNames.includes(posix.basename(path).toLowerCase());
    let text = '';
    if (!content.includes(0) && isUtf8(content)) {
      text = markdownTestGuidance(content.toString('utf8'));
      if (!text && explicit) {
        text = new TextDecoder()
          .decode(content.subarray(0, markdownExcerptBytes), {
            stream: content.length > markdownExcerptBytes,
          })
          .trim();
      }
    }
    if (explicit || text) hash.update(JSON.stringify([path, content.length])).update(content);
    if (text) documents.push({ path, text });
  }
  return { fingerprint: hash.digest('hex'), documents };
}

export function selectTestGuidance(
  guidance: RepositoryGuidance,
  source: string,
  destination: string,
): GuidanceDocument[] {
  const applicable = guidance.documents
    .map((document) => {
      const priority = guidanceNames.indexOf(posix.basename(document.path).toLowerCase());
      const directory = posix.dirname(document.path);
      const inScope =
        directory === '.' ||
        source.startsWith(directory + '/') ||
        destination.startsWith(directory + '/');
      const repositoryWide =
        priority === -1 || repositoryWideGuides.has(document.path.toLowerCase());
      const depth = inScope && directory !== '.' ? directory.split('/').length : 0;
      const rank = priority === -1 ? guidanceNames.length : priority;
      return { document, applicable: inScope || repositoryWide, depth, rank };
    })
    .filter(({ applicable }) => applicable)
    .sort(
      (a, b) => Number(a.rank > 1) - Number(b.rank > 1) || b.depth - a.depth || a.rank - b.rank,
    );

  let bytes = 2;
  const selected: GuidanceDocument[] = [];
  for (const { document } of applicable) {
    const size = Buffer.byteLength(JSON.stringify(document)) + Number(selected.length > 0);
    if (bytes + size > guidanceBudgetBytes) continue;
    selected.push(document);
    bytes += size;
  }
  return selected;
}
