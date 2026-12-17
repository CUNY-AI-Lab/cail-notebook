import { useEffect, useId, useState, type FormEvent } from "react";
import type { NotebookSummary } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints, type Limits } from "../api/endpoints";
import { ConfirmDialog } from "../components/Modal";
import { formatDate, nearDeletion, plural } from "../lib/format";
import { linkClick, navigate, notebookPath } from "../lib/route";

export function StorageStatement({ retentionDays = 180 }: { retentionDays?: number }) {
  return (
    <aside className="storage-statement" aria-labelledby="storage-heading">
      <h2 id="storage-heading">Where your notebooks live</h2>
      <p>
        Notebooks, their files, conversations and notes are stored in the CUNY AI Lab's Cloudflare account. A notebook is deleted
        after {retentionDays} days without use; you can <strong>Keep</strong> it to reset the clock. Deleting a notebook or a source removes it for good.
      </p>
      <p>
        <strong>Do not add student work or identifiable research data.</strong> Model answers can be wrong: check the cited passages.
      </p>
    </aside>
  );
}

function NotebookRow({ notebook, warnDays, onChange, onDelete }: { notebook: NotebookSummary; warnDays: number; onChange: (n: NotebookSummary) => void; onDelete: () => void }) {
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(notebook.title);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  const warn = nearDeletion(notebook.delete_after, warnDays);

  const rename = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      onChange((await endpoints.renameNotebook(notebook.id, title.trim())).notebook);
      setRenaming(false);
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const keep = async () => {
    setBusy(true);
    try {
      onChange((await endpoints.keepNotebook(notebook.id)).notebook);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className={`notebook-card${warn ? " notebook-card-warn" : ""}`}>
      {renaming ? (
        <form className="inline-form" onSubmit={rename}>
          <label htmlFor={inputId} className="sr-only">
            New name for {notebook.title}
          </label>
          <input id={inputId} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} autoFocus required />
          <button className="button primary small" type="submit" disabled={busy}>
            Save
          </button>
          <button className="button secondary small" type="button" onClick={() => { setRenaming(false); setTitle(notebook.title); }}>
            Cancel
          </button>
        </form>
      ) : (
        <h3 className="notebook-title">
          <a href={notebookPath(notebook.id)} onClick={linkClick(notebookPath(notebook.id))}>
            {notebook.title}
          </a>
        </h3>
      )}
      <p className="notebook-meta">
        {plural(notebook.source_count, "source")} · last used {formatDate(notebook.last_active_at)}
        {notebook.role === "member" && notebook.owner_name ? ` · shared by ${notebook.owner_name}` : ""}
        {notebook.role === "owner" && notebook.member_count ? ` · shared with ${plural(notebook.member_count, "person or class", "people or classes")}` : ""}
      </p>
      {warn ? (
        <p className="retention-warning">
          Will be deleted on <strong>{formatDate(notebook.delete_after)}</strong> unless you keep it.{" "}
          <button type="button" className="button secondary small" onClick={keep} disabled={busy}>
            Keep{" "}<span className="sr-only">{notebook.title}</span>
          </button>
        </p>
      ) : null}
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      <div className="card-actions">
        <a className="button primary small" href={notebookPath(notebook.id)} onClick={linkClick(notebookPath(notebook.id))}>
          Open{" "}<span className="sr-only">{notebook.title}</span>
        </a>
        {!renaming && notebook.role === "owner" ? (
          <button type="button" className="text-button" onClick={() => setRenaming(true)}>
            Rename{" "}<span className="sr-only">{notebook.title}</span>
          </button>
        ) : null}
        <button type="button" className="text-button danger" onClick={onDelete}>
          {notebook.role === "owner" ? "Delete" : "Leave"}{" "}<span className="sr-only">{notebook.title}</span>
        </button>
      </div>
    </li>
  );
}

