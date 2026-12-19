// Streaming citation rewriting (plan section 2.6, step 5). The model writes passage IDs in square
// brackets (or lenticular or fullwidth ones); an ID supplied this turn becomes a numbered chip [[cite:n]], any other ID is dropped and
// counted, and [no-source] becomes [[nosource]]. A marker split across chunks is held back until
// it is complete.
import type { Citation } from "../../shared/types";
import { NO_SOURCE } from "../../shared/citations";

export type CitationTarget = Omit<Citation, "marker">;

// Square brackets, and the lenticular (【】) and fullwidth (［］) ones some models write instead, or
// parentheses around IDs alone. Inside them gpt-oss-120b also writes zero-width spaces, a footnote
// caret (^S1.2), a "†L4-L9" line range after the ID (dropped) and passage ranges (S1.3‑S1.5 or S1.3‑5,
// any dash), which become one chip per passage supplied. Release harness, docs/eval/release-2026-12-19.md.
//
// Every pattern here is linear: a bracketed span is found with one bounded, negated character class,
// and its contents are parsed in code with an anchored pattern per ID. Model text can be steered by
// source text, so no pattern may backtrack without bound.
/** Opening and closing brackets must be of one family: square-like, or parentheses. */
const PARENS = "(（)）";
/** A bracketed span: an opening bracket, up to 400 characters with no bracket or line break, a closing one. */
const SPAN = /[[【［(（]([^[\]【】［］()（）\n]{1,400})[\]】］)）]/gu;
const PARTIAL = /[[【［(（][\sSs\d.,;no\-urce†L^‐‑–—\u200b\u2060\ufeff]{0,80}$/u;
const ZERO_WIDTH = /[\u200b\u2060\ufeff]/gu;
const NO_SOURCE_MARK = /^no[-‐‑–— ]source$/iu;
/** One ID: S<n>.<seq>, then a dagger suffix or a range, nothing else. */
const PIECE = /^\^?S(\d{1,4})\.(\d{1,6})(?:†(?:L?\d{1,6}(?:[-‐‑–—]L?\d{1,6})?|[A-Za-z]{1,24})|[ \t]{0,3}[-‐‑–—][ \t]{0,3}(?:S(\d{1,4})\.)?(\d{1,6}))?$/iu;
/** The most IDs one bracketed span may hold. */
const GROUP_MAX = 16;
/** The most passages one range may stand for. */
const RANGE_MAX = 12;
/** Text is rewritten in pieces of at most this many characters, split at line breaks (a span never crosses one). */
const REWRITE_SLICE = 20_000;
/** Placeholders for chips while the text around them is made safe: private-use code points a model's text never keeps. */
const MARK_OPEN = "\uE000";
const MARK_CLOSE = "\uE001";
const MARK = /\uE000(\d{1,6})\uE001/gu;
const MARKS = /[\uE000\uE001]/gu;

export class CitationRewriter {
  private buffer = "";
  readonly citations: Citation[] = [];
  private byId = new Map<string, number>();
  dropped = 0;
  /** Citations added since the last call to takeNew(). */
  private fresh: Citation[] = [];

  constructor(private readonly supplied: Map<string, CitationTarget>) {}

  private chip(id: string): string {
    const target = this.supplied.get(id);
    if (!target) {
      this.dropped++;
      return "";
    }
    let marker = this.byId.get(id);
    if (marker === undefined) {
      marker = this.citations.length + 1;
      this.byId.set(id, marker);
      const citation = { ...target, marker };
      this.citations.push(citation);
      this.fresh.push(citation);
    }
    return `[[cite:${marker}]]`;
  }

  /** One ID, or a range of passages in one source: a chip for each passage supplied this turn. */
  private chips(m: RegExpExecArray): string {
    const [, s, from, toSource, to] = m;
    const n = Number(s);
    if (to === undefined || (toSource !== undefined && Number(toSource) !== n)) return this.chip(`S${n}.${Number(from)}`);
    const first = Number(from);
    const last = Number(to);
    if (last < first || last - first >= RANGE_MAX) return this.chip(`S${n}.${first}`);
    // A range is the model's shorthand, not a claim about each passage in it: those not supplied are skipped, not counted.
    let out = "";
    for (let seq = first; seq <= last; seq++) if (this.supplied.has(`S${n}.${seq}`)) out += this.chip(`S${n}.${seq}`);
    return out;
  }

  /** What a bracketed span becomes: chips, the no-source mark, or null to leave it as written. */
  private span(open: string, inner: string): string | null {
    const content = inner.replace(ZERO_WIDTH, "").trim();
    const parenthesised = open === "(" || open === "（";
    if (!parenthesised && NO_SOURCE_MARK.test(content)) return NO_SOURCE;
    const pieces = content.split(/[,;]/u);
    if (pieces.length > GROUP_MAX) return null;
    const ids: RegExpExecArray[] = [];
    for (const piece of pieces) {
      const m = PIECE.exec(piece.trim());
      if (!m) return null;
      ids.push(m);
    }
    return ids.map((m) => this.chips(m)).join("");
  }

  private rewrite(text: string): string {
    let out = "";
    for (let at = 0; at < text.length; ) {
      const cut = text.length - at <= REWRITE_SLICE ? -1 : text.lastIndexOf("\n", at + REWRITE_SLICE);
      const end = text.length - at <= REWRITE_SLICE ? text.length : cut > at ? cut + 1 : at + REWRITE_SLICE;
      out += this.join(this.rewriteSlice(text.slice(at, end)));
      at = end;
    }
    return out;
  }

  /** The last character emitted, so a bracket at the start of the next piece cannot join one at its end. */
  private tail = "";

  /** A piece of output after earlier ones: a zero-width space keeps two brackets of one kind from meeting across pieces. */
  private join(out: string): string {
    if (!out) return out;
    const sep = (this.tail === "[" && out[0] === "[") || (this.tail === "]" && out[0] === "]") ? "\u200b" : "";
    this.tail = out.at(-1) as string;
    return sep + out;
  }

  /**
   * Chips go in as placeholders first; then the text around them loses any run of brackets (so a
   * model cannot write a chip, nor make one out of its own brackets next to a real one); then the
   * placeholders become chips.
   */
  private rewriteSlice(text: string): string {
    const made: string[] = [];
    const marked = text.replace(MARKS, "").replace(SPAN, (whole, inner: string) => {
      const open = whole[0] as string;
      if (PARENS.includes(open) !== PARENS.includes(whole.at(-1) as string)) return whole;
      const chips = this.span(open, inner);
      if (chips === null) return whole;
      made.push(chips);
      return `${MARK_OPEN}${made.length - 1}${MARK_CLOSE}`;
    });
    const safe = marked
      .replace(/\[{2,}/gu, "[")
      .replace(/\]{2,}/gu, "]")
      // A bracket against a chip would make a run of brackets with it.
      .replace(/\[(?=\uE000)/gu, "")
      .replace(/(\uE001)\]/gu, "$1");
    return safe.replace(MARK, (_m, i: string) => made[Number(i)] ?? "");
  }

/** Adds streamed text; returns what can be emitted now. */
  push(chunk: string): string {
    this.buffer += chunk;
    const partial = PARTIAL.exec(this.buffer);
    const cut = partial ? partial.index : this.buffer.length;
    const ready = this.buffer.slice(0, cut);
    this.buffer = this.buffer.slice(cut);
    return this.rewrite(ready);
  }

  /** Emits whatever is held back. */
  flush(): string {
    const rest = this.buffer;
    this.buffer = "";
    return this.rewrite(rest);
  }

  takeNew(): Citation[] {
    const out = this.fresh;
    this.fresh = [];
    return out;
  }
}

/** Turns stored chips back into passage IDs for the model's history. */
export function chipsToIds(content: string, citations: Citation[]): string {
  const byMarker = new Map(citations.map((c) => [c.marker, c.id]));
  return content
    .replace(/\[\[cite:(\d{1,4})\]\]/gu, (_m, n: string) => {
      const id = byMarker.get(Number(n));
      return id ? `[${id}]` : "";
    })
    .replaceAll(NO_SOURCE, "[no-source]");
}
