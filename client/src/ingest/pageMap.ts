// The text and page map of a paged source (pure). Pages are joined with a blank line; each page's
// range covers its own text only, so ranges are ascending, non-overlapping and inside the text, as
// validPages in worker/src/passages.ts requires.

export type PageRange = [number, number, string];

/** Fewer non-space characters than this and a page has no text of its own (a half-title, a figure). */
export const SCANNED_THRESHOLD = 40;
/** A page mostly covered by images with fewer characters than this is a scan with a stray text line (a database footer, a stamp). */
export const SCAN_TEXT_MAX = 100;
/** The share of a page that images must cover for it to count as scanned. */
export const SCAN_COVERAGE = 0.6;
/** A page whose characters are more than this share unreadable (U+FFFD, private use, control) is broken. */
const BROKEN_SHARE = 0.3;
/** In a document with at least this share of text pages, a lone image page is a cover, figure or notice, not a scan. */
const TEXT_DOCUMENT = 0.8;
const MAX_LABEL = 40;
const MAX_PAGES = 10_000;
const BAD = /[\uFFFD\uE000-\uF8FF\u0000-\u0008\u000B\u000E-\u001F]/gu;

/**
 * What a PDF page holds (BUILD-PLAN-4 phase 5): `text`; `scanned`, an image of text with no usable
 * text layer; `blank`, nothing to read (an empty page, a half-title, a figure); `broken`, a text layer
 * of unreadable characters. Scanned and broken pages are the ones offered to the vision model.
 */
export type PageClass = "text" | "scanned" | "blank" | "broken";

const visible = (text: string) => text.replace(/\s+/gu, "");

/** Share of a page's non-space characters that cannot be read. */
export function badShare(text: string): number {
  const chars = visible(text);
  return chars.length ? (chars.match(BAD)?.length ?? 0) / chars.length : 0;
}

/** Whether a page has so little text that its image coverage decides its class. */
export const needsCoverage = (text: string) => visible(text).length < SCAN_TEXT_MAX;

/** One page on its own, from its text and the share of it covered by images (0–1). */
export function classifyPage(text: string, coverage: number): PageClass {
  const chars = visible(text).length;
  if (chars >= SCANNED_THRESHOLD && badShare(text) > BROKEN_SHARE) return "broken";
  if (chars >= SCAN_TEXT_MAX) return "text";
  if (coverage >= SCAN_COVERAGE) return "scanned";
  return chars >= SCANNED_THRESHOLD ? "text" : "blank";
}

/**
 * Every page of a document. A lone image page with no text in a document that is otherwise text (a
 * cover, a full-page map, a database's copyright notice) is blank: scans come as whole documents or
 * runs of pages.
 */
export function classifyPages(pages: Array<{ text: string; coverage: number }>): PageClass[] {
  const classes = pages.map((p) => classifyPage(p.text, p.coverage));
  const textShare = classes.filter((c) => c === "text").length / Math.max(1, classes.length);
  if (textShare < TEXT_DOCUMENT) return classes;
  return classes.map((c, i) => (c === "scanned" && classes[i - 1] !== "scanned" && classes[i + 1] !== "scanned" && visible(pages[i]?.text ?? "").length < SCANNED_THRESHOLD ? "blank" : c));
}

/** The operator codes imageCoverage reads (pdf.js `OPS`). */
export interface CoverageOps {
  save: number;
  restore: number;
  transform: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
  paintImageXObject: number;
  paintInlineImageXObject: number;
  paintImageMaskXObject: number;
  paintImageXObjectRepeat: number;
}

/**
 * The share of a page (0–1) its images cover, from pdf.js's operator list. An image fills the unit
 * square under the current matrix, so its area is the matrix's determinant; only the determinant is
 * tracked, and areas are summed (overlaps count twice; the result is capped at 1).
 */
