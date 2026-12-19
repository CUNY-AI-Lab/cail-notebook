import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { TextWindow } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { Modal } from "../components/Modal";
import { reducedMotion } from "../lib/motion";
import { windowAround } from "../lib/sourceWindows";
import { useNotebook, type ViewerTarget } from "../pages/notebookContext";
import { OriginalPage } from "./OriginalPage";
import { Skeleton } from "../components/Skeleton";
import { askText, readSelection, selectionNote, type ReaderSelection } from "./selection";
import { labelSeconds } from "../../../shared/transcribe";
import { parseTime } from "../ingest/transcripts";

const NEED_SELECTION = "Select some text in the source first";

/** The page unit a reader shows for a kind of source. */
export const pageUnit = (kind: string | undefined) => (kind === "transcript" ? "At" : kind === "pptx" ? "Slide" : "Page");

/** An image source's kept original, shown from a blob URL. */
function OriginalImage({ notebookId, sourceId, title }: { notebookId: string; sourceId: string; title: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let made: string | null = null;
    endpoints.getOriginal(notebookId, sourceId, controller.signal).then(
      (bytes) => {
        made = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
        setUrl(made);
      },
      (e) => {
        if (!controller.signal.aborted) setError(messageOf(e));
      },
    );
    return () => {
      controller.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [notebookId, sourceId]);
  if (error) return <p className="error-text" role="alert">{error}</p>;
  if (!url) return <Skeleton label="Loading the image"><span className="skeleton skeleton-line" /></Skeleton>;
  return <img className="original-image" src={url} alt={`Original image of ${title}`} />;
}

/** "Ask about selection" and "Add selection to a note": enabled while text in the reader is selected. */
function SelectionTools({ textRef, view, sourceN }: { textRef: RefObject<HTMLDivElement | null>; view: TextWindow; sourceN: number }) {
  const { notebookId, draftQuestion, setNotes } = useNotebook();
  const [selection, setSelection] = useState<ReaderSelection | null>(null);
  const [status, setStatus] = useState("");
  // The last selection, kept while a button takes focus (which can clear the selection on some browsers).
  const last = useRef<ReaderSelection | null>(null);
  useEffect(() => {
    const update = () => {
      const root = textRef.current;
      const found = root ? readSelection(root, view) : null;
      setSelection(found);
      if (found) last.current = found;
      else if (!root?.ownerDocument.activeElement?.closest(".selection-tools")) last.current = null;
    };
    update();
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, [textRef, view]);
  const current = selection ?? last.current;
  const ask = () => {
    if (!current) return;
    draftQuestion(askText(current.text));
  };
  const note = async () => {
    if (!current) return;
    try {
      const { note: made } = await endpoints.createNote(notebookId, selectionNote(current.text, sourceN, current.seq));
      setNotes((notes) => [made, ...notes]);
      setStatus("Added to notes");
    } catch (e) {
      setStatus(`Could not add the note: ${messageOf(e)}`);
    }
  };
  const disabled = !current;
  return (
    <div className="selection-tools">
      <button type="button" className="button secondary small" aria-disabled={disabled} title={disabled ? NEED_SELECTION : undefined} onClick={() => !disabled && ask()}>
        Ask about selection
      </button>
      <button type="button" className="button secondary small" aria-disabled={disabled} title={disabled ? NEED_SELECTION : undefined} onClick={() => !disabled && void note()}>
        Add selection to a note
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {status}
      </span>
    </div>
  );
}

export interface PageSlice {
  index: number;
  label: string;
  /** Text pieces of the page; `mark` pieces belong to the highlighted passage. */
  pieces: Array<{ text: string; mark: boolean }>;
}

/** Splits a text window into pages, marking the characters of passage `seq` (pure). */
export function slicePages(window: TextWindow, seq: number | undefined, unit = "Page"): PageSlice[] {
  const passage = seq === undefined ? undefined : window.passages.find((p) => p.seq === seq);
  return window.pages.map((page) => {
    const start = page.start - window.offset;
    const end = page.end - window.offset;
    const text = window.text.slice(start, end);
    const label = page.label ? `${unit} ${page.label}` : window.page_count > 1 ? `Part ${page.index + 1}` : "";
    if (!passage) return { index: page.index, label, pieces: [{ text, mark: false }] };
    const a = Math.max(start, Math.min(end, passage.start - window.offset)) - start;
    const b = Math.max(start, Math.min(end, passage.end - window.offset)) - start;
    const pieces = [
      { text: text.slice(0, a), mark: false },
      { text: text.slice(a, b), mark: true },
      { text: text.slice(b), mark: false },
    ].filter((piece) => piece.text.length > 0);
    return { index: page.index, label, pieces };
  });
}

/** The reader's content: page tools, then the text with the cited passage marked and centred. */
/** "Sections": jumps to the first passage of a section of a long source's outline. */
function SectionPicker({ sections, current, onPick }: { sections: NonNullable<TextWindow["sections"]>; current: number | undefined; onPick: (seq: number) => void }) {
  const id = useId();
  const at = current === undefined ? undefined : [...sections].reverse().find((s) => s.from_seq <= current);
  return (
    <span className="section-picker">
      <label htmlFor={id}>Sections</label>
      <select id={id} value={at ? String(at.idx) : ""} onChange={(e) => {
        const section = sections.find((s) => String(s.idx) === e.target.value);
        if (section) onPick(section.from_seq);
      }}>
        {at ? null : <option value="">Choose a section</option>}
        {sections.map((s) => (
          <option key={s.idx} value={String(s.idx)}>
            {s.idx + 1}. {s.title}
          </option>
        ))}
      </select>
    </span>
  );
}

/** "Go to" a time in a transcript: opens the section that covers it. */
function GoToTime({ onGo }: { onGo: (seconds: number) => void }) {
  const id = useId();
  const errorId = useId();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="go-to-time"
      onSubmit={(e) => {
        e.preventDefault();
        const seconds = parseTime(value);
        if (seconds === null) setError("Write a time like 12:34 or 1:02:03.");
        else {
          setError(null);
          onGo(seconds);
        }
      }}
    >
      <label htmlFor={id}>Go to</label>
      <input id={id} value={value} onChange={(e) => setValue(e.target.value)} placeholder="12:34" inputMode="numeric" size={7} autoComplete="off" spellCheck={false} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} />
      <button type="submit" className="button secondary small">
        Go
      </button>
      {error ? (
        <span id={errorId} className="error-text" role="alert">
          {error}
        </span>
      ) : null}
    </form>
  );
}

