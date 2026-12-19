// The reader's selection: its text (without the screen-reader-only words inside the cited mark) and
// the passage it starts in, from the character offsets each page carries.
import type { TextWindow } from "../../../shared/types";

/** The text of a range as shown: without the screen-reader-only words. */
function visible(range: Range): string {
  const fragment = range.cloneContents();
  for (const el of fragment.querySelectorAll(".sr-only")) el.remove();
  return fragment.textContent ?? "";
}

/** Characters of visible text in `container` before (node, offset). */
export function textOffset(container: Node, node: Node, offset: number): number {
  const range = container.ownerDocument!.createRange();
  range.setStart(container, 0);
  range.setEnd(node, offset);
  return visible(range).length;
}

/** The visible text of a range. */
export function rangeText(range: Range): string {
  return visible(range).trim();
}

/** The passage (by seq) holding absolute character `at`, or the nearest one before it. */
export function passageAt(window: Pick<TextWindow, "passages">, at: number): number | null {
  let best: { seq: number; start: number } | null = null;
  for (const p of window.passages) {
    if (at >= p.start && at < p.end) return p.seq;
    if (p.start <= at && (!best || p.start > best.start)) best = { seq: p.seq, start: p.start };
  }
  return best?.seq ?? window.passages[0]?.seq ?? null;
}

export interface ReaderSelection {
  text: string;
  seq: number | null;
}

/** The selection, if it lies inside `root` (the reader's text), as text and passage. */
export function readSelection(root: HTMLElement, window: Pick<TextWindow, "passages">): ReaderSelection | null {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const text = rangeText(range);
  if (!text) return null;
  const startEl = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : (range.startContainer as Element);
  const page = startEl?.closest<HTMLElement>("[data-start]");
  if (!page) return { text, seq: passageAt(window, 0) };
  const at = Number(page.dataset.start) + textOffset(page, range.startContainer, range.startOffset);
  return { text, seq: passageAt(window, at) };
}

/** "> " before every line, for a Markdown quote. */
export function quote(text: string): string {
  return text
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
}

/** What "Ask about selection" puts in the question box. */
export function askText(text: string): string {
  const cut = text.length > 600 ? `${text.slice(0, 599).trimEnd()}…` : text;
  return `${quote(cut)}\n\n`;
}

/** The note "Add selection to a note" makes. */
export function selectionNote(text: string, sourceN: number, seq: number | null): { title: string; body: string } {
  const flat = text.replace(/\s+/gu, " ").trim();
  const title = flat.length > 60 ? `${flat.slice(0, 59).trimEnd()}…` : flat;
  return { title: title || "Selection", body: `${quote(text)}${seq !== null ? `\n\n[S${sourceN}.${seq}]` : ""}` };
}