export function imageCoverage(fnArray: number[], argsArray: unknown[], ops: CoverageOps, view: number[]): number {
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = view;
  const pageArea = Math.abs((x1 - x0) * (y1 - y0));
  if (!pageArea) return 0;
  const det = (m: unknown) => (Array.isArray(m) && m.length >= 4 ? Number(m[0]) * Number(m[3]) - Number(m[1]) * Number(m[2]) : 1);
  const stack: number[] = [];
  let current = 1;
  let area = 0;
  fnArray.forEach((fn, i) => {
    const args = argsArray[i] as unknown[] | null;
    if (fn === ops.save) stack.push(current);
    else if (fn === ops.restore) current = stack.pop() ?? 1;
    else if (fn === ops.transform) current *= det(args);
    else if (fn === ops.paintFormXObjectBegin) {
      stack.push(current);
      current *= det(args?.[0]);
    } else if (fn === ops.paintFormXObjectEnd) current = stack.pop() ?? 1;
    else if (fn === ops.paintImageXObject || fn === ops.paintInlineImageXObject || fn === ops.paintImageMaskXObject) area += Math.abs(current);
    else if (fn === ops.paintImageXObjectRepeat) {
      const [, sx = 1, sy = 1, positions = []] = (args ?? []) as [unknown, number, number, number[]];
      area += Math.abs(current * sx * sy) * Math.floor(positions.length / 2);
    }
  });
  return Math.min(1, area / pageArea);
}

/** A rectangle in a PDF page's own units: [left, bottom, right, top]. */
export type Box = [number, number, number, number];

/** A picture smaller than this share of its page is a logo, an icon or an ornament. */
export const PICTURE_SHARE = 0.1;
/** Boxes this close (in points) are strips or tiles of one picture. */
const PICTURE_GAP = 3;
/** A page made of more images than this is a drawing in pieces, not pictures to read. */
const MAX_IMAGES = 400;

/** Where a page's images are drawn, from pdf.js's operator list: the bounds of the unit square under each image's matrix. */
export function imageBoxes(fnArray: number[], argsArray: unknown[], ops: CoverageOps): Box[] {
  type Matrix = [number, number, number, number, number, number];
  const times = (m: Matrix, by: unknown): Matrix => {
    const n = by as ArrayLike<number> | null | undefined;
    if (!n || n.length < 6) return m;
    const [a, b, c, d, e, f] = Array.from(n) as Matrix;
    return [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]];
  };
  const start: Matrix = [1, 0, 0, 1, 0, 0];
  const stack: Matrix[] = [];
  const boxes: Box[] = [];
  let m = start;
  fnArray.forEach((fn, i) => {
    const args = argsArray[i] as unknown[] | null;
    if (fn === ops.save) stack.push(m);
    else if (fn === ops.restore || fn === ops.paintFormXObjectEnd) m = stack.pop() ?? start;
    else if (fn === ops.transform) m = times(m, args);
    else if (fn === ops.paintFormXObjectBegin) {
      stack.push(m);
      m = times(m, args?.[0]);
    } else if (fn === ops.paintImageXObject || fn === ops.paintInlineImageXObject || fn === ops.paintImageMaskXObject) {
      const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]];
      const ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
      boxes.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    }
  });
  return boxes;
}

/**
 * The pictures on a page whose words, if they have any, are not in the page's text: large enough to
 * read (a screenshot, a photographed page), with no text of the PDF's own over them. A scan with a
 * text layer and a background behind the text are therefore not pictures. Top of the page first.
 */
export function unreadPictures(images: Box[], items: Array<{ str?: string; transform?: number[]; width?: number }>, view: number[]): Box[] {
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = view;
  const pageArea = Math.abs((x1 - x0) * (y1 - y0));
  if (!pageArea || images.length > MAX_IMAGES) return [];
  const boxes = images
    .map(([l, b, r, t]): Box => [Math.max(l, x0), Math.max(b, y0), Math.min(r, x1), Math.min(t, y1)])
    .filter(([l, b, r, t]) => r > l && t > b);
  for (let i = 0; i < boxes.length; ) {
    const a = boxes[i] as Box;
    const j = boxes.findIndex((b, k) => k > i && b[0] <= a[2] + PICTURE_GAP && b[2] >= a[0] - PICTURE_GAP && b[1] <= a[3] + PICTURE_GAP && b[3] >= a[1] - PICTURE_GAP);
    if (j < 0) i++;
    else {
      const b = boxes.splice(j, 1)[0] as Box;
      boxes[i] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
      // The grown box may now reach one already passed.
      i = 0;
    }
  }
  return boxes
    .filter((box) => {
      const [l, b, r, t] = box;
      if ((r - l) * (t - b) < PICTURE_SHARE * pageArea) return false;
      const over = items.reduce((n, item) => {
        const x = (item.transform?.[4] ?? NaN) + (item.width ?? 0) / 2;
        const y = item.transform?.[5] ?? NaN;
        return x >= l && x <= r && y >= b && y <= t ? n + visible(item.str ?? "").length : n;
      }, 0);
      return over < SCANNED_THRESHOLD;
    })
    .sort((a, b) => b[3] - a[3] || a[0] - b[0]);
}

