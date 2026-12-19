import { useId, useMemo, useRef, useState, type FormEvent, type MouseEvent } from "react";
import type { Note } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { renderMarkdown, renderNote } from "../chat/render";
import { ReadAloud } from "../components/ReadAloud";
import { downloadText, fileSlug } from "../lib/download";
import { printItem } from "../lib/print";
import { speechText } from "../studio/markdown";
import { Menu, type MenuItem } from "../components/Menu";
import { animate, EASE_IN } from "../lib/motion";
import { useFlipList } from "../lib/useFlipList";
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

/** "Only you" or "Everyone": who sees a note or study aid, as text. Shown only in a shared notebook. */
export function Visibility({ shared }: { shared: boolean }) {
  return <span className={`visibility${shared ? " everyone" : ""}`}>{shared ? "Everyone" : "Only you"}</span>;
}

/** The line a member sees about their own notes and study aids. */
export const MEMBER_VISIBILITY = "Notes and study aids you make are visible only to you unless you choose to show them.";

function NoteItem({ note }: { note: Note }) {
  const { notebookId, setNotes, offerUndo, role, shared: sharedNotebook, sources, openViewer } = useNotebook();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const row = useRef<HTMLLIElement>(null);
  const html = useMemo(() => renderNote(note.body, sources), [note.body, sources]);
  // A passage ID in the note opens the reader at that passage.
  const onBodyClick = (event: MouseEvent<HTMLDivElement>) => {
    const chip = (event.target as HTMLElement).closest<HTMLButtonElement>(".note-chip");
    if (!chip) return;
    const source = sources.find((s) => s.n === Number(chip.dataset.sourceN));
    if (source) openViewer({ sourceId: source.id, seq: Number(chip.dataset.seq), opener: chip });
  };
  const print = () =>
    printItem(
      <article className="print-item">
        <h1>{note.title}</h1>
        <p className="print-date">{formatDate(note.updated_at)}</p>
        <div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(note.body) }} />
      </article>,
    );

  // Removed at once, with Undo; the delete is sent when the bar goes.
  const remove = () => {
    const el = row.current;
    const target = (el?.nextElementSibling ?? el?.previousElementSibling)?.querySelector<HTMLElement>("summary") ?? document.querySelector<HTMLElement>(".notes-new");
    target?.focus();
    const done = () => {
      let at = 0;
      setNotes((notes) => {
        at = notes.findIndex((n) => n.id === note.id);
        return notes.filter((n) => n.id !== note.id);
      });
      offerUndo({
        key: note.id,
        message: `Removed the note “${note.title}”.`,
        undo: () => setNotes((notes) => (notes.some((n) => n.id === note.id) ? notes : [...notes.slice(0, at), note, ...notes.slice(at)])),
        commit: async () => {
          try {
            await endpoints.deleteNote(notebookId, note.id);
          } catch (e) {
            setNotes((notes) => (notes.some((n) => n.id === note.id) ? notes : [note, ...notes]));
            setError(messageOf(e));
          }
        },
        leave: () => endpoints.deleteNoteOnLeave(notebookId, note.id),
      });
    };
    const animation = animate(el, [{ opacity: 1 }, { opacity: 0, transform: "translateX(-12px)" }], { duration: 180, easing: EASE_IN, fill: "forwards" });
    if (animation) animation.finished.then(done, done);
    else done();
  };

  const setShared = async (shared: boolean) => {
    setError(null);
    try {
      const { note: saved } = await endpoints.shareNote(notebookId, note.id, shared);
      setNotes((notes) => notes.map((n) => (n.id === saved.id ? saved : n)));
    } catch (e) {
      setError(messageOf(e));
    }
  };

  // The author edits, shows or hides and removes; the owner may also remove a note shown to everyone.
  const items: MenuItem[] = [
    ...(note.mine ? [{ label: "Edit", onSelect: () => setEditing(true) }] : []),
    ...(note.mine && sharedNotebook ? [{ label: note.shared ? "Make private to me" : "Show to everyone in this notebook", onSelect: () => void setShared(!note.shared) }] : []),
    { label: "Download as Markdown", onSelect: () => downloadText(`${fileSlug(note.title)}.md`, "text/markdown", `# ${note.title}\n\n${note.body.trim()}\n`) },
    { label: "Print", onSelect: print },
    ...(note.mine || (role === "owner" && note.shared) ? [{ label: "Remove", onSelect: remove, danger: true }] : []),
  ];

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
    <li ref={row} className="note">
      <div className="note-row">
        <details>
          <summary>
            <span className="note-title">{note.title}</span>
            <span className="note-date">
              {sharedNotebook ? (
                <>
                  <Visibility shared={note.shared} />{" "}
                </>
              ) : null}
              {formatDate(note.updated_at)}
            </span>
          </summary>
          {/* Clicks reach the chips inside; each chip is a real button, so the keyboard works too. */}
          <div className="prose note-body" onClick={onBodyClick} dangerouslySetInnerHTML={{ __html: html }} />
          <div className="note-actions">
            <ReadAloud text={() => speechText(note.body)} what={note.title} />
          </div>
        </details>
        {items.length ? <Menu label={`Actions for note ${note.title}`} items={items} /> : null}
      </div>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

export function NotesPanel() {
  const { notebookId, notes, setNotes, role } = useNotebook();
  const [adding, setAdding] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  useFlipList(list, notes?.map((n) => n.id).join() ?? "");
  return (
    <div className="notes-panel">
      {role === "member" ? <p className="pane-note">{MEMBER_VISIBILITY}</p> : null}
      {!adding ? (
        <div className="notes-tools">
          <button type="button" className="button secondary small notes-new" onClick={() => setAdding(true)}>
            New note
          </button>
        </div>
      ) : null}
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
        <ul ref={list} className="note-list" aria-label="Notes">
          {notes.map((note) => (
            <NoteItem key={note.id} note={note} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
