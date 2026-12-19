// Streaming citation rewriting (plan section 2.6, step 5). The model writes passage IDs in square
// brackets (or lenticular or fullwidth ones); an ID supplied this turn becomes a numbered chip [[cite:n]], any other ID is dropped and
// counted, and [no-source] becomes [[nosource]]. A marker split across chunks is held back until
// it is complete.
import type { Citation } from "../../shared/types";
import { NO_SOURCE } from "../../shared/citations";

export type CitationTarget = Omit<Citation, "marker">;

// Square brackets, and the lenticular (【】) and fullwidth (［］) ones some models write instead. Inside
// them gpt-oss-120b also writes zero-width spaces, a footnote caret (^S1.2), a "†L4-L9" line range
// after the ID (dropped) and passage ranges (S1.3‑S1.5 or S1.3‑5, any dash), which become one chip per
// passage supplied. Release harness, docs/eval/release-2026-12-19.md.
const SPACE = String.raw`[\s\u200b\u2060\ufeff]*`;
const DASH = String.raw`[-‐‑–—]`;
const ID = String.raw`\^?S\d{1,4}\.\d{1,6}(?:†[^\]】］,;]{0,24})?(?:${SPACE}${DASH}${SPACE}(?:S\d{1,4}\.)?\d{1,6})?`;
// Passage IDs alone in parentheses count too ("(S22.86)"); "(no source)" in prose does not.
const IDS = String.raw`(${ID}(?:${SPACE}[,;]${SPACE}${ID})*)`;
const GROUP = new RegExp(String.raw`[\[【［]${SPACE}${IDS}${SPACE}[\]】］]|[(（]${SPACE}${IDS}${SPACE}[)）]|[\[【［]${SPACE}no[-‐‑–— ]source${SPACE}[\]】］]`, "giu");
const PARTIAL = /[[【［(（][\sSs\d.,;no\-urce†L^‐‑–—\u200b\u2060\ufeff]{0,80}$/u;
const PIECE = new RegExp(String.raw`^\^?S(\d{1,4})\.(\d{1,6})(?:†.*|${SPACE}${DASH}${SPACE}(?:S(\d{1,4})\.)?(\d{1,6}))?$`, "iu");
/** The most passages one range may stand for. */
const RANGE_MAX = 12;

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
  private chips(piece: string): string {
    const m = PIECE.exec(piece.replace(/[\u200b\u2060\ufeff]/gu, ""));
    if (!m) return "";
    const [, s, from, toSource, to] = m;
    if (to === undefined || (toSource !== undefined && toSource !== s)) return this.chip(`S${Number(s)}.${Number(from)}`);
    const first = Number(from);
    const last = Number(to);
    if (last < first || last - first >= RANGE_MAX) return this.chip(`S${Number(s)}.${first}`);
    // A range is the model's shorthand, not a claim about each passage in it: those not supplied are skipped, not counted.
    let out = "";
    for (let seq = first; seq <= last; seq++) if (this.supplied.has(`S${Number(s)}.${seq}`)) out += this.chip(`S${Number(s)}.${seq}`);
    return out;
  }

  private rewrite(text: string): string {
    // A model cannot write chips itself: runs of brackets collapse to one.
    const safe = text.replace(/\[{2,}/gu, "[").replace(/\]{2,}/gu, "]");
    return safe.replace(GROUP, (whole, bracketed: string | undefined, parenthesised: string | undefined) => {
      const ids = bracketed ?? parenthesised;
      if (!ids) return NO_SOURCE;
      return ids
        .split(new RegExp(`${SPACE}[,;]${SPACE}`, "u"))
        .map((piece) => this.chips(piece.trim()))
        .join("");
    });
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
