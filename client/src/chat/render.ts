// Markdown rendering for model output and notes. Raw HTML is never parsed (html: false), links are
// limited to http(s) and open in a new tab, images are off (the CSP allows none from elsewhere).
// Answers get two inline rules: [[cite:n]] becomes a numbered chip button and [[nosource]] a small
// "not in sources" mark. Paragraphs the Worker would count as uncited get an "uncited" mark.
import { authoredLabel } from "../lib/citeLabel";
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
  const authored = authoredLabel(citation.source_id);
  if (authored) return `Citation ${n}: ${authored}${citation.page ? `, page ${citation.page}` : ""} (S${citation.source_n})`;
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

/**
 * A "not in sources" mark belongs to its whole paragraph, not to the word the model happened to
 * put it after: each paragraph shows it once, at its end.
 */
function nosourceCore(state: StateCore): void {
  for (const [index, token] of state.tokens.entries()) {
    if (token.type !== "inline" || !token.children?.some((child) => child.type === "nosource")) continue;
    // A heading states nothing: a mark the model put on one is dropped.
    if (state.tokens[index - 1]?.type === "heading_open") {
      token.children = token.children.filter((child) => child.type !== "nosource");
      const last = token.children.at(-1);
      if (last?.type === "text") last.content = last.content.replace(/\s+$/u, "");
      continue;
    }
    const rest: typeof token.children = [];
    let dropped = false;
    for (const child of token.children) {
      if (child.type === "nosource") {
        dropped = true;
        continue;
      }
      // Where a mark was lifted out from between two words, keep a single space.
      const before = rest.at(-1);
      if (dropped && child.type === "text" && before?.type === "text" && /\s$/u.test(before.content)) child.content = child.content.replace(/^\s+/u, "");
      dropped = false;
      rest.push(child);
    }
    const last = rest.at(-1);
    if (last?.type === "text") last.content = last.content.replace(/\s+$/u, "");
    const space = new state.Token("text", "", 0);
    space.content = " ";
    token.children = [...rest, ...(rest.length ? [space] : []), new state.Token("nosource", "", 0)];
  }
}

function answerMarkdown(): MarkdownItInstance {
  const md = createMarkdown();
  md.inline.ruler.before("link", "cite_chip", citeRule);
  md.core.ruler.push("nosource_end", nosourceCore);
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

interface NoteEnv {
  /** Source titles by number: an ID becomes a chip only when its source is in the notebook. */
  sources?: Map<number, string>;
}

/** "[S3.41]" in a note: a chip that opens the reader at that passage, when S3 exists. */
function noteCiteRule(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state;
  if (src.charCodeAt(pos) !== 0x5b) return false;
  const match = /^\[S(\d{1,4})\.(\d{1,7})\]/u.exec(src.slice(pos, pos + 16));
  if (!match?.[1] || !match[2]) return false;
  const n = Number(match[1]);
  if (!(state.env as NoteEnv).sources?.has(n)) return false;
  if (!silent) {
    const token = state.push("note_chip", "", 0);
    token.meta = { n, seq: Number(match[2]) };
  }
  state.pos += match[0].length;
  return true;
}

function noteMarkdown(): MarkdownItInstance {
  const md = createMarkdown();
  md.inline.ruler.before("link", "note_chip", noteCiteRule);
  md.renderer.rules.note_chip = (tokens, idx, _options, env) => {
    const { n, seq } = tokens[idx]?.meta as { n: number; seq: number };
    const title = (env as NoteEnv).sources?.get(n) ?? "";
    const label = escapeHtml(`Open S${n}, passage ${seq}: ${title}`);
    return `<button type="button" class="chip note-chip" data-source-n="${n}" data-seq="${seq}" aria-label="${label}" title="${label}">S${n}.${seq}</button>`;
  };
  return md;
}

const plain = createMarkdown();
const answers = answerMarkdown();
const notes = noteMarkdown();

/** Renders a note: passage IDs of sources in the notebook become chips that open the reader. */
export function renderNote(text: string, sources: Array<{ n: number; title: string }>): string {
  return notes.render(text, { sources: new Map(sources.map((s) => [s.n, s.title])) } satisfies NoteEnv);
}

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
  const uncited = options.markUncited ? uncitedParagraphs(content) : [];
  return renderWith(content, citations, uncited);
}

/** Renders `content` with the paragraphs at `uncited` (blank-line paragraph indexes) marked. */
function renderWith(content: string, citations: Citation[] | Map<number, Citation>, uncited: number[]): string {
  const env: RenderEnv = { citations: citations instanceof Map ? citations : new Map(citations.map((c) => [c.marker, c])) };
  if (uncited.length) {
    const lines = paragraphLines(content);
    env.uncited = uncited.map((i) => lines[i]).filter((r): r is [number, number] => Boolean(r));
  }
  return answers.render(content, env as unknown as Record<string, unknown>);
}

interface Block {
  text: string;
  /** The index, among the blank-line paragraphs of the whole answer, of this block's first one. */
  first: number;
  /** How many of those paragraphs it holds. */
  count: number;
}

