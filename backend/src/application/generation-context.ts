import { posix } from 'node:path';
import { FileCoverage } from '../domain/coverage';
import { Problem } from '../domain/errors';
import type { Tree } from './ports';
import { truncateUtf8 } from './text';

export interface CandidateInspector {
  inspect(content: string, target: string, destination: string): void;
  imports(source: string): string[];
  assertFunctionGain(source: string, before: FileCoverage, after: FileCoverage): void;
}

const sourceBudget = 40_000;
const dependencyBudget = 12_000;

function sourceWindows(source: string, uncovered: readonly number[]) {
  const lines = source.split(/\r?\n/);
  const ranges: { start: number; end: number }[] = [];
  for (const line of [...new Set([1, ...uncovered])].sort((a, b) => a - b)) {
    if (line < 1 || line > lines.length) continue;
    const start = Math.max(1, line - 12);
    const end = Math.min(lines.length, line + 12);
    const previous = ranges.at(-1);
    // Keep individual excerpts bounded even when an entire large function is uncovered.
    if (previous && start <= previous.end + 1 && end - previous.start < 65) previous.end = end;
    else ranges.push({ start: Math.max(start, (previous?.end ?? 0) + 1), end });
  }
  const selected =
    ranges.length <= 8
      ? ranges
      : ranges.filter(
          (_, index) =>
            index === 0 ||
            Math.floor((index * 7) / (ranges.length - 1)) !==
              Math.floor(((index - 1) * 7) / (ranges.length - 1)),
        );
  const excerptLimit = 5_000;
  let remaining = sourceBudget;
  const excerpts: string[] = [];
  const includedLines = new Set<number>();
  for (const { start, end } of selected) {
    let size = Buffer.byteLength(`\nLines ${start}–${end}:\n`);
    const window: string[] = [];
    for (let line = start; line <= end; line++) {
      const text = lines[line - 1] + '\n';
      size += Buffer.byteLength(text);
      if (size > Math.min(remaining, excerptLimit)) break;
      window.push(text);
      includedLines.add(line);
    }
    if (!window.length) continue;
    const excerpt = `\nLines ${start}–${start + window.length - 1}:\n` + window.join('');
    excerpts.push(excerpt);
    remaining -= Buffer.byteLength(excerpt);
  }
  return {
    source: excerpts.join(''),
    uncovered: uncovered.filter((line) => includedLines.has(line)),
  };
}

function localDependencies(tree: Tree, path: string, imports: string[]) {
  const dependencies: { path: string; source: string }[] = [];
  const seen = new Set<string>();
  let remaining = dependencyBudget;
  for (const fileName of imports) {
    if (remaining <= 0 || dependencies.length === 6) break;
    if (!fileName.startsWith('./') && !fileName.startsWith('../')) continue;
    const relative = posix.normalize(posix.join(posix.dirname(path), fileName));
    if (relative === '..' || relative.startsWith('../')) continue;
    const stem = relative.replace(/\.[cm]?jsx?$/, '');
    const candidates = [
      relative,
      ...['.ts', '.tsx', '.js', '.jsx'].flatMap((suffix) => [
        stem + suffix,
        posix.join(stem, 'index' + suffix),
      ]),
    ];
    const resolved = candidates.find(
      (candidate) => /\.[cm]?[jt]sx?$/.test(candidate) && tree.has(candidate),
    );
    if (!resolved || seen.has(resolved)) continue;
    const contents = tree.get(resolved);
    if (!contents) continue;
    const excerpt = truncateUtf8(contents.toString(), Math.min(remaining, 3000));
    dependencies.push({ path: resolved, source: excerpt });
    seen.add(resolved);
    remaining -= Buffer.byteLength(excerpt);
  }
  return dependencies;
}

export function generationContext(
  tree: Tree,
  path: string,
  uncovered: number[],
  imports?: CandidateInspector['imports'],
) {
  const target = tree.get(path);
  if (!target) throw new Problem('execution', 'The measured source could not be read: ' + path);
  const source = target.toString();
  const dependencies = localDependencies(tree, path, imports?.(source) ?? []);
  const shortenedSource = target.length > sourceBudget;
  return {
    ...(shortenedSource ? sourceWindows(source, uncovered) : { source, uncovered }),
    ...(shortenedSource && { shortenedSource: true as const }),
    ...(dependencies.length && { dependencies }),
  };
}

export function generatedTest(output: string) {
  const trimmed = output.trim();
  const fenced =
    /^```(?:ts|typescript|tsx|js|javascript|jsx)?[^\S\r\n]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
  const content = fenced?.[1] ?? output;
  if (
    !content.trim() ||
    content.includes('\0') ||
    Buffer.byteLength(content) > 64_000 ||
    /^\s*```/m.test(content)
  )
    throw new Problem('candidate', 'Generator returned an invalid test file');
  return content;
}
