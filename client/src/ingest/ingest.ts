// Turning a file, pasted text or a fetched PDF into a source: read the text here, POST it, keep the
// original (PDF and Word only), and hand the indexing job to the job runner.
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { SourceSummary } from "../../../shared/types";
import { endpoints, type NewSource } from "../api/endpoints";
import { isAbort, messageOf } from "../api/client";
import { readDocx } from "./docx";
import { readPptx } from "./pptx";
import { buildPageMap, type Box, type PageClass } from "./pageMap";
import { extractPages, openPdf, pageImage } from "./pdf";
import { parseMediaToolsJson, parseSrt, parseVtt, transcriptToText } from "./transcripts";
import { AUDIO_ACCEPT, audioKind, formatCost } from "./audio";

export const LIMITS = {
  pdfBytes: 50 * 1024 * 1024,
  docxBytes: 20 * 1024 * 1024,
  pptxBytes: 50 * 1024 * 1024,
  imageBytes: 30 * 1024 * 1024,
  textBytes: 8 * 1024 * 1024,
  chars: 1_500_000,
  pdfPages: 800,
  scannedPages: 300,
  ocrInFlight: 3,
} as const;

export const MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  jpeg: "image/jpeg",
} as const;

export type FileType = "pdf" | "docx" | "pptx" | "image" | "text" | "srt" | "vtt" | "json" | "audio";

export const ACCEPT = `.pdf,.docx,.pptx,.jpg,.jpeg,.png,.webp,.txt,.md,.markdown,.srt,.vtt,.json,application/pdf,image/jpeg,image/png,image/webp,text/plain,text/markdown,${AUDIO_ACCEPT}`;

/** A legacy PowerPoint file, which cannot be read here. */
export const isLegacyPpt = (file: { name: string; type: string }) => /\.ppt$/iu.test(file.name) || file.type === "application/vnd.ms-powerpoint";

export function fileType(file: { name: string; type: string }): FileType | null {
  const ext = /\.([a-z0-9]+)$/iu.exec(file.name)?.[1]?.toLowerCase() ?? "";
  if (ext === "pdf" || file.type === MIME.pdf) return "pdf";
  if (ext === "docx" || file.type === MIME.docx) return "docx";
  if (ext === "pptx" || file.type === MIME.pptx) return "pptx";
  if (["jpg", "jpeg", "png", "webp"].includes(ext) || ["image/jpeg", "image/png", "image/webp"].includes(file.type)) return "image";
  if (ext === "srt") return "srt";
  if (ext === "vtt" || file.type === "text/vtt") return "vtt";
  if (ext === "json" || file.type === "application/json") return "json";
  if (ext === "txt" || ext === "md" || ext === "markdown" || file.type.startsWith("text/")) return "text";
  if (audioKind(file)) return "audio";
  return null;
}

export function titleFromName(name: string): string {
  return name.replace(/\.[a-z0-9]{1,8}$/iu, "").replace(/[_]+/gu, " ").trim().slice(0, 300) || "Untitled source";
}

const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/u;
export function validLanguage(value: string): boolean {
  return value === "" || LANGUAGE.test(value);
}

export class IngestError extends Error {}

/** A file's bytes or text, through FileReader where Blob.text/arrayBuffer are missing (older engines). */
export function fileBytes(file: Blob): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === "function") return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(new IngestError("The file could not be read."));
    reader.readAsArrayBuffer(file);
  });
}

export async function fileText(file: Blob): Promise<string> {
  if (typeof file.text === "function") return file.text();
  return new TextDecoder().decode(await fileBytes(file));
}

export function checkLength(text: string): void {
  if (!text.trim()) throw new IngestError("This source has no text to read.");
  if (text.length > LIMITS.chars) throw new IngestError("This source is longer than the 1.5 million characters one source can hold. Split it into parts.");
}

/** A text-like file (TXT/MD, SRT, VTT, Media Tools JSON, DOCX, PPTX) read into a new source. */
export async function readTextFile(file: File, type: Exclude<FileType, "pdf" | "image" | "audio">): Promise<{ source: Omit<NewSource, "title" | "language">; original?: { blob: Blob; type: string } }> {
  if (type === "pptx") {
    if (file.size > LIMITS.pptxBytes) throw new IngestError("Slide decks can be up to 50 MB.");
    let slides: Awaited<ReturnType<typeof readPptx>>;
    try {
      slides = await readPptx(await fileBytes(file));
    } catch (error) {
      throw new IngestError(messageOf(error));
    }
    if (!slides.length) throw new IngestError("No slides were found in this file.");
    const { text, pages } = buildPageMap(slides.map((s) => s.text), slides.map((s) => String(s.number)));
    checkLength(text);
    // The deck itself is not kept.
    return { source: { kind: "pptx", text, pages } };
  }
  if (type === "docx") {
    if (file.size > LIMITS.docxBytes) throw new IngestError("Word files can be up to 20 MB.");
    let text: string;
    try {
      text = await readDocx(await fileBytes(file));
    } catch {
      throw new IngestError("This Word file could not be read. Save it again as .docx and try once more.");
    }
    checkLength(text);
    return { source: { kind: "docx", text }, original: { blob: file, type: MIME.docx } };
  }
  if (file.size > LIMITS.textBytes) throw new IngestError("Text files can be up to 8 MB.");
  const raw = await fileText(file);
  if (type === "text") {
    checkLength(raw);
    return { source: { kind: "text", text: raw } };
  }
  const cues = type === "srt" ? parseSrt(raw) : type === "vtt" ? parseVtt(raw) : (() => {
    try {
      return parseMediaToolsJson(raw);
    } catch (error) {
      throw new IngestError(messageOf(error));
    }
  })();
  if (!cues.length) throw new IngestError("No captions were found in this file.");
  const { text, pages } = transcriptToText(cues);
  checkLength(text);
  return { source: { kind: "transcript", text, pages } };
}

