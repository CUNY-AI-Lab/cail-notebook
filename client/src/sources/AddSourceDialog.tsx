import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { MAX_ADDRESSES, parseAddresses } from "./addresses";
import type { SourceSummary } from "../../../shared/types";
import { isAbort, messageOf } from "../api/client";
import { endpoints, type NewSource } from "../api/endpoints";
import { Modal } from "../components/Modal";
import { ACCEPT, checkRoom, IngestError, LIMITS, MIME, ocrPages, pdfSource, readPdf, scanPrompt, submitSource, titleFromName, toRead, validLanguage, type PdfRead } from "../ingest/ingest";
import { useApp } from "../lib/appContext";
import { plural } from "../lib/format";
import { useNotebook, type AddMode } from "../pages/notebookContext";

type Mode = AddMode;
type Phase = "form" | "reading" | "ocr-confirm" | "ocr" | "saving" | "done";

interface PendingPdf {
  read: PdfRead;
  blob: Blob;
  title: string;
  /** The title was made from the address, not typed. */
  titleAuto: boolean;
  origin?: string;
}

const MODES: Array<{ id: Mode; label: string }> = [
  { id: "file", label: "Upload files" },
  { id: "paste", label: "Paste text" },
  { id: "url", label: "Web address" },
];

/**
 * The Add a source dialog. Files leave it at once: choosing them closes the dialog and each file
 * becomes a row in the Sources list with its own progress (several at a time; they can also be
 * dropped anywhere on the notebook). Pasted text and web addresses are added here.
 */
