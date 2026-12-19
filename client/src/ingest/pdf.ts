// pdf.js, loaded only when a PDF is read or shown. Its worker and run-time files are served from
// this origin (the CSP allows nothing else): the worker through Vite's ?url import, the WebAssembly
// decoders, fonts and character maps from /notebook/pdfjs/ (copied there by vite.config.ts).
import type { PDFDocumentProxy } from "pdfjs-dist";
import { base64Of, blobOf, MAX_OCR_BASE64 } from "./image";
import { pageTextFromItems } from "./pageMap";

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

/** Each page's text, plus the document's page labels when it has them. */
export async function extractPages(doc: PDFDocumentProxy, onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<{ texts: string[]; labels: string[] | null }> {
  const texts: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    signal?.throwIfAborted();
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    texts.push(pageTextFromItems(content.items as Array<{ str?: string; hasEOL?: boolean }>));
    page.cleanup();
    onProgress?.(n, doc.numPages);
  }
  let labels: string[] | null = null;
  try {
    labels = await doc.getPageLabels();
  } catch {
    labels = null;
  }
  return { texts, labels };
}

/** Renders a page into a canvas, scaled so its long side is about `longSide` CSS pixels. */
export async function renderPage(doc: PDFDocumentProxy, pageNumber: number, canvas: HTMLCanvasElement, longSide: number): Promise<void> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const scale = longSide / Math.max(base.width, base.height);
  const viewport = page.getViewport({ scale });
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  await page.render({ canvas, viewport }).promise;
  page.cleanup();
}

/** A scanned page as a base64 JPEG (long side ≤ 1600 px), small enough for POST /api/ocr. */
export async function pageImage(doc: PDFDocumentProxy, pageNumber: number): Promise<string> {
  const canvas = document.createElement("canvas");
  for (const [side, quality] of [[1600, 0.8], [1600, 0.6], [1200, 0.6], [900, 0.5]] as const) {
    await renderPage(doc, pageNumber, canvas, side);
    const image = await base64Of(await blobOf(canvas, quality));
    if (image.length <= MAX_OCR_BASE64) {
      canvas.width = canvas.height = 0;
      return image;
    }
  }
  throw new Error(`Page ${pageNumber} is too large to read as an image.`);
}
