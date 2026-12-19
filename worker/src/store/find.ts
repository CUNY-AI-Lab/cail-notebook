// "Find in sources" snippets: about 200 characters of a passage around its first matching word, with
// every match marked. Matching folds case and diacritics, as the FTS tokenizer does.

const SNIPPET = 200;
const WORD = /[\p{L}\p{N}]/u;

/** Each character folded on its own (so indexes line up with the original). */
function fold(text: string): string {
  let out = "";
  for (const ch of text) {
    const folded = ch.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    // Keep one code unit per original code unit, so offsets match.
    out += folded.length === ch.length ? folded : ch.length === 1 ? (folded[0] ?? ch) : ch;
  }
  return out;
}

/** Whole-word matches of `terms` in `text`: [from, to) pairs, in order, not overlapping. */
export function matchRanges(text: string, terms: string[]): Array<[number, number]> {
  const folded = fold(text);
  const ranges: Array<[number, number]> = [];
  for (const term of terms) {
    const needle = fold(term);
    if (!needle) continue;
    for (let at = folded.indexOf(needle); at >= 0; at = folded.indexOf(needle, at + 1)) {
      const before = folded[at - 1];
      const after = folded[at + needle.length];
      if ((before && WORD.test(before)) || (after && WORD.test(after))) continue;
      ranges.push([at, at + needle.length]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] < last[1]) continue;
    merged.push(range);
  }
  return merged;
}

/** A snippet of `passage` around its first match, and the matches inside it. */
export function snippetFor(passage: string, terms: string[]): { snippet: string; marks: Array<[number, number]> } {
  const text = passage.replace(/\s+/gu, " ");
  const all = matchRanges(text, terms);
  const first = all[0]?.[0] ?? 0;
  let start = Math.max(0, first - 80);
  let end = Math.min(text.length, start + SNIPPET);
  start = Math.max(0, end - SNIPPET);
  // Cut at word boundaries.
  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space >= 0 && space < first) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end);
    if (space > first) end = space;
  }
  const lead = start > 0 ? "…" : "";
  const tail = end < text.length ? "…" : "";
  const snippet = `${lead}${text.slice(start, end).trim()}${tail}`;
  const shift = lead.length - start - (text.slice(start, end).length - text.slice(start, end).trimStart().length);
  const marks = all.filter(([from, to]) => from >= start && to <= end).map(([from, to]) => [from + shift, to + shift] as [number, number]);
  return { snippet, marks };
}
