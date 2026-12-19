// "Edit details": a source's title, authors (one per line) and year, which name it in citations
// ("Du Bois 1903"). Saved together; the source's author or the owner may change them.
import { useId, useState, type FormEvent } from "react";
import type { SourceSummary } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { Modal } from "../components/Modal";
import { citeLabel } from "../lib/citeLabel";

export function DetailsDialog({ notebookId, source, onSaved, onClose }: { notebookId: string; source: SourceSummary; onSaved: (source: SourceSummary) => void; onClose: () => void }) {
  const [title, setTitle] = useState(source.title);
  const [authors, setAuthors] = useState(source.authors.join("\n"));
  const [year, setYear] = useState(source.year ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { title: useId(), authors: useId(), authorsHelp: useId(), year: useId(), yearHelp: useId() };
  const list = authors.split(/\r?\n/u).map((a) => a.trim()).filter(Boolean);
  const preview = citeLabel({ title: title.trim() || source.title, authors: list, year: /^\d{4}$/u.test(year.trim()) ? year.trim() : null });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (list.length > 10) return setError("Give up to 10 authors.");
    if (year.trim() && !/^\d{4}$/u.test(year.trim())) return setError("Write the year as four digits, such as 1903, or leave it empty.");
    setBusy(true);
    try {
      const { source: saved } = await endpoints.updateSource(notebookId, source.id, { title: title.trim() || source.title, authors: list, year: year.trim() || null });
      onSaved(saved);
      onClose();
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };

  return (
    <Modal title={`Details of S${source.n}`} onClose={onClose} busy={busy} className="modal-small">
      <form className="settings-form" onSubmit={(e) => void submit(e)}>
        <label htmlFor={ids.title}>Title</label>
        <input id={ids.title} value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
        <label htmlFor={ids.authors}>Authors</label>
        <textarea id={ids.authors} rows={3} value={authors} onChange={(e) => setAuthors(e.target.value)} aria-describedby={ids.authorsHelp} />
        <p id={ids.authorsHelp} className="help">
          One per line, as you want them named, such as W. E. B. Du Bois.
        </p>
        <label htmlFor={ids.year}>Year</label>
        <input id={ids.year} value={year} inputMode="numeric" maxLength={4} onChange={(e) => setYear(e.target.value)} aria-describedby={ids.yearHelp} className="field-year" />
        <p id={ids.yearHelp} className="help">
          Citations will name it “{preview}”.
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
            Save details
          </button>
        </div>
      </form>
    </Modal>
  );
}
