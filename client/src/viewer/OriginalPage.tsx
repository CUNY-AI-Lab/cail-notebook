import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { openPdf, pageTextItems, renderPage } from "../ingest/pdf";
import { reducedMotion } from "../lib/motion";
import { passageBoxes } from "./pageMatch";

// Originals stay open while the page is: reopening the viewer does not fetch the file again.
const documents = new Map<string, Promise<PDFDocumentProxy>>();

function originalOf(notebookId: string, sourceId: string): Promise<PDFDocumentProxy> {
  const key = `${notebookId}/${sourceId}`;
  let doc = documents.get(key);
  if (!doc) {
    doc = endpoints.getOriginal(notebookId, sourceId).then(openPdf);
    doc.catch(() => documents.delete(key));
    documents.set(key, doc);
  }
  return doc;
}

const LONG_SIDE = 1400;

interface Marks {
  boxes: Array<[number, number, number, number]>;
  width: number;
  height: number;
}

/**
 * One page of the stored PDF, drawn with pdf.js. On the cited page, the cited passage (`passage`,
 * the part of it on that page) is marked with boxes over the drawing when it can be found there.
 */
export function OriginalPage({ notebookId, sourceId, pageIndex, pageLabel, passage }: { notebookId: string; sourceId: string; pageIndex: number; pageLabel: string | null; passage?: string | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const firstMark = useRef<HTMLSpanElement>(null);
  // null: nothing to mark on this page; "none": the passage could not be found on it.
  const [marks, setMarks] = useState<Marks | "none" | null>(null);
  const [page, setPage] = useState(pageIndex + 1);
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    originalOf(notebookId, sourceId)
      .then(async (doc) => {
        if (!live || !canvas.current) return;
        setCount(doc.numPages);
        const n = Math.min(Math.max(1, page), doc.numPages);
        setMarks(null);
        await renderPage(doc, n, canvas.current, LONG_SIDE);
        if (live) setError(null);
        if (live && passage && n === pageIndex + 1) {
          const { items, width, height } = await pageTextItems(doc, n, LONG_SIDE);
          const boxes = passageBoxes(passage, items);
          if (live) setMarks(boxes ? { boxes, width, height } : "none");
        }
      })
      .catch((e) => live && setError(messageOf(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [notebookId, sourceId, page, pageIndex, passage]);

  useEffect(() => {
    if (marks && marks !== "none") firstMark.current?.scrollIntoView?.({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
  }, [marks]);

  return (
    <div className="original-page">
      <div className="viewer-tools">
        <p className="viewer-position" role="status">
          {loading ? "Loading the original…" : count ? `Original page ${page} of ${count}${page === pageIndex + 1 && pageLabel && pageLabel !== String(page) ? ` (${pageLabel})` : ""}.` : ""}
          {!loading && marks === "none" ? " Showing the page; the passage could not be marked on it." : null}
          {!loading && marks && marks !== "none" ? " The cited passage is marked on this page." : null}
        </p>
        <div className="viewer-buttons">
          <button type="button" className="button secondary small" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>
            Previous page
          </button>
          <button type="button" className="button secondary small" disabled={!count || page >= count || loading} onClick={() => setPage((p) => p + 1)}>
            Next page
          </button>
        </div>
      </div>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <div className="original-stage">
        <canvas ref={canvas} className="original-canvas" role="img" aria-label={`Original page ${page} of the PDF${marks && marks !== "none" ? ", with the cited passage marked" : ""}`} />
        {marks && marks !== "none"
          ? marks.boxes.map(([x1, y1, x2, y2], i) => (
              <span
                key={i}
                ref={i === 0 ? firstMark : undefined}
                className="page-mark"
                aria-hidden="true"
                style={{ left: `${(x1 / marks.width) * 100}%`, top: `${(y1 / marks.height) * 100}%`, width: `${((x2 - x1) / marks.width) * 100}%`, height: `${((y2 - y1) / marks.height) * 100}%` }}
              />
            ))
          : null}
      </div>
    </div>
  );
}