const FENCE = /^ {0,3}(```|~~~)/u;
const LIST_ITEM = /^ {0,3}([-*+]|\d{1,9}[.)])\s/u;

/**
 * Cuts an answer into blocks at blank lines, so that a streamed answer can render its finished
 * blocks once and only ever change the last. A blank line does not end a block inside a code
 * fence (even one still open), before an indented line (a continuation), or between the items of
 * a loose list.
 */
function blocksOf(content: string): Block[] {
  const blocks: Block[] = [];
  let current: Block | null = null;
  let fenceOpen = false;
  let index = 0;
  const separator = /\n{2,}/gu;
  let start = 0;
  const chunks: Array<{ text: string; sep: string }> = [];
  for (const match of content.matchAll(separator)) {
    chunks.push({ text: content.slice(start, match.index), sep: match[0] });
    start = match.index + match[0].length;
  }
  chunks.push({ text: content.slice(start), sep: "" });
  let previousSep = "";
  for (const { text, sep } of chunks) {
    const blank = !text.trim();
    const continues =
      current !== null &&
      !blank &&
      (fenceOpen || /^[ \t]/u.test(text) || (LIST_ITEM.test(current.text.split("\n")[0] ?? "") && LIST_ITEM.test(text)));
    if (continues && current) {
      current.text += previousSep + text;
      current.count = index - current.first + 1;
    } else if (!blank) {
      current = { text, first: index, count: 1 };
      blocks.push(current);
      fenceOpen = false;
    } else if (current && fenceOpen) {
      current.text += previousSep + text;
      current.count = index - current.first + 1;
    }
    if (!blank) for (const line of text.split("\n")) if (FENCE.test(line)) fenceOpen = !fenceOpen;
    previousSep = sep;
    index++;
  }
  return blocks;
}

/** The blocks of an answer as text (see blocksOf). */
export function splitBlocks(content: string): string[] {
  return blocksOf(content).map((b) => b.text);
}

export interface RenderedBlock {
  text: string;
  html: string;
}

const blockCache = new Map<string, string>();

/**
 * Renders an answer block by block. Each block's HTML is cached on its text, the labels of the
 * chips in it and its uncited marks, so a streamed answer renders each finished block once.
 */
export function renderBlocks(content: string, citations: Citation[], options: { markUncited?: boolean } = {}): RenderedBlock[] {
  const byMarker = new Map(citations.map((c) => [c.marker, c]));
  const uncited = new Set(options.markUncited ? uncitedParagraphs(content) : []);
  return blocksOf(content).map((block) => {
    const local: number[] = [];
    for (let i = 0; i < block.count; i++) if (uncited.has(block.first + i)) local.push(i);
    const chips = [...block.text.matchAll(/\[\[cite:(\d{1,4})\]\]/gu)].map((m) => chipLabel(Number(m[1]), byMarker.get(Number(m[1]))));
    const key = `${block.text}\u0000${chips.join("\u0001")}\u0000${local.join(",")}`;
    let html = blockCache.get(key);
    if (html === undefined) {
      html = renderWith(block.text, byMarker, local);
      if (blockCache.size > 500) blockCache.clear();
      blockCache.set(key, html);
    }
    return { text: block.text, html };
  });
}

/**
 * Brings `target`'s content up to `html` by appending: text that grew is extended in its own text
 * node, new elements are inserted after the old ones, and changed attributes are set in place.
 * Nothing already on screen is re-created, so a selection survives and a new chip is inserted
 * (and animates) once. When the new HTML is not an extension of the old, the content is replaced.
 */
export function patchAppend(target: Element, html: string): "appended" | "replaced" {
  const template = target.ownerDocument.createElement("template");
  template.innerHTML = html;
  if (extend(target, template.content)) return "appended";
  target.replaceChildren(template.content);
  return "replaced";
}

const KEPT = new Set(["aria-pressed", "aria-describedby"]);

function extend(old: Node, next: Node): boolean {
  const before = old.childNodes;
  const after = Array.from(next.childNodes);
  if (before.length > after.length) return false;
  for (let i = 0; i < before.length; i++) {
    const a = before[i]!;
    const b = after[i]!;
    if (a.nodeType !== b.nodeType) return false;
    if (a.nodeType === Node.TEXT_NODE) {
      const was = (a as Text).data;
      const now = (b as Text).data;
      if (now === was) continue;
      if (!now.startsWith(was)) return false;
      (a as Text).appendData(now.slice(was.length));
      continue;
    }
    if (a.nodeType !== Node.ELEMENT_NODE || a.nodeName !== b.nodeName) return false;
    const ea = a as Element;
    const eb = b as Element;
    // aria-pressed and aria-describedby are set on a chip by the reader and the preview, not by the HTML.
    for (const { name } of Array.from(ea.attributes)) if (!eb.hasAttribute(name) && !KEPT.has(name)) ea.removeAttribute(name);
    for (const { name, value } of Array.from(eb.attributes)) if (ea.getAttribute(name) !== value) ea.setAttribute(name, value);
    if (!extend(a, b)) return false;
  }
  for (const node of after.slice(before.length)) old.appendChild(node);
  return true;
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
