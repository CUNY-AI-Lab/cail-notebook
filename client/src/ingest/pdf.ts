// pdf.js, loaded only when a PDF is read or shown. Its worker and run-time files are served from
// this origin (the CSP allows nothing else): the worker through Vite's ?url import, the WebAssembly
// decoders, fonts and character maps from /notebook/pdfjs/ (copied there by vite.config.ts).
import type { PDFDocumentProxy } from "pdfjs-dist";
import { base64Of, blobOf, MAX_OCR_BASE64 } from "./image";
import { classifyPages, detectHeadings, documentPictures, imageBoxes, imageCoverage, linesText, metadataTitle, pageLines, unreadPictures, type Box, type CoverageOps, type PageClass, type TextLine } from "./pageMap";

const ASSETS = `${import.meta.env.BASE_URL}pdfjs/`;

let loading: Promise<typeof import("pdfjs-dist")> | null = null;

async function pdfjs() {
  loading ??= (async () => {
    const [lib, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  })();
  return loading;
}

export async function openPdf(data: ArrayBuffer): Promise<PDFDocumentProxy> {
  const lib = await pdfjs();
  // pdf.js takes ownership of the bytes it is given; a copy keeps the caller's buffer usable.
  const task = lib.getDocument({
    data: new Uint8Array(data.slice(0)),
    wasmUrl: `${ASSETS}wasm/`,
    standardFontDataUrl: `${ASSETS}standard_fonts/`,
    cMapUrl: `${ASSETS}cmaps/`,
    cMapPacked: true,
    enableXfa: false,
  });
  try {
    return await task.promise;
  } catch (error) {
    const name = (error as { name?: string })?.name;
    if (name === "PasswordException") throw new Error("This PDF is protected by a password. Remove the password and add it again.");
    throw new Error("This file could not be read as a PDF.");
  }
}

/** What reading a PDF's pages gives. */
export interface PdfPages {
  /** Each page's text, heading lines marked "# ". */
  texts: string[];
  labels: string[] | null;
  /** Each page's class: text, scanned, blank or broken. */
  classes: PageClass[];
  /** Large pictures whose words, if any, are not in the text (screenshots), on pages that have text. */
  pictures: Array<{ page: number; box: Box }>;
  /** The title and author in the PDF's metadata, when they look real. */
  meta: { title: string | null; author: string | null };
}

/** The document's outline (bookmarks) as titles with 1-based pages and depth, or null. */
async function outlineOf(doc: PDFDocumentProxy): Promise<Array<{ title: string; page: number; level: number }> | null> {
  try {
    const top = await doc.getOutline();
    if (!top?.length) return null;
    const entries: Array<{ title: string; page: number; level: number }> = [];
    const walk = async (items: typeof top, level: number) => {
      for (const item of items) {
        if (entries.length >= 500) return;
        try {
          const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
          const ref = dest?.[0];
          const index = ref && typeof ref === "object" ? await doc.getPageIndex(ref as never) : typeof ref === "number" ? ref : null;
          if (index !== null && item.title) entries.push({ title: item.title, page: index + 1, level });
        } catch {
          // An entry whose destination does not resolve is left out.
        }
        if (level < 3 && item.items?.length) await walk(item.items, level + 1);
      }
    };
    await walk(top, 1);
    return entries.length ? entries : null;
  } catch {
    return null;
  }
}

/**
 * Each page's text (headings marked), its class, the page labels and the metadata title. Pages are
 * checked for images (pdf.js's operator list): to tell a scan from a blank page, and to find pictures
 * that may hold words the text does not.
 */
export async function extractPages(doc: PDFDocumentProxy, onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<PdfPages> {
  const lib = await pdfjs();
  const lines: TextLine[][] = [];
  const signals: Array<{ text: string; coverage: number }> = [];
  const pictures: Box[][] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    signal?.throwIfAborted();
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const items = content.items as Array<{ str?: string; hasEOL?: boolean; width?: number; height?: number; transform?: number[] }>;
    const pageLinesOf = pageLines(items);
    const text = linesText(pageLinesOf);
    let coverage = 0;
    let found: Box[] = [];
    try {
      const { fnArray, argsArray } = await page.getOperatorList();
      const ops = lib.OPS as unknown as CoverageOps;
      coverage = imageCoverage(fnArray, argsArray, ops, page.view);
      found = unreadPictures(imageBoxes(fnArray, argsArray, ops), items, page.view);
    } catch {
      // A page that cannot be drawn still has its text.
    }
    pictures.push(found);
    lines.push(pageLinesOf);
    signals.push({ text, coverage });
    page.cleanup();
    onProgress?.(n, doc.numPages);
  }
  let labels: string[] | null = null;
  try {
    labels = await doc.getPageLabels();
  } catch {
    labels = null;
  }
  const headings = detectHeadings(lines, await outlineOf(doc));
  const classes = classifyPages(signals);
  // A picture alone on its page is a cover or a figure; one with words beside it is part of what they say.
  const beside = pictures.map((boxes, i) => (classes[i] === "text" || (classes[i] === "blank" && signals[i]?.text.trim()) ? boxes : []));
  let meta: PdfPages["meta"] = { title: null, author: null };
  try {
    const { info } = (await doc.getMetadata()) as { info?: { Title?: unknown; Author?: unknown } };
    const author = typeof info?.Author === "string" ? info.Author.replace(/\s+/gu, " ").trim().slice(0, 2000) : "";
    meta = { title: metadataTitle(info?.Title), author: author && /\p{L}{2}/u.test(author) ? author : null };
  } catch {
    // No metadata.
  }
  return { texts: lines.map((page, i) => linesText(page, headings[i])), labels, classes, pictures: documentPictures(beside), meta };
}

/** Renders a page, or the part of it in `box`, into a canvas, scaled so its long side is about `longSide` CSS pixels. */
export async function renderPage(doc: PDFDocumentProxy, pageNumber: number, canvas: HTMLCanvasElement, longSide: number, box?: Box): Promise<void> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const [ax = 0, ay = 0, bx = 0, by = 0] = box ? [...(base.convertToViewportPoint(box[0], box[1]) as number[]), ...(base.convertToViewportPoint(box[2], box[3]) as number[])] : [0, 0, base.width, base.height];
  const width = Math.abs(bx - ax);
  const height = Math.abs(by - ay);
  const scale = longSide / Math.max(width, height);
  const viewport = page.getViewport({ scale, offsetX: -Math.min(ax, bx) * scale, offsetY: -Math.min(ay, by) * scale });
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));
  await page.render({ canvas, viewport }).promise;
  page.cleanup();
}

