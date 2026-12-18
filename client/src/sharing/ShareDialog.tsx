// The owner's sharing dialog: add people by CUNY email (typed, pasted or suggested), share with a
// class they teach, and see or remove who has access.
import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import type { ShareableClass, SharedWith, ShareSuggestion } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { Modal } from "../components/Modal";
import { plural } from "../lib/format";

const KIND_LABEL: Record<SharedWith["kind"], string> = { person: "", class: "Class", link: "Joined by link" };

export function ShareDialog({ notebookId, title, onClose, onCountChange }: { notebookId: string; title: string; onClose: () => void; onCountChange?: (count: number) => void }) {
  const [sharedWith, setSharedWith] = useState<SharedWith[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [suggestions, setSuggestions] = useState<ShareSuggestion[]>([]);
  const [classes, setClasses] = useState<ShareableClass[]>([]);
  const [emails, setEmails] = useState("");
  const [picked, setPicked] = useState<ShareSuggestion[]>([]);
  const [classId, setClassId] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const emailsId = useId();
  const classSelectId = useId();
  const suggestionsId = useId();

  const show = useCallback(
    (list: SharedWith[]) => {
      setSharedWith(list);
      onCountChange?.(list.length);
    },
    [onCountChange],
  );

  const load = useCallback(async () => {
    try {
      const [sharing, options] = await Promise.all([endpoints.sharing(notebookId), endpoints.sharingOptions()]);
      show(sharing.shared_with);
      setAvailable(sharing.available && options.available);
      setSuggestions(options.suggestions);
      setClasses(options.classes);
      setClassId((current) => current || options.classes[0]?.id || "");
    } catch (e) {
      setError(messageOf(e));
    }
  }, [notebookId, show]);

  useEffect(() => {
    void load();
  }, [load]);

  // Suggestions matching the word being typed (after the last comma or space), minus ones already picked.
  const typing = emails.split(/[\s,;]+/u).at(-1)?.toLowerCase() ?? "";
  const matches = useMemo(
    () =>
      suggestions
        .filter((s) => !picked.some((p) => p.ref === s.ref))
        .filter((s) => !typing || s.label.toLowerCase().includes(typing) || (s.detail ?? "").toLowerCase().includes(typing))
        .slice(0, 6),
    [suggestions, picked, typing],
  );

  const pick = (s: ShareSuggestion) => {
    setPicked((list) => [...list, s]);
    // Drop the partial word the suggestion completed.
    setEmails((text) => (typing ? text.slice(0, text.length - typing.length) : text));
  };

  const report = (r: { added: number; invalid: string[]; yourself: number; full: number }) => {
    const parts = [r.added ? `Shared with ${plural(r.added, "more person", "more people")}.` : "Nobody new was added."];
    if (r.invalid.length) parts.push(`Not a CUNY email address: ${r.invalid.join(", ")}.`);
    if (r.yourself) parts.push("You already have access.");
    if (r.full) parts.push(`${plural(r.full, "address")} did not fit: a notebook can be shared with 100 people.`);
    if (r.added) parts.push("Anyone who does not have CAIL access yet will see the notebook once they do.");
    return parts.join(" ");
  };

  const addPeople = async (event: FormEvent) => {
    event.preventDefault();
    if (!emails.trim() && !picked.length) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const r = await endpoints.share(notebookId, { emails: emails.trim(), refs: picked.map((p) => p.ref) });
      show(r.shared_with);
      setStatus(report(r));
      if (!r.invalid.length) setEmails("");
      else setEmails(r.invalid.join(", "));
      setPicked([]);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const addClass = async () => {
    if (!classId) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const r = await endpoints.share(notebookId, { classIds: [classId] });
      show(r.shared_with);
      const k = classes.find((c) => c.id === classId);
      setStatus(r.added ? `Shared with ${k?.title ?? "the class"}. Students who join the class later get it too.` : "This class already has access.");
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (entry: SharedWith) => {
    setError(null);
    setStatus(null);
    try {
      await endpoints.unshare(notebookId, entry.id);
      show((sharedWith ?? []).filter((s) => s.id !== entry.id));
    } catch (e) {
      setError(messageOf(e));
    }
  };

  return (
    <Modal title={`Share “${title}”`} onClose={onClose} busy={busy}>
      {!available ? (
        <p className="error-text" role="alert">
          Sharing is not available right now. Try again in a minute.
        </p>
      ) : (
        <>
          <form className="share-form" onSubmit={addPeople}>
            <label htmlFor={emailsId}>Add people by CUNY email</label>
            <div className="create-row">
              <input
                id={emailsId}
                value={emails}
                onChange={(e) => setEmails(e.target.value)}
                placeholder="name@gc.cuny.edu, another@hunter.cuny.edu"
                autoComplete="off"
                aria-describedby={matches.length ? suggestionsId : undefined}
              />
              <button className="button primary" type="submit" disabled={busy || (!emails.trim() && !picked.length)}>
                {busy ? "Sharing…" : "Share"}
              </button>
            </div>
            <p className="help">
              Use the address they sign in to CUNY Login with (for many students, the one ending in login.cuny.edu). Paste as many as you
              like, separated by commas, spaces or new lines.
            </p>
            {picked.length ? (
              <ul className="share-picked" aria-label="People to add">
                {picked.map((p) => (
                  <li key={p.ref}>
                    {p.label}
                    <button type="button" className="icon-button" aria-label={`Don't add ${p.label}`} onClick={() => setPicked((list) => list.filter((x) => x.ref !== p.ref))}>
                      <span aria-hidden="true">×</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {matches.length ? (
              <div id={suggestionsId} className="share-suggestions">
                <p className="help">Suggestions</p>
                <ul>
                  {matches.map((s) => (
                    <li key={s.ref}>
                      <button type="button" className="text-button" onClick={() => pick(s)}>
                        + {s.label}
                      </button>
                      {s.detail ? <span className="help"> {s.detail}</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </form>

          {classes.length ? (
            <div className="share-class">
              <label htmlFor={classSelectId}>Share with a class you teach</label>
              <div className="create-row">
                <select id={classSelectId} value={classId} onChange={(e) => setClassId(e.target.value)}>
                  {classes.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.title}
                      {k.term ? ` (${k.term})` : ""} · {plural(k.student_count, "student")}
                    </option>
                  ))}
                </select>
                <button type="button" className="button secondary" onClick={addClass} disabled={busy}>
                  Share with class
                </button>
              </div>
            </div>
          ) : null}
        </>
      )}

      {status ? <p className="share-status" role="status">{status}</p> : null}
      {error ? <p className="error-text" role="alert">{error}</p> : null}

      <h3 className="share-heading">People with access</h3>
      {sharedWith === null && !error ? <p className="loading" role="status">Loading…</p> : null}
      {sharedWith?.length === 0 ? <p className="help">Only you, so far.</p> : null}
      {sharedWith?.length ? (
        <ul className="share-list">
          {sharedWith.map((s) => (
            <li key={s.id}>
              <span>
                <strong>{s.label}</strong>
                {KIND_LABEL[s.kind] ? <span className="help"> {KIND_LABEL[s.kind]}</span> : null}
              </span>
              <button type="button" className="text-button danger" onClick={() => remove(s)}>
                Remove{" "}<span className="sr-only">{s.label}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <p className="help share-rules">
        People you share with can read and add sources, ask questions, and use notes and study outputs. They can change or delete
        only what they added. Their conversations stay private to them, and their questions use their own CAIL allowance. Files
        they add count toward your storage. Only you can rename, delete or share this notebook.
      </p>
    </Modal>
  );
}
