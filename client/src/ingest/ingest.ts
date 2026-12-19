// Turning a file, pasted text or a fetched PDF into a source: read the text here, POST it, keep the
// original (PDF and Word only), and hand the indexing job to the job runner.
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { SourceSummary } from "../../../shared/types";
import { endpoints, type NewSource } from "../api/endpoints";
import { isAbort, messageOf } from "../api/client";
import { readDocx } from "./docx";
import { readPptx } from "./pptx";
import { buildPageMap, isScanned } from "./pageMap";
import { extractPages, openPdf, pageImage } from "./pdf";
import { parseMediaToolsJson, parseSrt, parseVtt, transcriptToText } from "./transcripts";
import { AUDIO_ACCEPT, audioKind } from "./audio";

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
  /** 1-based numbers of pages with too little text: probably scans. */
  scanned: number[];
}

export async function readPdf(data: ArrayBuffer, onProgress: (done: number, total: number) => void, signal?: AbortSignal): Promise<PdfRead> {
  if (data.byteLength > LIMITS.pdfBytes) throw new IngestError("PDFs can be up to 50 MB.");
  const doc = await openPdf(data);
  if (doc.numPages > LIMITS.pdfPages) {
    void doc.loadingTask.destroy();
    throw new IngestError(`This PDF has ${doc.numPages} pages; a source can have up to ${LIMITS.pdfPages}. Split it into parts.`);
  }
  const { texts, labels } = await extractPages(doc, onProgress, signal);
  const scanned = texts.flatMap((text, i) => (isScanned(text) ? [i + 1] : []));
  return { doc, texts, labels, scanned };
}

/** Reads scanned pages with the vision model, three at a time; fills `texts` in place. */
export async function ocrPages(
  read: PdfRead,
  language: string | undefined,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
  deps: { image?: typeof pageImage; ocr?: typeof endpoints.ocr } = {},
): Promise<{ truncated: number; failed: number }> {
  const image = deps.image ?? pageImage;
  const ocr = deps.ocr ?? endpoints.ocr;
  const queue = [...read.scanned];
  const total = queue.length;
  let done = 0;
  let truncated = 0;
  let failed = 0;
  let fatal: unknown = null;
  const worker = async () => {
    while (queue.length && !fatal) {
      signal.throwIfAborted();
      const page = queue.shift() as number;
      try {
        const result = await ocr(await image(read.doc, page), language, signal);
        read.texts[page - 1] = result.text;
        if (result.truncated) truncated++;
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
  await Promise.all(Array.from({ length: Math.min(LIMITS.ocrInFlight, total) }, worker));
  if (fatal) throw fatal;
  return { truncated, failed };
}

export function pdfSource(read: PdfRead): Omit<NewSource, "title" | "language"> {
  const { text, pages } = buildPageMap(read.texts, read.labels);
  checkLength(text);
  return { kind: "pdf", text, pages };
}

/** POSTs the source, then uploads its original. A failed upload is a warning, not a failure. */
export async function submitSource(notebookId: string, source: NewSource, original?: { blob: Blob; type: string }): Promise<{ source: SourceSummary; warning?: string }> {
  const created = (await endpoints.addSource(notebookId, source)).source;
  if (!original) return { source: created };
  try {
    const kept = (await endpoints.putOriginal(notebookId, created.id, original.blob, original.type)).source;
    return { source: kept };
  } catch (error) {
    return { source: { ...created }, warning: `The text was added, but the original file was not kept (${messageOf(error)}). "Show original page" will not be available for it.` };
  }
}