export function NotebookList() {
  const [notebooks, setNotebooks] = useState<NotebookSummary[] | null>(null);
  const [shared, setShared] = useState<NotebookSummary[]>([]);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<NotebookSummary | null>(null);
  const titleId = useId();

  useEffect(() => {
    document.title = "CAIL Notebook · CUNY AI Lab";
    endpoints.listNotebooks().then(
      (r) => {
        setNotebooks(r.notebooks);
        setShared(r.shared ?? []);
        setLimits(r.limits);
      },
      (e) => setError(messageOf(e)),
    );
  }, []);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const { notebook } = await endpoints.createNotebook(title.trim() || "Untitled notebook");
      navigate(notebookPath(notebook.id));
    } catch (e) {
      setError(messageOf(e));
      setCreating(false);
    }
  };

  const remove = async (notebook: NotebookSummary) => {
    try {
      if (notebook.role === "owner") await endpoints.deleteNotebook(notebook.id);
      else await endpoints.leaveNotebook(notebook.id);
      setNotebooks((list) => (list ?? []).filter((n) => n.id !== notebook.id));
      setShared((list) => list.filter((n) => n.id !== notebook.id));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setDeleting(null);
    }
  };

  const full = limits !== null && notebooks !== null && notebooks.length >= limits.notebooks;

  return (
    <div className="page list-page">
      <div className="list-hero">
        <div>
          <h1>Your notebooks</h1>
          <p className="subtitle">Add readings, transcripts and notes, then ask questions and get answers that cite the passages they come from.</p>
        </div>
        <form className="create-form" onSubmit={create} aria-label="New notebook">
          <label htmlFor={titleId}>New notebook</label>
          <div className="create-row">
            <input id={titleId} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. HIST 210 readings" maxLength={200} disabled={full} />
            <button className="button primary" type="submit" disabled={creating || full}>
              {creating ? "Creating…" : "Create"}
            </button>
          </div>
          {limits && notebooks ? (
            <p className="help">
              {notebooks.length} of {limits.notebooks} notebooks{full ? ". Delete one to start another." : "."}
            </p>
          ) : null}
        </form>
      </div>

      {error ? <p className="error-banner" role="alert">{error}</p> : null}

      <div className="list-layout">
        <section aria-labelledby="notebooks-heading" className="list-main">
          <h2 id="notebooks-heading" className="sr-only">
            Notebooks
          </h2>
          {notebooks === null && !error ? <p className="loading" role="status">Loading notebooks…</p> : null}
          {notebooks?.length === 0 ? (
            <div className="empty-state">
              <h3>No notebooks yet</h3>
              <p>Create one for a course, a project or a reading group. You can add up to {limits?.sources ?? 50} sources to each.</p>
            </div>
          ) : null}
          {notebooks?.length ? (
            <ul className="notebook-grid">
              {notebooks.map((notebook) => (
                <NotebookRow
                  key={notebook.id}
                  notebook={notebook}
                  warnDays={limits?.retention_warn_days ?? 30}
                  onChange={(updated) => setNotebooks((list) => (list ?? []).map((n) => (n.id === updated.id ? updated : n)))}
                  onDelete={() => setDeleting(notebook)}
                />
              ))}
            </ul>
          ) : null}
          {shared.length ? (
            <section aria-labelledby="shared-heading" className="shared-section">
              <h2 id="shared-heading">Shared with you</h2>
              <ul className="notebook-grid">
                {shared.map((notebook) => (
                  <NotebookRow
                    key={notebook.id}
                    notebook={notebook}
                    warnDays={limits?.retention_warn_days ?? 30}
                    onChange={(updated) => setShared((list) => list.map((n) => (n.id === updated.id ? updated : n)))}
                    onDelete={() => setDeleting(notebook)}
                  />
                ))}
              </ul>
            </section>
          ) : null}
        </section>
        <StorageStatement retentionDays={limits?.retention_days ?? 180} />
      </div>

      {deleting && deleting.role !== "owner" ? (
        <ConfirmDialog
          title="Leave this notebook?"
          message={<p>You will no longer see “{deleting.title}”. To come back, ask its owner to share it with you again.</p>}
          confirmLabel="Leave notebook"
          onConfirm={() => remove(deleting)}
          onClose={() => setDeleting(null)}
        />
      ) : deleting ? (
        <ConfirmDialog
          title="Delete this notebook?"
          message={
            <p>
              “{deleting.title}”, its {plural(deleting.source_count, "source")}, conversations, notes and saved outputs will be deleted for good.
            </p>
          }
          confirmLabel="Delete notebook"
          onConfirm={() => remove(deleting)}
          onClose={() => setDeleting(null)}
        />
      ) : null}
    </div>
  );
}