export interface PdfRead {
  doc: PDFDocumentProxy;
  texts: string[];
  labels: string[] | null;
  /** 1-based numbers of the pages to read with the vision model: scanned, or with a broken text layer. */
  scanned: number[];
  classes: PageClass[];
  meta: { title: string | null; author: string | null };
  /** Pictures on text pages that may hold words, such as screenshots: offered to the vision model too. */
  pictures: Array<{ page: number; box: Box }>;
  /** What the vision model has read, by scanned page or picture: kept, so carrying on after a failure never pays twice. */
  read?: { done: Map<string, string>; truncated: number };
}

export async function readPdf(data: ArrayBuffer, onProgress: (done: number, total: number) => void, signal?: AbortSignal): Promise<PdfRead> {
  if (data.byteLength > LIMITS.pdfBytes) throw new IngestError("PDFs can be up to 50 MB.");
  const doc = await openPdf(data);
  if (doc.numPages > LIMITS.pdfPages) {
    void doc.loadingTask.destroy();
    throw new IngestError(`This PDF has ${doc.numPages} pages; a source can have up to ${LIMITS.pdfPages}. Split it into parts.`);
  }
  const { texts, labels, classes, pictures, meta } = await extractPages(doc, onProgress, signal);
  const scanned = classes.flatMap((c, i) => (c === "scanned" || c === "broken" ? [i + 1] : []));
  return { doc, texts, labels, scanned, classes, pictures: scanned.length + pictures.length > LIMITS.scannedPages ? [] : pictures, meta };
}

/**
 * What reading one scanned page costs with the default vision model (qwen3-vl-235b-a22b-instruct,
 * $0.53 in and $2.66 out per million tokens): about 2,600 tokens in for a 1,600-pixel page and
 * 600 out for a page of print. Checked against the harness run in docs/eval/ingest.md.
 */
export const OCR_USD_PER_PAGE = 0.003;

/** Page numbers as short ranges: "1", "2–34", "3, 7 and 9–11"; more than six ranges end with "and others". */
export function pageList(pages: number[]): string {
  const ranges: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === (pages[j] as number) + 1) j++;
    ranges.push(i === j ? String(pages[i]) : `${pages[i]}–${pages[j]}`);
    i = j;
  }
  if (ranges.length > 6) return `${ranges.slice(0, 6).join(", ")} and others`;
  return ranges.length > 1 ? `${ranges.slice(0, -1).join(", ")} and ${ranges.at(-1)}` : (ranges[0] ?? "");
}

/** What there is for the vision model to read, in the words the progress and notices use. */
export function toRead(read: Pick<PdfRead, "scanned" | "pictures">): { total: number; noun: string } {
  const noun = !read.pictures.length ? "scanned page" : read.scanned.length ? "page image" : "picture";
  return { total: read.scanned.length + read.pictures.length, noun };
}

/** The question asked before reading pages or pictures with the vision model: which, why, and the cost. */
export function scanPrompt(read: Pick<PdfRead, "scanned" | "classes" | "pictures">): string {
  const n = read.scanned.length;
  const { total } = toRead(read);
  const parts: string[] = [];
  if (n) {
    const broken = read.scanned.filter((p) => read.classes[p - 1] === "broken").length;
    const what = broken === n ? `${n === 1 ? "has" : "have"} text that cannot be read` : broken ? "look scanned or have text that cannot be read" : n === 1 ? "looks scanned" : "look scanned";
    parts.push(`${n === 1 ? "Page" : "Pages"} ${pageList(read.scanned)} ${what}.`);
  }
  if (read.pictures.length) {
    const pages = [...new Set(read.pictures.map((p) => p.page))];
    parts.push(`${pages.length === 1 ? "Page" : "Pages"} ${pageList(pages)} ${pages.length === 1 ? "has" : "have"} ${read.pictures.length === 1 ? "a picture" : "pictures"} that may hold text, such as ${read.pictures.length === 1 ? "a screenshot" : "screenshots"}.`);
  }
  return `${parts.join(" ")} Read ${total === 1 ? "it" : "them"} with a vision model? This uses your allowance: ${formatCost(total * OCR_USD_PER_PAGE)}.`;
}

