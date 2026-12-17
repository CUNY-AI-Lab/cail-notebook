import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { openPdf, renderPage } from "../ingest/pdf";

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

/** One page of the stored PDF, drawn with pdf.js. */
export function OriginalPage({ notebookId, sourceId, pageIndex, pageLabel }: { notebookId: string; sourceId: string; pageIndex: number; pageLabel: string | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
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
        await renderPage(doc, n, canvas.current, 1400);
        if (live) setError(null);
      })
      .catch((e) => live && setError(messageOf(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [notebookId, sourceId, page]);

  return (
    <div className="original-page">
      <div className="viewer-tools">
        <p className="viewer-position" role="status">
          {loading ? "Loading the original…" : count ? `Original page ${page} of ${count}${page === pageIndex + 1 && pageLabel && pageLabel !== String(page) ? ` (${pageLabel})` : ""}` : ""}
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
      <canvas ref={canvas} className="original-canvas" role="img" aria-label={`Original page ${page} of the PDF`} />
    </div>
  );
}
