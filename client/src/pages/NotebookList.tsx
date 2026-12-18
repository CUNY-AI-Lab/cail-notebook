import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import type { NotebookSummary } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints, type Limits } from "../api/endpoints";
import { ConfirmDialog } from "../components/Modal";
import { formatDate, nearDeletion, plural } from "../lib/format";
import { openNotebook } from "../lib/morph";
import { useDelayed } from "../components/Skeleton";
import { useCommands } from "../lib/commands";
import { cachedNotebooks, forgetNotebook, rememberNotebooks } from "../lib/notebookCache";
import { notebookPath } from "../lib/route";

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

/** A plain left click opens the notebook with the tile-to-page transition; other clicks are links. */
function openClick(path: string, tile: () => Element | null) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const card = tile();
    openNotebook(path, card, card?.querySelector(".notebook-title") ?? null);
  };
}

function NotebookTile({ notebook, warnDays, onChange, onDelete }: { notebook: NotebookSummary; warnDays: number; onChange: (n: NotebookSummary) => void; onDelete: () => void }) {
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(notebook.title);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  const tile = useRef<HTMLLIElement>(null);
  const titleLink = useRef<HTMLAnchorElement>(null);
  const wasRenaming = useRef(false);
  const warn = nearDeletion(notebook.delete_after, warnDays);
  const path = notebookPath(notebook.id);

  useEffect(() => {
    if (wasRenaming.current && !renaming) titleLink.current?.focus();
    wasRenaming.current = renaming;
  }, [renaming]);

  // Rename in place and at once; the old title comes back with a message if the server refuses.
  const rename = async (event?: FormEvent) => {
    event?.preventDefault();
    const next = title.trim();
    setRenaming(false);
    if (!next || next === notebook.title) {
      setTitle(notebook.title);
      return;
    }
    const before = notebook;
    onChange({ ...notebook, title: next });
    setError(null);
    try {
      onChange((await endpoints.renameNotebook(notebook.id, next)).notebook);
    } catch (e) {
      onChange(before);
      setTitle(before.title);
      setError(`The name was not changed: ${messageOf(e)}`);
    }
  };
  const onRenameKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    setTitle(notebook.title);
    setRenaming(false);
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
    <li ref={tile} className={`notebook-card${warn ? " notebook-card-warn" : ""}`} data-notebook={notebook.id}>
      {renaming ? (
        <form className="rename-field" onSubmit={(e) => void rename(e)}>
          <label htmlFor={inputId} className="sr-only">
            New name for {notebook.title}
          </label>
          <input id={inputId} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} onKeyDown={onRenameKey} onBlur={() => void rename()} onFocus={(e) => e.currentTarget.select()} autoFocus required />
        </form>
      ) : (
        <h3 className="notebook-title">
          <a ref={titleLink} className="notebook-link" href={path} onClick={openClick(path, () => tile.current)}>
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

/** Three tile shapes after 150 ms, if the list is slow to come. */
function TileSkeletons() {
  const shown = useDelayed();
  if (!shown) return null;
  return (
    <>
      {[0, 1, 2].map((i) => (
        <li key={i} className="tile-skeleton" aria-hidden="true">
          <span className="skeleton skeleton-tile" />
        </li>
      ))}
    </>
  );
}

/** The grid of tiles; the first tile on "Your notebooks" makes a new one. */
function Tiles({ first, children }: { first?: ReactNode; children: ReactNode }) {
  return (
    <ul className="notebook-grid">
      {first}
      {children}
    </ul>
  );
}

export function NotebookList() {
  // What this page has already seen shows at once (so a notebook can close back into its tile);
  // the list is then fetched again.
  const [notebooks, setNotebooks] = useState<NotebookSummary[] | null>(() => {
    const seen = cachedNotebooks();
    return seen.length ? seen.filter((n) => n.role === "owner") : null;
  });
  const [shared, setShared] = useState<NotebookSummary[]>(() => cachedNotebooks().filter((n) => n.role !== "owner"));
  const [limits, setLimits] = useState<Limits | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<NotebookSummary | null>(null);
  const titleId = useId();
  useCommands("list", () => [{ id: "new-notebook", label: "New notebook", group: "Action", icon: "plus", run: () => document.getElementById(titleId)?.focus() }]);

  useEffect(() => {
    document.title = "CAIL Notebook · CUNY AI Lab";
    endpoints.listNotebooks().then(
      (r) => {
        setNotebooks(r.notebooks);
        setShared(r.shared ?? []);
        rememberNotebooks([...r.notebooks, ...(r.shared ?? [])]);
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
      rememberNotebooks([notebook]);
      const tile = document.querySelector(".new-tile");
      openNotebook(notebookPath(notebook.id), tile, null);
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
      forgetNotebook(notebook.id);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setDeleting(null);
    }
  };

  const full = limits !== null && notebooks !== null && notebooks.length >= limits.notebooks;
  const newTile = (
    <li className="notebook-card new-tile">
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
    </li>
  );

  return (
    <div className="page list-page">
      <div className="list-hero">
        <h1>Your notebooks</h1>
        <p className="subtitle">Add readings, transcripts and notes, then ask questions and get answers that cite the passages they come from.</p>
      </div>
      {error ? <p className="error-banner" role="alert">{error}</p> : null}

      <div className="list-layout">
        <section aria-labelledby="notebooks-heading" className="list-main">
          <h2 id="notebooks-heading" className="sr-only">
            Notebooks
          </h2>
          {notebooks === null && !error ? (
            <p className="sr-only" role="status">
              Loading notebooks…
            </p>
          ) : null}
          <Tiles first={newTile}>
            {notebooks === null && !error ? <TileSkeletons /> : null}
            {(notebooks ?? []).map((notebook) => (
                <NotebookTile
                  key={notebook.id}
                  notebook={notebook}
                  warnDays={limits?.retention_warn_days ?? 30}
                  onChange={(updated) => {
                    rememberNotebooks([updated]);
                    setNotebooks((list) => (list ?? []).map((n) => (n.id === updated.id ? updated : n)));
                  }}
                  onDelete={() => setDeleting(notebook)}
                />
            ))}
          </Tiles>
          {notebooks?.length === 0 ? (
            <p className="empty-note">
              No notebooks yet. Make one for a course, a project or a reading group; each can hold up to {limits?.sources ?? 50} sources.
            </p>
          ) : null}
          {shared.length ? (
            <section aria-labelledby="shared-heading" className="shared-section">
              <h2 id="shared-heading">Shared with you</h2>
              <ul className="notebook-grid">
                {shared.map((notebook) => (
                  <NotebookTile
                    key={notebook.id}
                    notebook={notebook}
                    warnDays={limits?.retention_warn_days ?? 30}
                    onChange={(updated) => {
                      rememberNotebooks([updated]);
                      setShared((list) => list.map((n) => (n.id === updated.id ? updated : n)));
                    }}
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