/** Pictures by page (1-based), without those drawn in the same place on most pages: a letterhead, a slide background. */
export function documentPictures(pages: Box[][]): Array<{ page: number; box: Box }> {
  const key = (box: Box) => box.map((v) => Math.round(v / 4)).join();
  const seen = new Map<string, number>();
  for (const boxes of pages) for (const k of new Set(boxes.map(key))) seen.set(k, (seen.get(k) ?? 0) + 1);
  const template = (box: Box) => {
    const n = seen.get(key(box)) ?? 0;
    return n >= 3 && n > pages.length / 2;
  };
  return pages.flatMap((boxes, i) => boxes.filter((box) => !template(box)).map((box) => ({ page: i + 1, box })));
}

/** A page label the Worker accepts: 1–40 characters, no control characters; else the page number. */
export function cleanLabel(label: string | null | undefined, index: number): string {
  const cleaned = (label ?? "").replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, MAX_LABEL).trim();
  return cleaned || String(index + 1);
}

export function buildPageMap(pageTexts: string[], labels?: Array<string | null> | null): { text: string; pages: PageRange[] } {
  const parts: string[] = [];
  const pages: PageRange[] = [];
  let length = 0;
  pageTexts.forEach((raw, index) => {
    const page = raw.replace(/\r\n?/gu, "\n").trim();
    if (parts.length && page) {
      parts.push("\n\n");
      length += 2;
    }
    const start = length;
    if (page) {
      parts.push(page);
      length += page.length;
    }
    pages.push([start, length, cleanLabel(labels?.[index], index)]);
  });
  return { text: parts.join(""), pages: pages.length > MAX_PAGES ? [] : pages };
}

/** Text of one pdf.js page from its text items: an item ending a line adds a newline. */
export function pageTextFromItems(items: Array<{ str?: string; hasEOL?: boolean }>): string {
  let text = "";
  for (const item of items) {
    if (typeof item.str === "string") text += item.str;
    if (item.hasEOL) text += "\n";
  }
  // Some PDFs carry NUL characters in their text layer; they are never meant to be read.
  return text.replace(/\u0000/gu, "");
}

/** One line of a PDF page: its text, whether a line break followed it, and its tallest item's height. */
export interface TextLine {
  text: string;
  eol: boolean;
  height: number;
}

/** A page's lines from pdf.js text items (an item ending a line closes it). */
export function pageLines(items: Array<{ str?: string; hasEOL?: boolean; height?: number; transform?: number[] }>): TextLine[] {
  const lines: TextLine[] = [];
  let line: TextLine = { text: "", eol: false, height: 0 };
  for (const item of items) {
    if (typeof item.str === "string" && item.str) {
      line.text += item.str.replace(/\u0000/gu, "");
      if (item.str.trim()) line.height = Math.max(line.height, item.height || Math.hypot(item.transform?.[2] ?? 0, item.transform?.[3] ?? 0));
    }
    if (item.hasEOL) {
      line.eol = true;
      lines.push(line);
      line = { text: "", eol: false, height: 0 };
    }
  }
  if (line.text) lines.push(line);
  return lines;
}

/** A page's text from its lines; lines in `headings` (index → level 1–3) start with "# ", "## " or "### ". */
export function linesText(lines: TextLine[], headings?: Map<number, number>): string {
  return lines.map((line, i) => `${headings?.has(i) ? `${"#".repeat(headings.get(i) as number)} ` : ""}${line.text}${line.eol ? "\n" : ""}`).join("");
}

/** Outline entries that name sections, not pages: JSTOR-style "p. 110" and "image 3" bookmarks are left out. */
export function usableOutline(outline?: Array<{ title: string; page: number; level: number }> | null): Array<{ title: string; page: number; level: number }> {
  const entries = (outline ?? []).filter((e) => !/^\s*(p\.|pp\.|page|image|img|fig\.?|figure|plate)\s*\[?[\divxlc]+\]?\s*$/iu.test(e.title) && fold(e.title).length >= 2);
  return entries;
}

/**
 * Where an outline entry's title is set: [page index, line index] of a line on its page or the next
 * whose text is the title, or begins it, alone or joined with the line after (a title set on two lines).
 */
