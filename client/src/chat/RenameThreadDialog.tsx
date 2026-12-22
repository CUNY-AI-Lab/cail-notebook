import { useId, useState, type FormEvent } from "react";
import type { Thread } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { Modal } from "../components/Modal";

export function RenameThreadDialog({ notebookId, thread, onSaved, onClose }: { notebookId: string; thread: Thread; onSaved: (thread: Thread) => void; onClose: () => void }) {
  const [title, setTitle] = useState(thread.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSaved((await endpoints.renameThread(notebookId, thread.id, title.trim())).thread);
      onClose();
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="Rename conversation" onClose={onClose} busy={busy} className="modal-small">
      <form className="settings-form" onSubmit={(e) => void submit(e)}>
        <label htmlFor={id}>Name</label>
        <input id={id} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus />
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={busy || !title.trim()}>
            Save name
          </button>
        </div>
      </form>
    </Modal>
  );
}
