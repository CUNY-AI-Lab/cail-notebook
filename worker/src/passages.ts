// Text normalisation and passage splitting (plan section 2.4). Pure functions: no I/O, no clock.
// A passage is a small, citable range of a source's text (3–5 sentences, about 120 tokens). Ranges
// tile the normalised text exactly: no gaps, no overlaps, first starts at 0, last ends at its length.

/** [startChar, endChar, label]: a page (or a transcript timestamp) of the text. */
export type PageRange = [number, number, string];

export interface Passage {
  seq: number;
  start: number;
  end: number;
  page: string | null;
  heading: string | null;
  tokens: number;
}

export const TARGET_TOKENS = 120;
export const MAX_TOKENS = 200;
const MAX_HEADING_CHARS = 120;

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff66-\uff9f]/gu;

/** Rough token count: characters ÷ 4, CJK characters ÷ 2. Whitespace alone counts as nothing. */
export function estimateTokens(text: string): number {
  if (!/\S/u.test(text)) return 0;
  const cjk = text.match(CJK)?.length ?? 0;
  return Math.ceil((text.length - cjk) / 4 + cjk / 2);
}

const SPACE = /[ \t\f\v\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]/u;
const DROP = /[\u0000-\u0008\u000e-\u001f\u007f\u200b-\u200d\u2028\u2029]/u;

/**
 * Normalises whitespace (CR/LF to LF, runs of spaces to one, no spaces at line ends or starts,
 * at most one blank line, no leading or trailing whitespace, control characters dropped) and
 * moves the page ranges with the text. Input pages must be ascending and non-overlapping.
 */
export function normalise(input: string, pages: PageRange[] = []): { text: string; pages: PageRange[] } {
  const out: string[] = [];
  // map[i]: the output offset at which input character i lands (or would land).
  const map = new Int32Array(input.length + 1);
  let length = 0;
  let pendingSpace = false;
  let pendingNewlines = 0;
  for (let i = 0; i < input.length; i++) {
    map[i] = length;
    let ch = input[i] as string;
    if (ch === "\r") {
      if (input[i + 1] === "\n") continue;
      ch = "\n";
    }
    if (ch === "\n") {
      pendingNewlines++;
      pendingSpace = false;
      continue;
    }
    if (SPACE.test(ch)) {
      if (pendingNewlines === 0) pendingSpace = true;
      continue;
    }
    if (DROP.test(ch)) continue;
    if (length > 0) {
      if (pendingNewlines > 0) {
        const n = Math.min(pendingNewlines, 2);
        out.push("\n".repeat(n));
        length += n;
      } else if (pendingSpace) {
        out.push(" ");
        length += 1;
      }
    }
    map[i] = length;
    pendingSpace = false;
    pendingNewlines = 0;
    out.push(ch);
    length += ch.length;
  }
  map[input.length] = length;
  const text = out.join("");
  const moved: PageRange[] = pages.map(([start, end, label]) => [map[start] ?? length, map[end] ?? length, label]);
  return { text, pages: moved };
}

/** Pages must be ascending, non-overlapping and inside the text; labels short. */
export function validPages(pages: unknown, textLength: number): pages is PageRange[] {
  if (!Array.isArray(pages) || pages.length > 10_000) return false;
  let previous = 0;
  for (const page of pages) {
    if (!Array.isArray(page) || page.length !== 3) return false;
    const [start, end, label] = page as [unknown, unknown, unknown];
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || typeof label !== "string") return false;
    if ((start as number) < previous || (end as number) < (start as number) || (end as number) > textLength) return false;
    if (label.length === 0 || label.length > 40 || /[\u0000-\u001f]/u.test(label)) return false;
    previous = end as number;
  }
  return true;
}

/** The label of the page containing `offset`, or of the nearest page before it. */
export function pageAt(pages: PageRange[], offset: number): string | null {
  let label: string | null = pages[0]?.[2] ?? null;
  for (const [start, end, name] of pages) {
    if (start > offset) break;
    label = name;
    if (offset < end) break;
  }
  return label;
}

interface Unit {
  start: number;
  end: number;
  tokens: number;
  heading: string | null;
}

function headingText(segment: string): string | null {
  const line = segment.trim();
  const markdown = /^#{1,6}\s+(\S.*)$/u.exec(line);
  if (markdown?.[1]) return markdown[1].trim().slice(0, MAX_HEADING_CHARS);
  return null;
}

