import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { TextWindow } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { Modal } from "../components/Modal";
import { useNotebook, type ViewerTarget } from "../pages/notebookContext";
import { OriginalPage } from "./OriginalPage";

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

export function SourceViewer({ target, onClose }: { target: ViewerTarget; onClose: () => void }) {
  const { notebookId, sources } = useNotebook();
  const source = sources.find((s) => s.id === target.sourceId);
  const [view, setView] = useState<TextWindow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [original, setOriginal] = useState<number | null>(null);
  const markRef = useRef<HTMLElement | null>(null);
  const scrolled = useRef(false);

  const load = (query: { around?: number; from?: number; to?: number }) => {
    setLoading(true);
    setError(null);
    endpoints.sourceText(notebookId, target.sourceId, query).then(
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

  useEffect(() => {
    scrolled.current = false;
    load(target.seq !== undefined ? { around: target.seq } : { from: 0, to: 2 });
  }, [notebookId, target.sourceId, target.seq]);

  useLayoutEffect(() => {
    if (view && markRef.current && !scrolled.current) {
      markRef.current.scrollIntoView?.({ block: "center" });
      scrolled.current = true;
    }
  }, [view]);

  const transcript = source?.kind === "transcript";
  const pages = view ? slicePages(view, target.seq, transcript ? "At" : "Page") : [];
  const highlightedPage = pages.find((p) => p.pieces.some((piece) => piece.mark))?.index ?? view?.from ?? 0;
  const canShowOriginal = Boolean(source?.has_original && source.original_type === "application/pdf");
  const citedPage = view?.pages.find((p) => p.index === highlightedPage);

  const title = source ? `S${source.n} · ${source.title}` : "Source";
  let content: ReactNode;
  if (error) content = <p className="error-text" role="alert">{error}</p>;
  else if (!view) content = <p className="loading" role="status">Loading the source…</p>;
  else
    content = (
      <div className="viewer-text" aria-busy={loading}>
        {pages.map((page) => (
          <section key={page.index} className="viewer-page" aria-label={page.label || undefined}>
            {page.label ? <h3 className="viewer-page-label">{page.label}</h3> : null}
            <div className="viewer-page-text">
              {page.pieces.map((piece, i) =>
                piece.mark ? (
                  <mark
                    key={i}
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
    <Modal title={title} onClose={onClose} className="modal-viewer">
      <div className="viewer-tools">
        {view ? (
          <p className="viewer-position">
            {view.page_count > 1 ? `${transcript ? "Sections" : "Pages"} ${view.from + 1}–${view.to + 1} of ${view.page_count}` : ""}
          </p>
        ) : null}
        <div className="viewer-buttons">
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
            <button type="button" className="button secondary small" aria-pressed={original !== null} onClick={() => setOriginal((o) => (o === null ? highlightedPage : null))}>
              {original === null ? "Show original page" : "Show text"}
            </button>
          ) : null}
        </div>
      </div>
      {original !== null && canShowOriginal ? (
        <OriginalPage notebookId={notebookId} sourceId={target.sourceId} pageIndex={original} pageLabel={citedPage?.label ?? null} />
      ) : (
        content
      )}
    </Modal>
  );
}