export function AddSourceDialog({ onClose, initialMode = "file" }: { onClose: () => void; initialMode?: AddMode }) {
  const { notebookId, updateSource, index, touched, uploadFiles, uploadUrls } = useNotebook();
  const { refreshQuota } = useApp();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [phase, setPhase] = useState<Phase>("form");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [language, setLanguage] = useState("");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [scannedCount, setScannedCount] = useState(0);
  const [scanQuestion, setScanQuestion] = useState("");
  const pending = useRef<PendingPdf | null>(null);
  const controller = useRef<AbortController | null>(null);
  const ids = { file: useId(), title: useId(), text: useId(), url: useId(), language: useId(), languageHelp: useId() };
  const busy = phase === "reading" || phase === "ocr" || phase === "saving";

  useEffect(
    () => () => {
      controller.current?.abort();
      void pending.current?.read.doc.loadingTask.destroy();
    },
    [],
  );

  const finish = (result: { source: SourceSummary; warning?: string }, extra?: string) => {
    updateSource(result.source);
    index(result.source);
    touched();
    const message = [extra, result.warning].filter(Boolean).join(" ");
    if (message) {
      setNotice(message);
      setPhase("done");
    } else onClose();
  };

  const fail = (e: unknown) => {
    if (isAbort(e)) {
      setPhase("form");
      setProgress("");
      return;
    }
    setError(e instanceof IngestError || e instanceof Error ? messageOf(e) : "Something went wrong. Try again.");
    setPhase("form");
    setProgress("");
  };

  const sourceFields = (): Pick<NewSource, "language"> => (language ? { language } : {});

  const savePdf = async (pdf: PendingPdf, extra?: string) => {
    setPhase("saving");
    setProgress("Saving the text and the original file…");
    const body = pdfSource(pdf.read);
    const result = await submitSource(notebookId, { ...body, title: pdf.title, ...(pdf.titleAuto ? { title_auto: true } : {}), ...sourceFields(), ...(pdf.origin ? { origin: pdf.origin } : {}) }, { blob: pdf.blob, type: MIME.pdf }, { metadataTitle: pdf.read.meta.title, metadataAuthor: pdf.read.meta.author });
    void pdf.read.doc.loadingTask.destroy();
    pending.current = null;
    finish(result, extra);
  };

  const startPdf = async (data: ArrayBuffer, blob: Blob, pdfTitle: string, titleAuto: boolean, origin?: string) => {
    const signal = (controller.current = new AbortController()).signal;
    setPhase("reading");
    setProgress("Opening the PDF…");
    const read = await readPdf(data, (done, total) => setProgress(`Reading page ${done} of ${total}…`), signal);
    const pdf: PendingPdf = { read, blob, title: pdfTitle, titleAuto, ...(origin ? { origin } : {}) };
    pending.current = pdf;
    if (toRead(read).total) {
      setScannedCount(toRead(read).total);
      setScanQuestion(scanPrompt(read));
      setPhase("ocr-confirm");
      return;
    }
    await savePdf(pdf);
  };

  const runOcr = async () => {
    const pdf = pending.current;
    if (!pdf) return;
    const signal = (controller.current = new AbortController()).signal;
    const { total: all, noun } = toRead(pdf.read);
    setError(null);
    setPhase("ocr");
    setProgress(`Reading ${noun} ${pdf.read.read?.done.size ?? 0} of ${all}…`);
    try {
      await checkRoom(notebookId, "try again");
      signal.throwIfAborted();
      const { truncated, failed } = await ocrPages(pdf.read, language || undefined, (done, total) => setProgress(`Reading ${noun} ${done} of ${total}…`), signal);
      refreshQuota();
      const extra = `${failed ? `${plural(failed, noun)} could not be read. ` : ""}${truncated ? `${plural(truncated, noun)} had more text than the model could return.` : ""}`.trim();
      await savePdf(pdf, extra || undefined);
    } catch (e) {
      fail(e);
      // Back to the question, not the address: the pages already read are kept, and paid for once.
      if (pending.current && !isAbort(e)) setPhase("ocr-confirm");
    }
  };

  const skipOcr = async () => {
    const pdf = pending.current;
    if (!pdf) return;
    try {
      await savePdf(pdf);
    } catch (e) {
      fail(e);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (!validLanguage(language)) {
      setError("Write the language as a code like en, es or zh-Hant, or leave it empty.");
      return;
    }
    try {
      if (mode === "paste") {
        if (!text.trim()) throw new IngestError("Paste some text first.");
        if (text.length > LIMITS.chars) throw new IngestError("This text is longer than the 1.5 million characters one source can hold. Split it into parts.");
        setPhase("saving");
        setProgress("Saving…");
        finish(await submitSource(notebookId, { kind: "text", title: title.trim() || "Pasted text", text, ...sourceFields() }));
        return;
      }
      if (mode === "url") {
        const parsed = parseAddresses(url);
        if (parsed.invalid.length) throw new IngestError(`Each line should be one web address that starts with http:// or https://. Check: ${parsed.invalid[0]}`);
        if (parsed.tooMany) throw new IngestError(`Add up to ${MAX_ADDRESSES} addresses at a time.`);
        if (!parsed.urls.length) throw new IngestError("Give a web address that starts with http:// or https://.");
        if (parsed.urls.length > 1) {
          // Several: each becomes a row in the sources list with its own result.
          uploadUrls(parsed.urls, language || undefined);
          onClose();
          return;
        }
        const address = parsed.urls[0] as string;
        const signal = (controller.current = new AbortController()).signal;
        setPhase("reading");
        setProgress("Fetching the page…");
        const result = await endpoints.fromUrl(notebookId, address, signal);
        if ("source" in result) {
          finish(result);
          return;
        }
        const name = decodeURIComponent(new URL(result.url).pathname.split("/").pop() || "") || new URL(result.url).hostname;
        await startPdf(result.pdf, new Blob([result.pdf], { type: MIME.pdf }), title.trim() || titleFromName(name), !title.trim(), result.url);
        return;
      }
      throw new IngestError("Choose files to add.");
    } catch (e) {
      fail(e);
    }
  };

  const cancel = () => {
    controller.current?.abort();
    void pending.current?.read.doc.loadingTask.destroy();
    pending.current = null;
    setPhase("form");
    setProgress("");
  };

  return (
    <Modal title="Add a source" onClose={onClose} busy={busy} className="modal-add">
      {phase === "done" ? (
        <div>
          <p role="status">The source was added and is being indexed.</p>
          {notice ? <p className="notice">{notice}</p> : null}
          <div className="dialog-actions">
            <button type="button" className="button primary" onClick={onClose} autoFocus>
              Done
            </button>
          </div>
        </div>
      ) : phase === "ocr-confirm" ? (
        <div>
          <p>
            {error ? (pending.current?.read.read?.done.size ? `${pending.current.read.read.done.size} of ${plural(scannedCount, toRead(pending.current.read).noun)} already read and kept.` : "Nothing has been read yet.") : scanQuestion}
          </p>
          {error ? (
            <p className="error-text" role="alert">
              {error}
            </p>
          ) : null}
          {scannedCount > LIMITS.scannedPages ? (
            <p className="error-text">A source can have up to {LIMITS.scannedPages} scanned pages read this way. Split the PDF into parts, or add it without the scanned pages.</p>
          ) : null}
          <div className="dialog-actions">
            <button type="button" className="button secondary" onClick={cancel}>
              Cancel
            </button>
            <button type="button" className="button secondary" onClick={() => void skipOcr()}>
              Add without them
            </button>
            <button type="button" className="button primary" onClick={() => void runOcr()} disabled={scannedCount > LIMITS.scannedPages} autoFocus>
              {error ? "Try again" : pending.current?.read.scanned.length ? "Read scanned pages" : "Read the pictures"}
            </button>
          </div>
        </div>
      ) : phase === "ocr" ? (
        <div className="ocr-progress">
          <p role="status" aria-live="polite">
            {progress}
          </p>
          <button type="button" className="button secondary" onClick={cancel}>
            Cancel
          </button>
        </div>
      ) : (
        <form onSubmit={submit} noValidate>
          <fieldset className="segmented" disabled={busy}>
            <legend className="sr-only">How to add the source</legend>
            {MODES.map((m) => (
              <label key={m.id} className={`segment${mode === m.id ? " segment-active" : ""}`}>
                <input type="radio" name="add-mode" value={m.id} checked={mode === m.id} onChange={() => { setMode(m.id); setError(null); }} />
                <span>{m.label}</span>
              </label>
            ))}
          </fieldset>

          {mode === "file" ? (
            <>
              <div className="field field-narrow">
                <label htmlFor={ids.language}>
                  Language <span className="optional">(optional)</span>
                </label>
                <input id={ids.language} value={language} maxLength={20} onChange={(e) => setLanguage(e.target.value.trim())} placeholder="e.g. en, es" aria-describedby={ids.languageHelp} />
              </div>
              <div className="field">
                <label htmlFor={ids.file}>Files</label>
                <input
                  id={ids.file}
                  type="file"
                  accept={ACCEPT}
                  multiple
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (!files.length) return;
                    if (!validLanguage(language)) {
                      setError("Write the language as a code like en, es or zh-Hant, or leave it empty.");
                      e.target.value = "";
                      return;
                    }
                    uploadFiles(files, language || undefined);
                    onClose();
                  }}
                />
                <p className="help">Choose one or several. PDF (up to 50 MB; scanned pages can be read by a vision model), Word .docx (20 MB), PowerPoint .pptx (50 MB; the text and speaker notes), an image (JPEG, PNG or WebP, read by a vision model), TXT or Markdown, SRT or VTT captions, a Media Tools transcript (.json), or a recording to transcribe with a speech model (MP3 or WAV up to 4 hours; M4A, MP4, MOV, WebM, Ogg or FLAC up to 20 minutes, since those are read whole in your browser; the recording itself is not kept). You can also drop files anywhere on the notebook.</p>
              </div>
            </>
          ) : null}
          {mode === "paste" ? (
            <div className="field">
              <label htmlFor={ids.text}>Text</label>
              <textarea id={ids.text} rows={10} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
            </div>
          ) : null}
          {mode === "url" ? (
            <div className="field">
              <label htmlFor={ids.url}>Web addresses</label>
              <textarea id={ids.url} rows={3} inputMode="url" placeholder="https://" value={url} disabled={busy} onChange={(e) => setUrl(e.target.value)} spellCheck={false} autoComplete="off" />
              <p className="help">One address per line, up to {MAX_ADDRESSES}. Each page's main text is kept, not its layout or images. A link to a PDF is read like an uploaded PDF.</p>
            </div>
          ) : null}

          {mode !== "file" ? (
            <div className="field-row">
              <div className="field">
                <label htmlFor={ids.title}>Title {mode !== "paste" ? <span className="optional">{mode === "url" ? "(optional; one address only)" : "(optional)"}</span> : null}</label>
                <input id={ids.title} value={title} maxLength={300} disabled={busy} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="field field-narrow">
                <label htmlFor={ids.language}>
                  Language <span className="optional">(optional)</span>
                </label>
                <input id={ids.language} value={language} maxLength={20} disabled={busy} onChange={(e) => setLanguage(e.target.value.trim())} placeholder="e.g. en, es" aria-describedby={ids.languageHelp} />
              </div>
            </div>
          ) : null}
          <p className="help" id={ids.languageHelp}>
            The language helps split the text into sentences and read scanned pages.
          </p>

          {error ? (
            <p className="error-text" role="alert">
              {error}
            </p>
          ) : null}
          <p className="progress-text" role="status" aria-live="polite">
            {busy ? progress : ""}
          </p>

          <div className="dialog-actions">
            {busy && phase !== "saving" ? (
              <button type="button" className="button secondary" onClick={cancel}>
                Cancel
              </button>
            ) : (
              <button type="button" className="button secondary" onClick={onClose} disabled={busy}>
                Close
              </button>
            )}
            {mode !== "file" ? (
              <button type="submit" className="button primary" disabled={busy}>
                {busy ? "Working…" : "Add source"}
              </button>
            ) : null}
          </div>
        </form>
      )}
    </Modal>
  );
}
