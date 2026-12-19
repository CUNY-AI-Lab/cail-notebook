// Finds the cited passage among a PDF page's text items (phase 10), so it can be marked on the
// drawn page. Both sides are normalised the same way: case and compatibility forms folded (a
// ligature becomes its letters), soft hyphens and end-of-line hyphenation dropped, whitespace
// removed. The passage is found by its first and last 60 normalised characters.

import type { PageItem } from "../ingest/pdf";

const EDGE = 60;
/** Below this share of the passage, the match is not trusted and nothing is drawn. */
const MIN_COVER = 0.6;

/** The normalised text and, for each of its characters, the index of the original character. */
export function normalise(text: string): { norm: string; map: number[] } {
  let norm = "";
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\u00AD" || /\s/u.test(ch)) continue;
    // "exam-\nple" → "example": a hyphen between a letter and a line break that a letter follows.
    if ((ch === "-" || ch === "\u2010") && /\p{L}/u.test(text[i - 1] ?? "")) {
      let j = i + 1;
      while (j < text.length && /\s/u.test(text[j]!)) j++;
      if (j > i + 1 && /\n/u.test(text.slice(i + 1, j)) && /\p{L}/u.test(text[j] ?? "")) continue;
    }
    for (const out of ch.normalize("NFKC").toLowerCase()) {
      norm += out;
      map.push(i);
    }
  }
  return { norm, map };
}

/** Where the passage lies in the text, as original character offsets [start, end), or null. */
export function locate(passage: string, text: string): [number, number] | null {
  const p = normalise(passage).norm;
  if (p.length < 8) return null;
  const t = normalise(text);
  const head = p.slice(0, EDGE);
  const tail = p.slice(-EDGE);
  const start = t.norm.indexOf(head);
  if (start < 0) return null;
  const tailAt = t.norm.indexOf(tail, start);
  if (tailAt < 0) return null;
  const end = tailAt + tail.length;
  const span = end - start;
  if (span < MIN_COVER * p.length || span > p.length / MIN_COVER) return null;
  return [t.map[start]!, t.map[end - 1]! + 1];
}

/** The page's items joined as the extractor joins them (pageTextFromItems), with each item's offset. */
export function joinItems(items: Array<Pick<PageItem, "str" | "hasEOL">>): { text: string; starts: number[] } {
  let text = "";
  const starts: number[] = [];
  for (const item of items) {
    starts.push(text.length);
    text += item.str;
    if (item.hasEOL) text += "\n";
  }
  return { text, starts };
}

/**
 * Boxes to draw over the page for the passage: one per line of the items it covers, in canvas
 * pixels, or null when the passage cannot be found on the page.
 */
export function passageBoxes(passage: string, items: PageItem[]): Array<[number, number, number, number]> | null {
  const { text, starts } = joinItems(items);
  const found = locate(passage, text);
  if (!found) return null;
  const [from, to] = found;
  const covered = items.filter((item, i) => item.str.trim() && starts[i]! < to && starts[i]! + item.str.length > from);
  if (!covered.length) return null;
  const lines: Array<[number, number, number, number]> = [];
  for (const { box } of covered) {
    const middle = (box[1] + box[3]) / 2;
    // Same line: the box's middle within the line's height, and near it sideways (not across a column gap).
    const gap = 2 * (box[3] - box[1]);
    const line = lines.find((l) => middle > l[1] && middle < l[3] && box[0] < l[2] + gap && box[2] > l[0] - gap);
    if (line) {
      line[0] = Math.min(line[0], box[0]);
      line[1] = Math.min(line[1], box[1]);
      line[2] = Math.max(line[2], box[2]);
      line[3] = Math.max(line[3], box[3]);
    } else lines.push([...box]);
  }
  return lines;
}