/** One text item of a drawn page: its text and its box in canvas pixels [left, top, right, bottom]. */
export interface PageItem {
  str: string;
  hasEOL: boolean;
  box: [number, number, number, number];
}

/**
 * A page's text items with their boxes, in the coordinates of a canvas drawn by renderPage with the
 * same `longSide`, and that canvas's size (phase 10: marking the cited passage on the page).
 */
export async function pageTextItems(doc: PDFDocumentProxy, pageNumber: number, longSide: number): Promise<{ items: PageItem[]; width: number; height: number }> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: longSide / Math.max(base.width, base.height) });
  const content = await page.getTextContent();
  const items: PageItem[] = [];
  for (const raw of content.items as Array<{ str?: string; hasEOL?: boolean; transform?: number[]; width?: number; height?: number }>) {
    if (typeof raw.str !== "string" || !raw.transform) continue;
    const [, , c = 0, d = 0, x = 0, y = 0] = raw.transform;
    const size = raw.height || Math.hypot(c, d) || 10;
    const [x1 = 0, y1 = 0] = viewport.convertToViewportPoint(x, y - 0.25 * size) as number[];
    const [x2 = 0, y2 = 0] = viewport.convertToViewportPoint(x + (raw.width ?? 0), y + 0.95 * size) as number[];
    items.push({ str: raw.str, hasEOL: Boolean(raw.hasEOL), box: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)] });
  }
  page.cleanup();
  return { items, width: Math.max(1, Math.floor(viewport.width)), height: Math.max(1, Math.floor(viewport.height)) };
}

/** A scanned page, or the picture in `box`, as a base64 JPEG (long side ≤ 1600 px), small enough for POST /api/ocr. */
export async function pageImage(doc: PDFDocumentProxy, pageNumber: number, box?: Box): Promise<string> {
  const canvas = document.createElement("canvas");
  for (const [side, quality] of [[1600, 0.8], [1600, 0.6], [1200, 0.6], [900, 0.5]] as const) {
    await renderPage(doc, pageNumber, canvas, side, box);
    const image = await base64Of(await blobOf(canvas, quality));
    if (image.length <= MAX_OCR_BASE64) {
      canvas.width = canvas.height = 0;
      return image;
    }
  }
  throw new Error(`Page ${pageNumber} is too large to read as an image.`);
}
