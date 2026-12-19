// "Make my own copy" (a member, when the owner allows it) and "Duplicate" (the owner): a new
// notebook of one's own with the sources' text and search index, filled one part at a time
// (plan section 13). An unfinished copy can be continued from its own page.
import { useEffect, useRef, useState } from "react";
import { ApiError, isAbort, messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { Modal } from "../components/Modal";
import { navigate, notebookPath } from "../lib/route";

/** Copies every source not yet copied, part by part; skips a source the original no longer has. */
export async function fillCopy(copyId: string, sources: Array<{ n: number }>, done: number[], onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<void> {
  let count = sources.filter((s) => done.includes(s.n)).length;
  onProgress(count, sources.length);
  for (const { n } of sources) {
    if (done.includes(n)) continue;
    for (let part = 0; ; part++) {
      signal.throwIfAborted();
      try {
        if ((await endpoints.copyStep(copyId, n, part, signal)).done) break;
      } catch (e) {
        if (e instanceof ApiError && e.code === "source_gone") break;
        throw e;
      }
    }
    onProgress(++count, sources.length);
  }
  await endpoints.finishCopy(copyId);
}

export function CopyDialog({ notebookId, title, owner, resume, onClose, onFinished }: { notebookId: string; title: string; owner: boolean; resume?: boolean; onClose: () => void; onFinished?: () => void }) {
  const [phase, setPhase] = useState<"ask" | "copying" | "failed">(resume ? "copying" : "ask");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const copyId = useRef<string | null>(resume ? notebookId : null);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  const run = async () => {
    setPhase("copying");
    setError(null);
    const abort = (controller.current = new AbortController());
    try {
      let sources: Array<{ n: number }>;
      let done: number[] = [];
      if (!copyId.current) {
        const started = await endpoints.startCopy(notebookId);
        copyId.current = started.notebook.id;
        sources = started.sources;
      } else {
        const now = await endpoints.copyProgress(copyId.current);
        sources = now.sources;
        done = now.done;
      }
      await fillCopy(copyId.current, sources, done, (d, t) => setProgress({ done: d, total: t }), abort.signal);
      if (resume) {
        onFinished?.();
        onClose();
      } else navigate(notebookPath(copyId.current));
    } catch (e) {
      if (isAbort(e)) return;
      setError(messageOf(e));
      setPhase("failed");
    }
  };

  useEffect(() => {
    if (resume) void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const heading = owner ? "Duplicate this notebook" : "Make your own copy";
  return (
    <Modal title={heading} onClose={onClose} className="modal-small" busy={phase === "copying"}>
      <div className="settings-form copy-dialog">
        {phase === "ask" ? (
          <>
            <p>
              A new notebook of yours, “Copy of {title}”, with the sources’ text and search index. The original files, conversations, notes and study aids are not copied.
            </p>
            {owner ? null : <p className="help">The copy is yours: losing access to this notebook later does not remove it.</p>}
          </>
        ) : null}
        <p role="status" className={phase === "ask" ? "sr-only" : undefined}>
          {phase === "copying" ? (progress ? `Copying sources: ${progress.done} of ${progress.total}.` : "Starting the copy…") : phase === "failed" && progress ? `Copied ${progress.done} of ${progress.total} sources.` : ""}
        </p>
        {phase !== "ask" && progress ? <progress className="copy-progress" max={progress.total} value={progress.done} aria-label="Copying sources" /> : null}
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          {phase === "copying" ? null : (
            <button type="button" className="button secondary" onClick={onClose}>
              {phase === "failed" ? "Close" : "Cancel"}
            </button>
          )}
          {phase === "ask" ? (
            <button type="button" className="button primary" onClick={() => void run()}>
              {owner ? "Duplicate" : "Make my copy"}
            </button>
          ) : null}
          {phase === "failed" && copyId.current ? (
            <button type="button" className="button primary" onClick={() => void run()}>
              Continue
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
