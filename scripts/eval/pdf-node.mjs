// Reads a PDF in Node the way the page does (client/src/ingest/pdf.ts): pdf.js text items per page
// joined by pageTextFromItems, the page labels, and, for the ingest measures, what the page's
// classifier looks at (characters, image coverage). Evaluation only; the page has its own copy.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const root = dirname(require.resolve("pdfjs-dist/package.json"));
let lib;
async function pdfjs() {
  lib ??= await import("pdfjs-dist/legacy/build/pdf.mjs");
  return lib;
}

export async function openPdfFile(path) {
  const { getDocument } = await pdfjs();
  const data = new Uint8Array(readFileSync(path));
  return getDocument({
    data,
    standardFontDataUrl: `${join(root, "standard_fonts")}/`,
    cMapUrl: `${join(root, "cmaps")}/`,
    wasmUrl: `${join(root, "wasm")}/`,
    cMapPacked: true,
    enableXfa: false,
    verbosity: 0,
  }).promise;
}

export function pageTextFromItems(items) {
  let text = "";
  for (const item of items) {
    if (typeof item.str === "string") text += item.str;
    if (item.hasEOL) text += "\n";
  }
  return text;
}

/** Text items and page labels of every page, as the page reads them. */
export async function readPdfText(path) {
  const doc = await openPdfFile(path);
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    pages.push({ items: content.items, text: pageTextFromItems(content.items), view: page.view });
    page.cleanup();
  }
  let labels = null;
  try {
    labels = await doc.getPageLabels();
  } catch {
    labels = null;
  }
  return { doc, pages, labels };
}
