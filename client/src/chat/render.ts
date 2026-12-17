// Markdown rendering for model output and notes. Raw HTML is never parsed (html: false), links are
// limited to http(s) and open in a new tab, images are off (the CSP allows none from elsewhere).
// Answers get two inline rules: [[cite:n]] becomes a numbered chip button and [[nosource]] a small
// "not in sources" mark. Paragraphs the Worker would count as uncited get an "uncited" mark.
import MarkdownIt, { type MarkdownIt as MarkdownItInstance, type StateCore, type StateInline } from "markdown-it";
import type { Citation } from "../../../shared/types";
import { CHIP, NO_SOURCE, uncitedParagraphs } from "../../../shared/citations";

interface RenderEnv {
  citations?: Map<number, Citation>;
  /** [startLine, endLine) ranges of paragraphs to mark as uncited. */
  uncited?: Array<[number, number]>;
}

const escapeHtml = (text: string) => text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&#39;");

function createMarkdown(): MarkdownItInstance {
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false, breaks: false });
  md.disable("image");
  md.validateLink = (url: string) => /^https?:\/\//iu.test(url.trim());
  const defaultLinkOpen = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    if (token) {
      token.attrSet("target", "_blank");
      token.attrSet("rel", "noopener noreferrer");
    }
    return defaultLinkOpen(tokens, idx, options, env, self);
  };
  return md;
}

function citeRule(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state;
  if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5b) return false;
  const rest = src.slice(pos, pos + 16);
  if (rest.startsWith(NO_SOURCE)) {
    if (!silent) state.push("nosource", "", 0);
    state.pos += NO_SOURCE.length;
    return true;
  }
  const match = /^\[\[cite:(\d{1,4})\]\]/u.exec(rest);
  if (!match?.[1]) return false;
  if (!silent) {
    const token = state.push("cite_chip", "", 0);
    token.meta = { n: Number(match[1]) };
  }
  state.pos += match[0].length;
  return true;
}

/** The accessible name of a chip: number, source and page. */
export function chipLabel(n: number, citation: Citation | undefined): string {
  if (!citation) return `Citation ${n}`;
  return `Citation ${n}: S${citation.source_n} ${citation.source_title}${citation.page ? `, page ${citation.page}` : ""}`;
}

function uncitedCore(state: StateCore): void {
  const ranges = (state.env as RenderEnv).uncited;
  if (!ranges?.length) return;
  const tokens = state.tokens;
  // For each uncited range, the last paragraph that starts inside it gets the mark.
  const lastInRange = new Map<number, number>();
  tokens.forEach((token, index) => {
    if (token.type !== "paragraph_open" || !token.map) return;
    const line = token.map[0];
    const range = ranges.findIndex(([start, end]) => line >= start && line < end);
    if (range >= 0) lastInRange.set(range, index);
  });
  for (const index of lastInRange.values()) {
    const open = tokens[index];
    const inline = tokens[index + 1];
    if (!open || !inline || inline.type !== "inline") continue;
    if (!open.hidden) open.attrJoin("class", "uncited");
    const mark = new state.Token("uncited_mark", "", 0);
    inline.children = [...(inline.children ?? []), mark];
  }
}

function answerMarkdown(): MarkdownItInstance {
  const md = createMarkdown();
  md.inline.ruler.before("link", "cite_chip", citeRule);
  md.core.ruler.push("uncited", uncitedCore);
  md.renderer.rules.cite_chip = (tokens, idx, _options, env) => {
    const n = (tokens[idx]?.meta as { n: number }).n;
    const citation = (env as RenderEnv | undefined)?.citations?.get(n);
    const label = escapeHtml(chipLabel(n, citation));
    return `<button type="button" class="chip" data-cite="${n}" aria-label="${label}" title="${label}">${n}</button>`;
  };
  md.renderer.rules.nosource = () => `<span class="nosource" title="The sources do not say this">not in sources</span>`;
  md.renderer.rules.uncited_mark = () => ` <span class="uncited-mark" title="No passage is cited for this paragraph">uncited</span>`;
  return md;
}

const plain = createMarkdown();
const answers = answerMarkdown();

/** Line ranges [start, end) of the blank-line-separated paragraphs of `content`. */
export function paragraphLines(content: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const separator = /\n{2,}/gu;
  let start = 0;
  let line = 0;
  const count = (text: string) => (text.match(/\n/gu) ?? []).length;
  for (const match of content.matchAll(separator)) {
    const chunk = content.slice(start, match.index);
    ranges.push([line, line + count(chunk) + 1]);
    line += count(chunk) + match[0].length;
    start = match.index + match[0].length;
  }
  const last = content.slice(start);
  ranges.push([line, line + count(last) + 1]);
  return ranges;
}

/** Renders an assistant answer to HTML (safe to insert: no raw HTML passes through). */
export function renderAnswer(content: string, citations: Citation[], options: { markUncited?: boolean } = {}): string {
  const env: RenderEnv = { citations: new Map(citations.map((c) => [c.marker, c])) };
  if (options.markUncited) {
    const lines = paragraphLines(content);
    env.uncited = uncitedParagraphs(content).map((i) => lines[i]).filter((r): r is [number, number] => Boolean(r));
  }
  return answers.render(content, env as unknown as Record<string, unknown>);
}

/** Renders a note or any other Markdown written by a person. */
export function renderMarkdown(text: string): string {
  return plain.render(text);
}

/** Answer text for notes and exports: chips become passage IDs like "[S2.14]". */
export function chipsToIds(content: string, citations: Citation[]): string {
  const byMarker = new Map(citations.map((c) => [c.marker, c]));
  return content
    .replace(new RegExp(CHIP.source, "gu"), (_all, n: string) => {
      const citation = byMarker.get(Number(n));
      return citation ? `[${citation.id}]` : "";
    })
    .split(NO_SOURCE)
    .join("(not in the sources)");
}
