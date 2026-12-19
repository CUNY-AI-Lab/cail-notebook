// The owner's description of a notebook ("Start here"), and how it answers: standard or tutor mode,
// plus optional instructions. Everyone with access can read both; only the owner changes them.
import { useId, useState, type FormEvent } from "react";
import type { AnswerMode, NotebookSettings } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { Modal } from "../components/Modal";

export const DESCRIPTION_MAX = 500;
export const INSTRUCTIONS_MAX = 1000;

const MODES: Array<{ id: AnswerMode; label: string; hint: string }> = [
  { id: "standard", label: "Standard", hint: "Answers the question from the sources, with citations." },
  { id: "tutor", label: "Tutor", hint: "Asks what the student thinks and points to passages before explaining. Look-up questions get a direct answer." },
];

const count = (n: number) => n.toLocaleString("en-US");

interface Props {
  notebookId: string;
  settings: NotebookSettings;
  onSaved: (settings: NotebookSettings) => void;
  onClose: () => void;
}

export function DescriptionDialog({ notebookId, settings, onSaved, onClose }: Props) {
  const [text, setText] = useState(settings.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { field: useId(), help: useId() };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSaved((await endpoints.updateSettings(notebookId, { description: text })).settings);
      onClose();
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="Edit description" onClose={onClose} busy={busy} className="modal-small">
      <form className="settings-form" onSubmit={(e) => void submit(e)}>
        <label htmlFor={ids.field}>Description</label>
        <textarea id={ids.field} value={text} onChange={(e) => setText(e.target.value)} maxLength={DESCRIPTION_MAX} rows={5} aria-describedby={ids.help} />
        <p id={ids.help} className="help">
          Shown above the conversation to everyone with access, as plain text. {count(text.length)} of {count(DESCRIPTION_MAX)} characters.
        </p>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            Save description
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The owner edits; a member reads the same content. */
export function AnsweringDialog({ notebookId, settings, onSaved, onClose, owner }: Props & { owner: boolean }) {
  const [mode, setMode] = useState<AnswerMode>(settings.answer_mode);
  const [instructions, setInstructions] = useState(settings.instructions ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { field: useId(), help: useId(), name: useId() };

  if (!owner) {
    const current = MODES.find((m) => m.id === settings.answer_mode) ?? MODES[0]!;
    return (
      <Modal title="How this notebook answers" onClose={onClose} className="modal-small">
        <div className="answering-read">
          <h3>{current.id === "tutor" ? "Tutor mode" : "Standard answers"}</h3>
          <p>{current.hint}</p>
          <h3>The owner's instructions</h3>
          {settings.instructions ? <p className="owner-text">{settings.instructions}</p> : <p>The owner has not added instructions.</p>}
          <p className="help">Answers always cite the sources. The owner sets these; study aids do not use them.</p>
        </div>
      </Modal>
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSaved((await endpoints.updateSettings(notebookId, { answer_mode: mode, instructions })).settings);
      onClose();
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="How this notebook answers" onClose={onClose} busy={busy} className="modal-small">
      <form className="settings-form" onSubmit={(e) => void submit(e)}>
        <fieldset className="mode-choice">
          <legend>Answers</legend>
          {MODES.map((m) => (
            <label key={m.id} className="check-row">
              <input type="radio" name={ids.name} value={m.id} checked={mode === m.id} onChange={() => setMode(m.id)} />
              <span>
                <strong>{m.label}</strong>
                <span className="help">{m.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <label htmlFor={ids.field}>Instructions for answers (optional)</label>
        <textarea id={ids.field} value={instructions} onChange={(e) => setInstructions(e.target.value)} maxLength={INSTRUCTIONS_MAX} rows={5} aria-describedby={ids.help} />
        <p id={ids.help} className="help">
          For example: answer in Spanish, or relate answers to this week's question. Answers follow them where they do not conflict with citing the sources. Everyone with access can read them; study aids do not use them. {count(instructions.length)} of {count(INSTRUCTIONS_MAX)} characters.
        </p>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