const pageKey = (page: number) => `page ${page}`;
const pictureKey = (index: number) => `picture ${index}`;

/** Reads the scanned pages and pictures not yet read with the vision model, three at a time; pdfSource puts them in the text. */
export async function ocrPages(
  read: PdfRead,
  language: string | undefined,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
  deps: { image?: typeof pageImage; ocr?: typeof endpoints.ocr } = {},
): Promise<{ truncated: number; failed: number }> {
  const image = deps.image ?? pageImage;
  const ocr = deps.ocr ?? endpoints.ocr;
  const kept = (read.read ??= { done: new Map(), truncated: 0 });
  const all: Array<{ key: string; page: number; box?: Box }> = [...read.scanned.map((page) => ({ key: pageKey(page), page })), ...read.pictures.map((p, i) => ({ key: pictureKey(i), ...p }))];
  const queue = all.filter(({ key }) => !kept.done.has(key));
  const total = all.length;
  let done = total - queue.length;
  let failed = 0;
  let fatal: unknown = null;
  const worker = async () => {
    while (queue.length && !fatal) {
      signal.throwIfAborted();
      const { key, page, box } = queue.shift() as (typeof all)[number];
      try {
        const result = await ocr(await image(read.doc, page, box), language, signal);
        kept.done.set(key, result.text);
        if (result.truncated) kept.truncated++;
      } catch (error) {
        if (isAbort(error) || signal.aborted) throw error;
        const status = (error as { status?: number }).status ?? 0;
        // Sign-in, allowance and rate problems stop the run; a page the model could not read does not.
        if (status === 401 || status === 403 || status === 429 || (error as { code?: string }).code === "quota_exceeded") {
          fatal = error;
          break;
        }
        failed++;
      }
      done++;
      onProgress(done, total);
    }
  };
  await Promise.all(Array.from({ length: Math.min(LIMITS.ocrInFlight, queue.length) }, worker));
  if (fatal) throw fatal;
  return { truncated: kept.truncated, failed };
}

/** Each page's text with what the vision model read: a scanned page's in place of its own, a picture's after it, labelled. */
export function readTexts(read: Pick<PdfRead, "texts" | "pictures" | "read">): string[] {
  const done = read.read?.done;
  if (!done) return read.texts;
  return read.texts.map((own, i) => {
    const words = read.pictures.flatMap(({ page }, k) => {
      const text = page === i + 1 ? done.get(pictureKey(k))?.trim() : "";
      return text ? [`[Text in a picture on this page]\n${text}`] : [];
    });
    return [done.get(pageKey(i + 1)) ?? own, ...words].join("\n\n");
  });
}

export function pdfSource(read: PdfRead): Omit<NewSource, "title" | "language"> {
  const { text, pages } = buildPageMap(readTexts(read), read.labels);
  checkLength(text);
  return { kind: "pdf", text, pages };
}

/**
 * Throws when the notebook has no room for another source. Asked before reading that costs money:
 * the server knows what other people and other tabs have added. If it cannot be asked, reading
 * goes on, and saving still checks.
 */
export async function checkRoom(notebookId: string, next: string): Promise<void> {
  const held = await endpoints.getNotebook(notebookId).catch(() => null);
  const limit = held?.limits?.sources;
  if (held && limit && held.sources.length >= limit) throw new IngestError(`This notebook is full: it holds ${limit} sources. Remove one, then ${next}.`);
}

/**
 * POSTs the source, then uploads its original. A failed upload is a warning, not a failure. With
 * `identify`, a PDF titled from its file name is then identified (its DOI through Crossref, what its
 * first pages print, and its metadata title and authors); that is a nicety, and its failure changes nothing.
 */
export async function submitSource(notebookId: string, source: NewSource, original?: { blob: Blob; type: string }, identify?: { metadataTitle: string | null; metadataAuthor?: string | null }): Promise<{ source: SourceSummary; warning?: string }> {
  const created = (await endpoints.addSource(notebookId, source)).source;
  let result: { source: SourceSummary; warning?: string } = { source: created };
  if (original) {
    try {
      result = { source: (await endpoints.putOriginal(notebookId, created.id, original.blob, original.type)).source };
    } catch (error) {
      result = { source: { ...created }, warning: `The text was added, but the original file was not kept (${messageOf(error)}). "Show original page" will not be available for it.` };
    }
  }
  if (identify && source.title_auto) {
    try {
      const named = (await endpoints.identify(notebookId, created.id, identify)).source;
      result = { ...result, source: { ...result.source, title: named.title, authors: named.authors, year: named.year, doi: named.doi } };
    } catch {
      // The file-name title stays.
    }
  }
  return result;
}
