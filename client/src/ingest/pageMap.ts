// The text and page map of a paged source (pure). Pages are joined with a blank line; each page's
// range covers its own text only, so ranges are ascending, non-overlapping and inside the text, as
// validPages in worker/src/passages.ts requires.

export type PageRange = [number, number, string];

/** Fewer non-space characters than this and a PDF page counts as scanned. */
export const SCANNED_THRESHOLD = 40;
const MAX_LABEL = 40;
const MAX_PAGES = 10_000;

export function isScanned(pageText: string): boolean {
  return pageText.replace(/\s+/gu, "").length < SCANNED_THRESHOLD;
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
  return text;
}