/** A plain line that stands alone between blank lines and reads like a title, not a sentence. */
function looksLikeHeading(text: string, start: number, end: number): string | null {
  const segment = text.slice(start, end);
  const line = segment.trim();
  if (!line || line.includes("\n") || line.length > 90) return null;
  if (/[.!?。！？:;,…"”»)]$/u.test(line)) return null;
  if (!/^[\p{Lu}\p{N}]/u.test(line) || !/\p{L}/u.test(line)) return null;
  if (line.split(/\s+/u).length > 12) return null;
  const before = start === 0 || text.slice(Math.max(0, start - 2), start) === "\n\n";
  const after = end >= text.length || /\n\n$/u.test(segment) || text.slice(end, end + 1) === "\n" && /\n$/u.test(segment);
  return before && after ? line : null;
}

function sentenceSegments(text: string, language: string | undefined): Array<[number, number]> {
  let segmenter: Intl.Segmenter;
  try {
    segmenter = new Intl.Segmenter(language || "en", { granularity: "sentence" });
  } catch {
    segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  }
  const spans: Array<[number, number]> = [];
  for (const { index, segment } of segmenter.segment(text)) spans.push([index, index + segment.length]);
  return spans;
}

/** Cuts a span that alone exceeds MAX_TOKENS at whitespace (or anywhere, for unspaced scripts). */
function splitLong(text: string, start: number, end: number): Array<[number, number]> {
  const pieces: Array<[number, number]> = [];
  let at = start;
  while (at < end) {
    if (estimateTokens(text.slice(at, end)) <= MAX_TOKENS) {
      pieces.push([at, end]);
      break;
    }
    let cut = Math.min(end, at + MAX_TOKENS * 4);
    while (cut > at + 1 && estimateTokens(text.slice(at, cut)) > MAX_TOKENS) cut = at + Math.floor((cut - at) * 0.9);
    const space = text.lastIndexOf(" ", cut);
    const newline = text.lastIndexOf("\n", cut);
    const boundary = Math.max(space, newline);
    if (boundary > at + (cut - at) / 2) cut = boundary + 1;
    pieces.push([at, cut]);
    at = cut;
  }
  return pieces;
}

/** Lines with their trailing newlines: [start, end) spans that tile the text. */
function lines(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const pattern = /[^\n]*\n*/gu;
  for (const match of text.matchAll(pattern)) {
    if (match[0].length === 0) break;
    spans.push([match.index, match.index + match[0].length]);
  }
  return spans;
}

function units(text: string, language: string | undefined): Unit[] {
  const result: Unit[] = [];
  const push = (start: number, end: number, heading: string | null) => {
    const segment = text.slice(start, end);
    if (!/\S/u.test(segment) && result.length > 0) {
      // Whitespace alone joins the unit before it, so ranges still tile the text.
      (result[result.length - 1] as Unit).end = end;
      return;
    }
    const tokens = estimateTokens(segment);
    if (tokens <= MAX_TOKENS) {
      result.push({ start, end, tokens, heading });
      return;
    }
    for (const [a, b] of splitLong(text, start, end)) result.push({ start: a, end: b, tokens: estimateTokens(text.slice(a, b)), heading: null });
  };
  for (const [lineStart, lineEnd] of lines(text)) {
    const line = text.slice(lineStart, lineEnd);
    const heading = headingText(line) ?? looksLikeHeading(text, lineStart, lineEnd);
    if (heading) {
      push(lineStart, lineEnd, heading);
      continue;
    }
    for (const [a, b] of sentenceSegments(line, language)) push(lineStart + a, lineStart + b, null);
  }
  return result;
}

/**
 * Splits normalised text into passages: sentences packed to about TARGET_TOKENS and never more than
 * MAX_TOKENS; a heading starts a new passage and is carried by the passages after it; a passage of
 * some length ends at a page boundary so its page label is the page it is on.
 */
export function splitPassages(text: string, pages: PageRange[] = [], language?: string): Passage[] {
  if (!text) return [];
  const passages: Passage[] = [];
  let heading: string | null = null;
  let current: { start: number; end: number; tokens: number; heading: string | null; onlyHeading: boolean } | null = null;
  const close = () => {
    if (!current) return;
    passages.push({ seq: passages.length + 1, start: current.start, end: current.end, page: pageAt(pages, current.start), heading: current.heading, tokens: estimateTokens(text.slice(current.start, current.end)) });
    current = null;
  };
  const pageEnds = pages.map(([, end]) => end).filter((end) => end > 0 && end < text.length);
  const crossesPage = (from: number, to: number) => pageEnds.some((end) => end > from && end <= to);
  for (const unit of units(text, language)) {
    if (unit.heading) {
      close();
      heading = unit.heading;
      current = { start: unit.start, end: unit.end, tokens: unit.tokens, heading, onlyHeading: true };
      continue;
    }
    if (current && (current.tokens + unit.tokens > MAX_TOKENS || (!current.onlyHeading && current.tokens >= 30 && crossesPage(current.start, unit.start)))) close();
    if (!current) current = { start: unit.start, end: unit.end, tokens: unit.tokens, heading, onlyHeading: false };
    else {
      current.end = unit.end;
      current.tokens += unit.tokens;
      current.onlyHeading = false;
    }
    if (current.tokens >= TARGET_TOKENS) close();
  }
  close();
  // The first passage starts at 0 and the last ends at the text's end (whitespace was normalised away).
  if (passages[0]) passages[0].start = 0;
  const last = passages[passages.length - 1];
  if (last) last.end = text.length;
  return passages;
}
