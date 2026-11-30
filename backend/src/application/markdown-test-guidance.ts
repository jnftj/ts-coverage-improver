export const markdownExcerptBytes = 2048;

const testTopic =
  /\b(?:tests?|testing|jest|vitest|mocha|playwright|assertions?|mocking)\b|\b__tests__\b|\.(?:test|spec)\.[cm]?[jt]sx?\b/i;
const testCalls =
  /\b(?:describe|expect|beforeEach|afterEach|test|it)(?:\.(?:each|only|skip))?\s*\(/;
const testPattern =
  /\b(?:table[- ]driven|fake timers?|arrange[- ,]+act[- ,]+assert)\b|\b(?:describe|test|it)\.each\b/i;
const directive =
  /\b(?:use|using|prefer|avoid|never|always|must|should|follow|name|place|keep|put|store|write|add|group|wrap|nest|structure|organi[sz]e|verify|assert|cover|mock|import|co-?locat(?:e|ed)|liv(?:e|es)|belongs?|sits?|requires?)\b/i;
const executionOnly = /^(?:run|execute|invoke|install)\b|^\$?\s*`?(?:npm|npx|pnpm|yarn|bun)\b/i;
const reportingOnly = /\b(?:coverage|passing|failing)\b.*\b\d+(?:\.\d+)?\s*%/i;

type Heading = { level: number; text: string };
type Fence = { marker: string; info: string; lines: string[] };

function readHeading(line: string, paragraph: string[]) {
  const [, marks, heading] = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line) ?? [];
  if (marks && heading) return { level: marks.length, text: heading, inline: true };
  if (!paragraph.length) return;
  const underline = /^ {0,3}(=+|-+)\s*$/.exec(line)?.[1];
  if (underline)
    return { level: underline.startsWith('=') ? 1 : 2, text: paragraph.join(' '), inline: false };
}

function closesFence(fence: Fence, marker?: string, info?: string) {
  return (
    marker &&
    info !== undefined &&
    marker[0] === fence.marker[0] &&
    marker.length >= fence.marker.length &&
    !info.trim()
  );
}

function scanSections(
  markdown: string,
  onParagraph: (text: string, headings: readonly Heading[]) => void,
  onFence: (fence: Fence) => void,
) {
  const headings: Heading[] = [];
  let paragraph: string[] = [];
  let fence: Fence | undefined;

  function flushParagraph() {
    onParagraph(paragraph.join(' ').trim(), headings);
    paragraph = [];
  }

  for (const line of markdown.split(/\r?\n/)) {
    const [, marker, info] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (fence) {
      if (closesFence(fence, marker, info)) {
        onFence(fence);
        fence = undefined;
      } else {
        fence.lines.push(line);
      }
      continue;
    }
    if (marker && info !== undefined) {
      flushParagraph();
      fence = { marker, info: info.trim(), lines: [] };
      continue;
    }

    const heading = readHeading(line, paragraph);
    if (heading) {
      if (heading.inline) flushParagraph();
      paragraph = [];
      while ((headings.at(-1)?.level ?? 0) >= heading.level) headings.pop();
      headings.push(heading);
      continue;
    }

    const text = line.trim();
    if (!text || /^\s*(?:(?:[-+*]|\d+[.)])\s+|\|)/.test(line)) flushParagraph();
    if (text) paragraph.push(text);
  }
  flushParagraph();
}

function givesTestGuidance(text: string, headings: readonly Heading[]) {
  const prose = text.replace(/^(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '');
  if (!prose || executionOnly.test(prose) || reportingOnly.test(prose)) return false;
  return (
    testCalls.test(prose) ||
    (directive.test(prose) &&
      (testTopic.test(prose) ||
        testPattern.test(prose) ||
        headings.some(({ text }) => testTopic.test(text))))
  );
}

export function markdownTestGuidance(markdown: string): string {
  const excerpts = new Set<string>();
  let remainingBytes = markdownExcerptBytes;

  function append(text: string) {
    if (excerpts.has(text)) return;
    const size = Buffer.byteLength(text) + (excerpts.size ? 2 : 0);
    if (size > remainingBytes) return;
    excerpts.add(text);
    remainingBytes -= size;
  }

  scanSections(
    markdown,
    (text, headings) => {
      if (givesTestGuidance(text, headings)) append(text);
    },
    ({ marker, info, lines }) => {
      const example = lines.join('\n');
      if (/^(?:[jt]sx?|javascript|typescript)?$/i.test(info) && testCalls.test(example))
        append(`${marker}${info}\n${example}\n${marker}`);
    },
  );
  return [...excerpts].join('\n\n');
}
