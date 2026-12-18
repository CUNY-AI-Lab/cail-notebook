import { useId, useState, type FormEvent, type ReactNode } from "react";
import type { SourceKind, SourceSummary } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { ConfirmDialog } from "../components/Modal";
import { plural } from "../lib/format";
import { useNotebook } from "../pages/notebookContext";
import { AddSourceDialog } from "./AddSourceDialog";

const KIND_LABEL: Record<SourceKind, string> = { pdf: "PDF", docx: "Word", text: "Text", url: "Web page", transcript: "Transcript" };

export function statusText(source: SourceSummary): string {
  switch (source.status) {
    case "received":
      return "Received";
    case "ocr":
      return "Reading scanned pages";
    case "indexing": {
      const job = source.job;
      if (job?.state === "summarising") return "Summarising";
      if (job && job.total > 0) return `Indexing ${Math.min(job.cursor, job.total)} of ${job.total} passages`;
      return "Indexing";
    }
    case "ready":
      return "Ready";
    case "failed":
      return "Needs attention";
  }
}

function SourceItem({ source }: { source: SourceSummary }) {
  const { notebookId, updateSource, removeSource, openViewer, index, jobErrors, activeJob } = useNotebook();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(source.title);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const checkId = useId();
  const renameId = useId();
  const jobError = jobErrors.get(source.id);
  const indexing = source.status === "indexing";

  const toggle = async (included: boolean) => {
    updateSource({ ...source, included });
    try {
      updateSource((await endpoints.updateSource(notebookId, source.id, { included })).source);
    } catch (e) {
      updateSource(source);
      setError(messageOf(e));
    }
  };
  const rename = async (event: FormEvent) => {
    event.preventDefault();
    try {
      updateSource((await endpoints.updateSource(notebookId, source.id, { title: title.trim() })).source);
      setRenaming(false);
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    }
  };
  const remove = async () => {
    try {
      await endpoints.deleteSource(notebookId, source.id);
      removeSource(source.id);
    } catch (e) {
      setError(messageOf(e));
      setDeleting(false);
    }
  };

  return (
    <li className={`source-item status-${source.status}`}>
      <div className="source-row">
        <input
          id={checkId}
          type="checkbox"
          checked={source.included}
          onChange={(e) => void toggle(e.target.checked)}
          aria-label={`Use S${source.n} ${source.title} in answers`}
        />
        <span className="source-tag" aria-hidden="true">
          S{source.n}
        </span>
        {renaming ? (
          <form className="inline-form" onSubmit={rename}>
            <label htmlFor={renameId} className="sr-only">
              New title for S{source.n}
            </label>
            <input id={renameId} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} autoFocus required />
            <button type="submit" className="button primary small">
              Save
            </button>
            <button type="button" className="button secondary small" onClick={() => { setRenaming(false); setTitle(source.title); }}>
              Cancel
            </button>
          </form>
        ) : (
          <button type="button" className="source-title" onClick={() => openViewer({ sourceId: source.id })} disabled={source.status !== "ready" && source.status !== "indexing"}>
            <span className="sr-only">Open S{source.n}:</span>{" "}
            {source.title}
          </button>
        )}
      </div>
      <p className="source-meta">
        <span>{KIND_LABEL[source.kind]}</span>
        {source.page_count > 0 ? <span>{plural(source.page_count, source.kind === "transcript" ? "section" : "page")}</span> : null}
        <span className={`status-pill status-pill-${source.status}`}>{statusText(source)}</span>
      </p>
      {indexing && source.job && source.job.state === "embedding" && source.job.total > 0 ? (
        <progress className="source-progress" max={source.job.total} value={source.job.cursor} aria-label={`Indexing S${source.n}`} />
      ) : null}
      {source.status_detail ? <p className="source-detail">{source.status_detail}</p> : null}
      {jobError ? (
        <p className="error-text" role="alert">
          Indexing stopped: {jobError}{" "}
          <button type="button" className="text-button" onClick={() => index(source)} disabled={activeJob === source.id}>
            Resume
          </button>
        </p>
      ) : null}
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      {source.summary || source.topics.length ? (
        <details className="source-summary">
          <summary>Summary and topics</summary>
          {source.summary ? <p>{source.summary}</p> : null}
          {source.topics.length ? (
            <ul className="topics" aria-label="Topics">
              {source.topics.map((topic) => (
                <li key={topic}>{topic}</li>
              ))}
            </ul>
          ) : null}
        </details>
      ) : null}
      <div className="source-actions">
        {source.origin && /^https?:\/\//u.test(source.origin) ? (
          <a className="text-button" href={source.origin} target="_blank" rel="noopener noreferrer">
            Web page{" "}<span className="sr-only">for S{source.n}</span>
          </a>
        ) : null}
        <button type="button" className="text-button" onClick={() => setRenaming(true)}>
          Rename{" "}<span className="sr-only">S{source.n}</span>
        </button>
        <button type="button" className="text-button danger" onClick={() => setDeleting(true)}>
          Delete{" "}<span className="sr-only">S{source.n}</span>
        </button>
      </div>
      {deleting ? (
        <ConfirmDialog
          title="Delete this source?"
          message={<p>“{source.title}” (S{source.n}), its text and its stored file will be deleted for good.</p>}
          confirmLabel="Delete source"
          onConfirm={remove}
          onClose={() => setDeleting(false)}
        />
      ) : null}
    </li>
  );
}

export function SourcesPane({ collapse }: { collapse?: ReactNode }) {
  const { sources } = useNotebook();
  const [adding, setAdding] = useState(false);
  const included = sources.filter((s) => s.included && s.status === "ready").length;
  return (
    <div className="pane-inner">
      <div className="pane-head">
        <h2 id="sources-heading">Sources</h2>
        <div className="pane-tools">
          <button type="button" className="button primary small" onClick={() => setAdding(true)} disabled={sources.length >= 50}>
            Add source
          </button>
          {collapse}
        </div>
      </div>
      <p className="pane-note">
        {sources.length
          ? `Answers and studio outputs use the ticked sources (${included} ready).`
          : "Add a PDF, a Word file, text, a web page or a transcript to begin."}
      </p>
      {sources.length ? (
        <ul className="source-list" aria-labelledby="sources-heading">
          {sources.map((source) => (
            <SourceItem key={source.id} source={source} />
          ))}
        </ul>
      ) : null}
      {adding ? <AddSourceDialog onClose={() => setAdding(false)} /> : null}
    </div>
  );
}