export function matchOutlineEntry(pages: TextLine[][], entry: { title: string; page: number }, taken?: Array<Map<number, number>>): [number, number] | null {
  const want = fold(entry.title);
  for (const p of [entry.page - 1, entry.page]) {
    const lines = pages[p];
    if (!lines) continue;
    for (let i = 0; i < lines.length; i++) {
      if (taken?.[p]?.has(i)) continue;
      const one = fold((lines[i] as TextLine).text);
      if (one.length < 2) continue;
      const two = one + fold(lines[i + 1]?.text ?? "");
      if (one === want || two === want || (want.startsWith(one) && one.length >= Math.min(12, want.length)) || (two.length > one.length && want.startsWith(two) && two.length >= Math.min(12, want.length))) return [p, i];
    }
  }
  return null;
}

const fold = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const HEADING_SIZE = 1.2;
const MAX_HEADING = 90;

/**
 * Heading lines of a document, per page (line index → level). From the PDF's own outline when it has
 * one (a line on the entry's page that matches its title), else by type size, after pdf2md's
 * DetectHeaders: lines set at least 1.2 times the body size, short, not a sentence, and not repeated
 * as a running head; the largest size is level 1, the next level 2, the rest level 3.
 */
export function detectHeadings(pages: TextLine[][], outline?: Array<{ title: string; page: number; level: number }> | null): Array<Map<number, number>> {
  const found = pages.map(() => new Map<number, number>());
  const entries = usableOutline(outline);
  if (entries.length >= 3) {
    let matched = 0;
    for (const entry of entries) {
      const at = matchOutlineEntry(pages, entry, found);
      if (at) {
        found[at[0]]?.set(at[1], Math.min(3, Math.max(1, entry.level)));
        matched++;
      }
    }
    if (matched >= Math.ceil(entries.length / 2)) return found;
    for (const map of found) map.clear();
  }
  const weight = new Map<number, number>();
  const repeats = new Map<string, number>();
  for (const lines of pages) {
    for (const line of lines) {
      const size = Math.round(line.height * 2) / 2;
      if (size > 0) weight.set(size, (weight.get(size) ?? 0) + line.text.length);
    }
    for (const key of new Set(lines.map((l) => fold(l.text)).filter(Boolean))) repeats.set(key, (repeats.get(key) ?? 0) + 1);
  }
  const body = [...weight.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  if (!body) return found;
  const candidate = (line: TextLine) => {
    const text = line.text.trim();
    return line.height >= body * HEADING_SIZE && text.length >= 2 && text.length <= MAX_HEADING && /\p{L}/u.test(text) && !/[.,;:]$/u.test(text) && (repeats.get(fold(text)) ?? 0) < 3;
  };
  const sizes = [...new Set(pages.flatMap((lines) => lines.filter(candidate).map((l) => Math.round(l.height * 2) / 2)))].sort((a, b) => b - a);
  pages.forEach((lines, p) => {
    const marks = lines.flatMap((line, i) => (candidate(line) ? [i] : []));
    // A page set mostly in large type (a title page, a poster) has no headings to find.
    if (marks.length > 6) return;
    for (const i of marks) {
      const previous = found[p]?.get(i - 1);
      // A heading wrapped onto a second line of the same size stays one heading.
      if (previous !== undefined && Math.abs((lines[i - 1]?.height ?? 0) - (lines[i]?.height ?? 0)) < 0.5) continue;
      found[p]?.set(i, Math.min(3, sizes.indexOf(Math.round((lines[i] as TextLine).height * 2) / 2) + 1));
    }
  });
  return found;
}

/** A plausible document title from PDF metadata, or null ("Microsoft Word - draft.docx", file names and blanks are not). */
export function metadataTitle(title: unknown): string | null {
  if (typeof title !== "string") return null;
  const t = title.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim();
  if (t.length < 4 || t.length > 300 || !/\p{L}{2}/u.test(t)) return null;
  if (/^(untitled|microsoft (word|powerpoint)|document\d*$|title$|layout \d|pii:|doi:|10\.\d{4,9}[/@])/iu.test(t)) return null;
  if (/\.(docx?|pdf|indd|tex|dvi|qxd|rtf|odt|pages)$/iu.test(t) || /^[\w-]+$/u.test(t) && /\d/u.test(t)) return null;
  // Typesetters' job names: "Lit&Ling 17/3 267-287 Final", "Proof 2".
  if (/\b\d+\/\d+\b.*\d+[-–]\d+|\b(final|proof|draft)\s*\d*$/iu.test(t)) return null;
  return t;
}
