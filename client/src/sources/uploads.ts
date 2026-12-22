// Files being added: each chosen or dropped file is a row from the moment it arrives, and the
// files are read and saved one after another (reading a PDF is heavy). A PDF with scanned pages
// waits for the person to choose whether to read them with the vision model; the queue goes on
// with the other files meanwhile. Nothing about a file's content is logged.
import type { SourceSummary } from "../../../shared/types";
import { isAbort, messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { AudioError, estimate, formatCost, formatDuration, openRecording, RecordingTranscription, type OpenedRecording } from "../ingest/audio";
import { scaleImage } from "../ingest/image";
import { transcriptToText } from "../ingest/transcripts";
import { checkLength, checkRoom, fileBytes, fileType, IngestError, isLegacyPpt, LIMITS, MIME, ocrPages, pdfSource, readPdf, readTextFile, scanPrompt, submitSource, titleFromName, toRead, type PdfRead } from "../ingest/ingest";
import { plural } from "../lib/format";

export type UploadState = "waiting" | "reading" | "scanned" | "ocr" | "transcribing" | "saving" | "failed";

export interface Upload {
  id: string;
  name: string;
  state: UploadState;
  /** What is happening, in words: the row's status text. */
  detail: string;
  /** Progress through reading, 0–1, when known. */
  progress: number | null;
  /** Whether Retry can help (not for a kind of file that can't be added). */
  retry: boolean;
  /** An image waiting for the person to agree to read it with the vision model. */
  image?: boolean;
  /** A PDF whose only things to read are pictures, such as screenshots. */
  pictures?: boolean;
  /** A recording waiting for the person to agree to transcribe it. */
  recording?: boolean;
}

export interface Saved {
  source: SourceSummary;
  /** Things the person should know: pages that could not be read, an original not kept. */
  notice?: string;
  /** A vision or speech model was used, so the allowance changed. */
  usedOcr: boolean;
  /** "Fetch again": the source this one is a newer copy of. */
  replaces?: string;
}

interface Item extends Upload {
  /** A chosen or dropped file; a web address's PDF once fetched. */
  file: File | null;
  /** A web address to fetch. */
  url?: string;
  /** The address a fetched PDF came from. */
  origin?: string;
  replaces?: string;
  language?: string;
  read?: PdfRead;
  /** A dropped image, scaled, waiting to be read. */
  scaled?: { blob: Blob; base64: string };
  /** What the vision model read in the image: kept, so Retry only saves it. */
  imageText?: { text: string; truncated: boolean };
  /** The paid reading the person agreed to: Retry goes back to it, and it keeps what it has done. */
  agreed?: () => Promise<void>;
  /** A recording, opened; its transcription once started (kept, so Retry carries on). */
  opened?: OpenedRecording;
  transcription?: RecordingTranscription;
  controller?: AbortController;
}

export const UNSUPPORTED = "This kind of file cannot be added. Use a PDF, a Word file (.docx), slides (.pptx), an image (JPEG, PNG or WebP), plain text or Markdown, SRT or VTT captions, a Media Tools transcript (.json), or a recording (MP3, WAV, M4A, MP4, MOV, WebM, Ogg or FLAC).";
export const RECORDING_WARNING = "Do not add recordings of students or of research participants.";
export const LEGACY_PPT = "Older PowerPoint files (.ppt) cannot be read. Save it as .pptx first.";

let counter = 0;

export class UploadQueue {
  private items: Item[] = [];
  private tasks: Array<{ id: string; run: () => Promise<void> }> = [];
  private busy = false;
  private stopped = false;

  constructor(
    private notebookId: string,
    private onChange: (uploads: Upload[]) => void,
    private onSaved: (saved: Saved) => void,
  ) {}

  get uploads(): Upload[] {
    return this.items.map(({ id, name, state, detail, progress, retry, image, pictures, recording }) => ({ id, name, state, detail, progress, retry, ...(image ? { image } : {}), ...(pictures ? { pictures } : {}), ...(recording ? { recording } : {}) }));
  }

  /** Adds files: every one gets a row now; the readable ones are queued. */
  add(files: Iterable<File>, language?: string): Upload[] {
    const added: Item[] = [];
    for (const file of files) {
      const item: Item = { id: `upload-${++counter}`, name: file.name, state: "waiting", detail: "Waiting", progress: null, retry: true, file, ...(language ? { language } : {}) };
      this.items.push(item);
      added.push(item);
      if (isLegacyPpt(file)) this.fail(item, LEGACY_PPT, false);
      else if (!fileType(file)) this.fail(item, UNSUPPORTED, false);
      else this.queue(item.id, () => this.read(item));
    }
    this.emit();
    void this.pump();
    return added.map(({ id, name, state, detail, progress, retry }) => ({ id, name, state, detail, progress, retry }));
  }

  /** Adds web addresses: each is a row, fetched in turn. `replaces` marks a "Fetch again". */
  addUrls(urls: string[], language?: string, replaces?: string): Upload[] {
    const added: Item[] = [];
    for (const url of urls) {
      const item: Item = { id: `upload-${++counter}`, name: url, state: "waiting", detail: "Waiting", progress: null, retry: true, file: null, url, ...(language ? { language } : {}), ...(replaces ? { replaces } : {}) };
      this.items.push(item);
      added.push(item);
      this.queue(item.id, () => this.read(item));
    }
    this.emit();
    void this.pump();
    return added.map(({ id, name, state, detail, progress, retry }) => ({ id, name, state, detail, progress, retry }));
  }

  retry(id: string): void {
    const item = this.find(id);
    if (!item || item.state !== "failed" || !item.retry) return;
    this.set(item, { state: "waiting", detail: "Waiting", progress: null });
    // Reading that was agreed to carries on from what it has done; anything else starts again.
    this.queue(id, item.agreed ?? (() => this.read(item)));
    void this.pump();
  }

  /** Reads the scanned pages of a waiting PDF (or a waiting image) with the vision model, then saves it. */
  readScanned(id: string): void {
    const item = this.find(id);
    if (item?.opened && item.state === "scanned") {
      this.set(item, { state: "waiting", recording: false, detail: "Waiting to transcribe" });
      this.queue(id, (item.agreed = () => this.transcribe(item)));
      void this.pump();
      return;
    }
    if (item?.scaled && item.state === "scanned") {
      this.set(item, { state: "waiting", detail: "Waiting to read the image" });
      this.queue(id, (item.agreed = () => this.readImage(item)));
      void this.pump();
      return;
    }
    if (!item?.read || item.state !== "scanned") return;
    this.set(item, { state: "waiting", detail: item.read.scanned.length ? "Waiting to read the scanned pages" : "Waiting to read the pictures" });
    this.queue(id, (item.agreed = () => this.ocr(item)));
    void this.pump();
  }

  /** Saves a waiting PDF without its scanned pages. */
  skipScanned(id: string): void {
    const item = this.find(id);
    if (!item?.read || item.state !== "scanned") return;
    this.set(item, { state: "waiting", detail: "Waiting" });
    this.queue(id, () => this.save(item, false));
    void this.pump();
  }

  /** Cancels a file (stopping its reading if it has started) and removes its row. */
  remove(id: string): void {
    const item = this.find(id);
    if (!item) return;
    item.controller?.abort();
    void item.read?.doc.loadingTask.destroy();
    item.opened = item.transcription = item.agreed = undefined;
    this.tasks = this.tasks.filter((t) => t.id !== id);
    this.items = this.items.filter((i) => i.id !== id);
    this.emit();
  }

  stop(): void {
    this.stopped = true;
    for (const item of this.items) {
      item.controller?.abort();
      void item.read?.doc.loadingTask.destroy();
    }
    this.tasks = [];
  }

  private find(id: string) {
    return this.items.find((i) => i.id === id);
  }

  private queue(id: string, run: () => Promise<void>) {
    this.tasks.push({ id, run });
  }

  private emit() {
    if (!this.stopped) this.onChange(this.uploads);
  }

  private set(item: Item, patch: Partial<Upload>) {
    Object.assign(item, patch);
    this.emit();
  }

  private fail(item: Item, message: string, retry = true) {
    item.controller = undefined;
    Object.assign(item, { state: "failed", detail: message, progress: null, retry });
    this.emit();
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let task = this.tasks.shift(); task && !this.stopped; task = this.tasks.shift()) {
        const item = this.find(task.id);
        if (!item) continue;
        try {
          await task.run();
        } catch (error) {
          if (!this.find(task.id)) continue;
          if (isAbort(error)) this.remove(task.id);
          else this.fail(item, error instanceof IngestError || error instanceof Error ? messageOf(error) : "Something went wrong. Try again.");
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private async read(item: Item): Promise<void> {
    if (item.url && !item.file) {
      const controller = (item.controller = new AbortController());
      this.set(item, { state: "reading", detail: "Fetching the page", progress: null });
      const result = await endpoints.fromUrl(this.notebookId, item.url, controller.signal);
      if ("source" in result) {
        this.done(item, { source: result.source, usedOcr: false, ...(item.replaces ? { replaces: item.replaces } : {}) });
        return;
      }
      // A link to a PDF: read like an uploaded one.
      const name = decodeURIComponent(new URL(result.url).pathname.split("/").pop() || "") || new URL(result.url).hostname;
      item.file = new File([result.pdf], /\.pdf$/iu.test(name) ? name : `${name}.pdf`, { type: MIME.pdf });
      item.origin = result.url;
    }
    const file = item.file;
    if (!file) return;
    const type = fileType(file);
    if (!type) return this.fail(item, UNSUPPORTED, false);
    const controller = (item.controller = new AbortController());
    this.set(item, { state: "reading", detail: "Reading the file", progress: null });
    if (type === "pdf") {
      if (file.size > LIMITS.pdfBytes) throw new IngestError("PDFs can be up to 50 MB.");
      const read = await readPdf(await fileBytes(file), (done, total) => this.set(item, { detail: `Reading page ${done} of ${total}`, progress: done / total }), controller.signal);
      item.read = read;
      if (toRead(read).total) {
        this.set(item, { state: "scanned", pictures: !read.scanned.length, detail: scanPrompt(read), progress: null });
        return;
      }
      return this.save(item, false);
    }
    if (type === "image") {
      if (file.size > LIMITS.imageBytes) throw new IngestError("Images can be up to 30 MB.");
      item.scaled = await scaleImage(file);
      this.set(item, { state: "scanned", image: true, detail: "Read this image with a vision model? This uses your allowance.", progress: null });
      return;
    }
    if (type === "audio") {
      this.set(item, { detail: "Reading the recording" });
      let opened: OpenedRecording;
      try {
        opened = await openRecording(file, { signal: controller.signal, onDecoding: () => this.set(item, { detail: "Decoding the recording" }) });
      } catch (error) {
        // Too long, too large or undecodable: trying again would not help.
        if (error instanceof AudioError) return this.fail(item, error.message, false);
        throw error;
      }
      item.opened = opened;
      const { parts, dollars, minutes } = estimate(opened.seconds);
      this.set(item, {
        state: "scanned",
        recording: true,
        progress: null,
        detail: `A recording of ${opened.kind === "mp3" ? "about " : ""}${formatDuration(opened.seconds)}. Transcribe it with a speech model? This uses your allowance: ${formatCost(dollars)} (${plural(parts, "part")}, about ${plural(minutes, "minute")}).`,
      });
      return;
    }
    const read = await readTextFile(file, type);
    this.set(item, { state: "saving", detail: "Saving", progress: null });
    const result = await submitSource(this.notebookId, { ...read.source, title: titleFromName(file.name), title_auto: true, ...(item.language ? { language: item.language } : {}) }, read.original);
    this.done(item, { source: result.source, ...(result.warning ? { notice: result.warning } : {}), usedOcr: false });
  }

  private async checkRoom(item: Item): Promise<void> {
    await checkRoom(this.notebookId, "choose Retry");
    // Removed while the server was asked: nothing may be read.
    item.controller?.signal.throwIfAborted();
  }

  private async ocr(item: Item): Promise<void> {
    const read = item.read;
    if (!read) return;
    if (read.scanned.length > LIMITS.scannedPages) throw new IngestError(`A source can have up to ${LIMITS.scannedPages} scanned pages read this way. Split the PDF into parts.`);
    const controller = (item.controller = new AbortController());
    const { total: all, noun } = toRead(read);
    this.set(item, { state: "ocr", detail: `Reading ${noun} ${read.read?.done.size ?? 0} of ${all}`, progress: 0 });
    await this.checkRoom(item);
    const { truncated, failed } = await ocrPages(read, item.language, (done, total) => this.set(item, { detail: `Reading ${noun} ${done} of ${total}`, progress: done / total }), controller.signal);
    const extra = `${failed ? `${plural(failed, noun)} could not be read. ` : ""}${truncated ? `${plural(truncated, noun)} had more text than the model could return.` : ""}`.trim();
    return this.save(item, true, extra || undefined);
  }

  /** Reads a waiting image with the vision model and saves it as a one-page source, the scaled JPEG as its original. */
  private async readImage(item: Item): Promise<void> {
    const scaled = item.scaled;
    if (!scaled) return;
    const controller = (item.controller = new AbortController());
    this.set(item, { image: false });
    if (!item.imageText) {
      this.set(item, { state: "ocr", detail: "Reading the image", progress: null });
      await this.checkRoom(item);
      item.imageText = await endpoints.ocr(scaled.base64, item.language, controller.signal);
    }
    const result = item.imageText;
    if (!result.text.trim()) return this.fail(item, "No text was found in this image.", false);
    this.set(item, { state: "saving", detail: "Saving the text and the image", progress: null });
    const saved = await submitSource(this.notebookId, { kind: "image", text: result.text, title: titleFromName(item.file?.name ?? item.name), title_auto: true, ...(item.language ? { language: item.language } : {}) }, { blob: scaled.blob, type: MIME.jpeg });
    item.scaled = undefined;
    const notice = [result.truncated ? "The image had more text than the model could return." : "", saved.warning ?? ""].filter(Boolean).join(" ");
    this.done(item, { source: saved.source, ...(notice ? { notice } : {}), usedOcr: true });
  }

  /**
   * Transcribes a recording part by part, one call each, then saves the transcript. A failure keeps
   * the parts done so far: Retry sends the failed part again and goes on.
   */
  private async transcribe(item: Item): Promise<void> {
    const opened = item.opened;
    if (!opened) return;
    const controller = (item.controller = new AbortController());
    const job = (item.transcription ??= new RecordingTranscription(opened.source));
    const total = estimate(opened.seconds).parts;
    // The part count is an estimate (parts are cut at pauses), so the last ones are not numbered past it.
    const show = (done: number) => this.set(item, { state: "transcribing", detail: done + 1 < total ? `Transcribing part ${done + 1} of about ${total}` : "Transcribing the last parts", progress: Math.min(1, done / total) });
    show(job.done);
    await this.checkRoom(item);
    try {
      await job.run((wav, signal) => endpoints.transcribe(wav, item.language, signal), show, controller.signal);
    } catch (error) {
      if (isAbort(error) || controller.signal.aborted) throw error;
      throw new IngestError(`Stopped at part ${job.done + 1}: ${messageOf(error)}${job.done ? ` Retry carries on from part ${job.done + 1}; the parts already done are kept.` : ""}`);
    }
    if (!job.cues.length) {
      item.opened = item.transcription = undefined;
      return this.fail(item, "No speech was found in this recording.", false);
    }
    this.set(item, { state: "saving", detail: "Saving the transcript", progress: null });
    const { text, pages } = transcriptToText(job.cues);
    checkLength(text);
    const language = item.language ?? job.language ?? undefined;
    const result = await submitSource(this.notebookId, { kind: "transcript", text, pages, title: titleFromName(item.file?.name ?? item.name), title_auto: true, ...(language ? { language } : {}) });
    item.opened = item.transcription = undefined;
    this.done(item, { source: result.source, usedOcr: true });
  }

  private async save(item: Item, usedOcr: boolean, extra?: string): Promise<void> {
    const read = item.read;
    if (!read) return;
    this.set(item, { state: "saving", detail: "Saving the text and the original file", progress: null });
    const body = pdfSource(read);
    const file = item.file;
    if (!file) return;
    const result = await submitSource(this.notebookId, { ...body, title: titleFromName(file.name), title_auto: true, ...(item.language ? { language: item.language } : {}), ...(item.origin ? { origin: item.origin } : {}) }, { blob: file, type: MIME.pdf }, { metadataTitle: read.meta.title, metadataAuthor: read.meta.author });
    void read.doc.loadingTask.destroy();
    item.read = undefined;
    const notice = [extra, result.warning].filter(Boolean).join(" ");
    this.done(item, { source: result.source, ...(notice ? { notice } : {}), usedOcr, ...(item.replaces ? { replaces: item.replaces } : {}) });
  }

  private done(item: Item, saved: Saved) {
    this.items = this.items.filter((i) => i !== item);
    this.onSaved(saved);
    this.emit();
  }
}