/** "Page or text": remembered per source for the session, for PDFs with their original kept. */
const VIEW_KEY = (sourceId: string) => `cail-notebook:reader-view:${sourceId}`;
export function preferredView(sourceId: string): "page" | "text" {
  try {
    return sessionStorage.getItem(VIEW_KEY(sourceId)) === "page" ? "page" : "text";
  } catch {
    return "text";
  }
}
function preferView(sourceId: string, view: "page" | "text"): void {
  try {
    sessionStorage.setItem(VIEW_KEY(sourceId), view);
  } catch {
    // Storage may be off; the choice then lasts only while the reader is open.
  }
}

function SourceReader({ target }: { target: ViewerTarget }) {
  const { notebookId, sources, openViewer } = useNotebook();
  const source = sources.find((s) => s.id === target.sourceId);
  const [view, setView] = useState<TextWindow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [original, setOriginal] = useState<number | null>(null);
  const markRef = useRef<HTMLElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const scrolled = useRef(false);
  const viewApplied = useRef(false);
  // After "Go to", the first section shown takes focus (and so is scrolled to).
  const goneTo = useRef(false);
  // The source shown before this target: moving within one source scrolls smoothly.
  const shown = useRef<string | null>(null);
  const smooth = useRef(false);

  const settle = (request: Promise<TextWindow>) => {
    setLoading(true);
    setError(null);
    request.then(
      (w) => {
        markRef.current = null;
        setView(w);
        setLoading(false);
      },
      (e) => {
        setError(messageOf(e));
        setLoading(false);
      },
    );
  };
  const load = (query: { from: number; to: number }) => settle(endpoints.sourceText(notebookId, target.sourceId, query));

  useEffect(() => {
    scrolled.current = false;
    smooth.current = shown.current === target.sourceId && !reducedMotion();
    shown.current = target.sourceId;
    setOriginal(null);
    viewApplied.current = false;
    settle(target.seq !== undefined ? windowAround(notebookId, target.sourceId, target.seq) : endpoints.sourceText(notebookId, target.sourceId, { from: 0, to: 2 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notebookId, target.sourceId, target.seq]);

  useLayoutEffect(() => {
    if (view && goneTo.current) {
      goneTo.current = false;
      textRef.current?.querySelector<HTMLElement>(".viewer-page-label")?.focus();
      return;
    }
    if (view && markRef.current && !scrolled.current) {
      markRef.current.scrollIntoView?.({ block: "center", behavior: smooth.current ? "smooth" : "auto" });
      scrolled.current = true;
    }
  }, [view]);

  const transcript = source?.kind === "transcript";
  const pages = view ? slicePages(view, target.seq, pageUnit(source?.kind)) : [];
  const highlightedPage = pages.find((p) => p.pieces.some((piece) => piece.mark))?.index ?? view?.from ?? 0;
  const canShowOriginal = Boolean(source?.has_original && source.original_type === "application/pdf");
  const canShowImage = Boolean(source?.has_original && source.kind === "image");
  const citedPage = view?.pages.find((p) => p.index === highlightedPage);
  // The part of the cited passage on its page: what is marked on the drawn page.
  const citedText = target.seq !== undefined ? (pages.find((p) => p.index === highlightedPage)?.pieces.filter((piece) => piece.mark).map((piece) => piece.text).join("") ?? null) : null;

  // Opens on the page when that was the last choice for this source.
  useEffect(() => {
    if (!view || viewApplied.current) return;
    viewApplied.current = true;
    if (canShowOriginal && preferredView(target.sourceId) === "page") setOriginal(highlightedPage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  let content: ReactNode;
  if (error) content = <p className="error-text" role="alert">{error}</p>;
  else if (!view)
    content = (
      <Skeleton label="Loading the source">
        <span className="skeleton skeleton-line short" />
        <span className="skeleton skeleton-line" />
        <span className="skeleton skeleton-line" />
        <span className="skeleton skeleton-line short" />
      </Skeleton>
    );
  else
    content = (
      <div ref={textRef} className="viewer-text" aria-busy={loading}>
        {pages.map((page) => (
          <section key={page.index} className="viewer-page" aria-label={page.label || undefined}>
            {page.label ? (
              <h3 className="viewer-page-label" tabIndex={-1}>
                {page.label}
              </h3>
            ) : null}
            <div className="viewer-page-text" data-start={view.pages.find((p) => p.index === page.index)?.start ?? 0}>
              {page.pieces.map((piece, i) =>
                piece.mark ? (
                  <mark
                    key={`${target.seq}-${i}`}
                    ref={(el) => {
                      if (el && !markRef.current) markRef.current = el;
                    }}
                    className="cited-passage"
                  >
                    <span className="sr-only">Cited passage: </span>
                    {piece.text}
                  </mark>
                ) : (
                  <span key={i}>{piece.text}</span>
                ),
              )}
            </div>
          </section>
        ))}
      </div>
    );

  return (
    <>
      <div className="viewer-tools">
        {view ? (
          <p className="viewer-position">
            {view.page_count > 1 ? `${transcript ? "Sections" : source?.kind === "pptx" ? "Slides" : "Pages"} ${view.from + 1}–${view.to + 1} of ${view.page_count}` : ""}
          </p>
        ) : null}
        <div className="viewer-buttons">
          {transcript && view && original === null && view.pages.some((p) => labelSeconds(p.label) !== null) ? (
            <GoToTime
              onGo={(at) => {
                goneTo.current = true;
                settle(endpoints.sourceText(notebookId, target.sourceId, { at }));
              }}
            />
          ) : null}
          {view?.sections?.length && original === null ? <SectionPicker sections={view.sections} current={target.seq ?? view.passages[0]?.seq} onPick={(seq) => openViewer({ sourceId: target.sourceId, seq })} /> : null}
          {original === null ? (
            <>
              <button type="button" className="button secondary small" disabled={!view || view.from === 0 || loading} onClick={() => view && load({ from: Math.max(0, view.from - 3), to: view.from - 1 })}>
                Previous
              </button>
              <button type="button" className="button secondary small" disabled={!view || view.to >= view.page_count - 1 || loading} onClick={() => view && load({ from: view.to + 1, to: Math.min(view.page_count - 1, view.to + 3) })}>
                Next
              </button>
            </>
          ) : null}
          {canShowOriginal && view ? (
            <button
              type="button"
              className="button secondary small"
              aria-pressed={original !== null}
              onClick={() => {
                preferView(target.sourceId, original === null ? "page" : "text");
                setOriginal((o) => (o === null ? highlightedPage : null));
              }}
            >
              {original === null ? "Show original page" : "Show text"}
            </button>
          ) : null}
          {canShowImage && view ? (
            <button type="button" className="button secondary small" aria-pressed={original !== null} onClick={() => setOriginal((o) => (o === null ? 0 : null))}>
              {original === null ? "Show original image" : "Show text"}
            </button>
          ) : null}
        </div>
      </div>
      {original === null && view && source ? <SelectionTools textRef={textRef} view={view} sourceN={source.n} /> : null}
      {original !== null && canShowImage && source ? (
        <OriginalImage notebookId={notebookId} sourceId={target.sourceId} title={source.title} />
      ) : original !== null && canShowOriginal ? (
        <OriginalPage notebookId={notebookId} sourceId={target.sourceId} pageIndex={original} pageLabel={citedPage?.label ?? null} passage={original === highlightedPage ? citedText : null} />
      ) : (
        content
      )}
    </>
  );
}

const titleOf = (source: { n: number; title: string } | undefined) => (source ? `S${source.n} · ${source.title}` : "Source");

/**
 * The reader docked beside the conversation on a wide screen: a complementary landmark, not a
 * dialog, since the page stays usable beside it. Escape or Close puts the sources back.
 */
export function DockedReader({ target, onClose, headingRef }: { target: ViewerTarget; onClose: () => void; headingRef?: RefObject<HTMLHeadingElement | null> }) {
  const { sources } = useNotebook();
  const source = sources.find((s) => s.id === target.sourceId);
  return (
    <aside id="source-reader" className="pane reader" aria-label="Source reader">
      <div className="reader-head">
        <h2 ref={headingRef} tabIndex={-1}>
          {titleOf(source)}
        </h2>
        <button type="button" className="icon-button" aria-label="Close reader" onClick={onClose}>
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <div className="reader-body">
        <SourceReader target={target} />
      </div>
    </aside>
  );
}

/** The reader on a phone: a sheet from the bottom over the conversation, a real modal dialog. */
export function ReaderSheet({ target, onClose }: { target: ViewerTarget; onClose: () => void }) {
  const { sources } = useNotebook();
  const source = sources.find((s) => s.id === target.sourceId);
  return (
    <Modal title={titleOf(source)} onClose={onClose} className="modal-sheet" grab returnFocus={target.opener ?? null}>
      <SourceReader target={target} />
    </Modal>
  );
}
