import { useId, useMemo, useState, type FormEvent } from "react";
import type { Note } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { renderMarkdown } from "../chat/render";
import { ConfirmDialog } from "../components/Modal";
import { formatDate } from "../lib/format";
import { useNotebook } from "../pages/notebookContext";

function NoteEditor({ initial, onSave, onCancel, saveLabel }: { initial: { title: string; body: string }; onSave: (note: { title: string; body: string }) => Promise<void>; onCancel: () => void; saveLabel: string }) {
  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const bodyId = useId();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim()) {
      setError("Write something first.");
      return;
    }
    setBusy(true);
    try {
      await onSave({ title: title.trim(), body });
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };
  return (
    <form className="note-editor" onSubmit={submit}>
      <label htmlFor={titleId}>Title</label>
      <input id={titleId} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      <label htmlFor={bodyId}>Note (Markdown)</label>
      <textarea id={bodyId} rows={8} value={body} maxLength={100_000} onChange={(e) => setBody(e.target.value)} autoFocus />
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <div className="dialog-actions">
        <button type="button" className="button secondary small" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="button primary small" disabled={busy}>
          {busy ? "Saving…" : saveLabel}
        </button>
      </div>
    </form>
  );
}

function NoteItem({ note }: { note: Note }) {
  const { notebookId, setNotes } = useNotebook();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const html = useMemo(() => renderMarkdown(note.body), [note.body]);
  if (editing) {
    return (
      <li className="note">
        <NoteEditor
          initial={note}
          saveLabel="Save"
          onCancel={() => setEditing(false)}
          onSave={async (changes) => {
            const { note: saved } = await endpoints.updateNote(notebookId, note.id, changes);
            setNotes((notes) => notes.map((n) => (n.id === saved.id ? saved : n)));
            setEditing(false);
          }}
        />
      </li>
    );
  }
  return (
    <li className="note">
      <details>
        <summary>
          <span className="note-title">{note.title}</span>
          <span className="note-date">{formatDate(note.updated_at)}</span>
        </summary>
        <div className="prose note-body" dangerouslySetInnerHTML={{ __html: html }} />
      </details>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <div className="note-actions">
        <button type="button" className="text-button" onClick={() => setEditing(true)}>
          Edit{" "}<span className="sr-only">note {note.title}</span>
        </button>
        <button type="button" className="text-button danger" onClick={() => setDeleting(true)}>
          Delete{" "}<span className="sr-only">note {note.title}</span>
        </button>
      </div>
      {deleting ? (
        <ConfirmDialog
          title="Delete this note?"
          message={<p>“{note.title}” will be deleted for good.</p>}
          confirmLabel="Delete note"
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            try {
              await endpoints.deleteNote(notebookId, note.id);
              setNotes((notes) => notes.filter((n) => n.id !== note.id));
            } catch (e) {
              setError(messageOf(e));
              setDeleting(false);
            }
          }}
        />
      ) : null}
    </li>
  );
}

export function NotesPanel() {
  const { notebookId, notes, setNotes } = useNotebook();
  const [adding, setAdding] = useState(false);
  return (
    <div className="pane-inner notes-panel">
      <div className="pane-head">
        <h2 id="notes-heading">Notes</h2>
        {!adding ? (
          <button type="button" className="button secondary small" onClick={() => setAdding(true)}>
            New note
          </button>
        ) : null}
      </div>
      {adding ? (
        <NoteEditor
          initial={{ title: "", body: "" }}
          saveLabel="Add note"
          onCancel={() => setAdding(false)}
          onSave={async (note) => {
            const { note: saved } = await endpoints.createNote(notebookId, note);
            setNotes((list) => [saved, ...list]);
            setAdding(false);
          }}
        />
      ) : null}
      {notes === null ? <p className="loading">Loading notes…</p> : null}
      {notes?.length === 0 && !adding ? <p className="pane-note">Your notes for this notebook. Save an answer here, or write your own.</p> : null}
      {notes?.length ? (
        <ul className="note-list" aria-labelledby="notes-heading">
          {notes.map((note) => (
            <NoteItem key={note.id} note={note} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
