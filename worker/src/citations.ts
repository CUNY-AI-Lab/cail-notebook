// Streaming citation rewriting (plan section 2.6, step 5). The model writes passage IDs in square
// brackets; an ID supplied this turn becomes a numbered chip [[cite:n]], any other ID is dropped and
// counted, and [no-source] becomes [[nosource]]. A marker split across chunks is held back until
// it is complete.
import type { Citation } from "../../shared/types";
import { NO_SOURCE } from "../../shared/citations";

export type CitationTarget = Omit<Citation, "marker">;

const GROUP = /\[\s*((?:S\d{1,4}\.\d{1,6})(?:\s*[,;]\s*(?:S\d{1,4}\.\d{1,6}))*)\s*\]|\[\s*no[- ]source\s*\]/giu;
const PARTIAL = /\[[\sSs\d.,;no\-urce]{0,80}$/u;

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

  private rewrite(text: string): string {
    // A model cannot write chips itself: runs of brackets collapse to one.
    const safe = text.replace(/\[{2,}/gu, "[").replace(/\]{2,}/gu, "]");
    return safe.replace(GROUP, (whole, ids: string | undefined) => {
      if (!ids) return NO_SOURCE;
      return ids
        .split(/\s*[,;]\s*/u)
        .map((id) => this.chip(id.toUpperCase()))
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
