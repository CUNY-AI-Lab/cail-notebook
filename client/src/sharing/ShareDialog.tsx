// The owner's sharing dialog: add people by CUNY email (typed, pasted or suggested), share with a
// class they teach, and see or remove who has access.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import type { NotebookSettings, ShareableClass, SharedWith, ShareSuggestion } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { ConfirmDialog, Modal } from "../components/Modal";
import { plural } from "../lib/format";
import { useFlipList } from "../lib/useFlipList";

const KIND_LABEL: Record<SharedWith["kind"], string> = { person: "", class: "Class", link: "Joined by link" };

const dateFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** What the owner sees next to a person: joined, or where their invitation email stands. */
function accessNote(s: SharedWith): string {
  if (s.kind !== "person") return KIND_LABEL[s.kind];
  if (s.joined) return "Joined";
  if (s.invitation === "failed") return "Invitation email not sent";
  if (s.invitation === "sent" || s.invitation === "unknown" || s.invitation === "sending")
    return s.invitation_expires_at ? `Invited · link works until ${dateFmt.format(s.invitation_expires_at)}` : "Invited";
  return "";
}

export function ShareDialog({
  notebookId,
  title,
  onClose,
  onCountChange,
  settings,
  onSettingsChange,
}: {
  notebookId: string;
  title: string;
  onClose: () => void;
  onCountChange?: (count: number) => void;
  settings?: NotebookSettings;
  onSettingsChange?: (settings: NotebookSettings) => void;
}) {
  const [sharedWith, setSharedWith] = useState<SharedWith[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [suggestions, setSuggestions] = useState<ShareSuggestion[]>([]);
  const [classes, setClasses] = useState<ShareableClass[]>([]);
  const [emails, setEmails] = useState("");
  const [picked, setPicked] = useState<ShareSuggestion[]>([]);
  const [classId, setClassId] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  useFlipList(list, sharedWith?.map((s) => s.id).join() ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const emailsId = useId();
  const classSelectId = useId();
  const suggestionsId = useId();
  const canAddId = useId();
  const [savingSettings, setSavingSettings] = useState(false);
  // Private notes and study aids members made: the owner sees only how many, and can delete them.
  const [hidden, setHidden] = useState<{ notes: number; artifacts: number } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const countHidden = useCallback(async () => {
    try {
      setHidden((await endpoints.memberItems(notebookId)).private);
    } catch {
      setHidden(null);
    }
  }, [notebookId]);
  const clearHidden = async () => {
    setError(null);
    setStatus(null);
    try {
      await endpoints.clearMemberItems(notebookId);
      setHidden({ notes: 0, artifacts: 0 });
      setStatus("Deleted the private notes and study aids people made here.");
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setConfirmClear(false);
    }
  };

  const setSetting = async (key: "members_can_add" | "allow_copies", on: boolean) => {
    if (!settings) return;
    setError(null);
    setSavingSettings(true);
    onSettingsChange?.({ ...settings, [key]: on });
    try {
      const r = await endpoints.updateSettings(notebookId, { [key]: on });
      onSettingsChange?.(r.settings);
    } catch (e) {
      onSettingsChange?.(settings);
      setError(messageOf(e));
    } finally {
      setSavingSettings(false);
    }
  };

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
    void countHidden();
  }, [load, countHidden]);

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

  const report = (r: { added: number; invalid: string[]; yourself: number; full: number; emailed: { sent: number; failed: number; rate_limited: number } }) => {
    const parts = [r.added ? `Shared with ${plural(r.added, "more person", "more people")}.` : "Nobody new was added."];
    if (r.emailed.sent) parts.push(`${plural(r.emailed.sent, "invitation email")} sent.`);
    if (r.emailed.failed) parts.push(`${plural(r.emailed.failed, "invitation email")} could not be sent; use Resend.`);
    if (r.emailed.rate_limited) parts.push(`${plural(r.emailed.rate_limited, "invitation email")} held back: too many were sent recently. Use Resend later.`);
    if (r.invalid.length) parts.push(`Not a CUNY email address: ${r.invalid.join(", ")}.`);
    if (r.yourself) parts.push("You already have access.");
    if (r.full) parts.push(`${plural(r.full, "address")} did not fit: a notebook can be shared with 100 people.`);
    if (r.emailed.sent) parts.push("The email lets them in even if they sign in with a different CUNY address, and tells anyone without CAIL access how to request it.");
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

  const resend = async (entry: SharedWith) => {
    setError(null);
    setStatus(null);
    try {
      show((await endpoints.resend(notebookId, entry.id)).shared_with);
      setStatus(`Sent the invitation to ${entry.label} again. The earlier link no longer works.`);
    } catch (e) {
      setError(messageOf(e));
    }
  };

  const remove = async (entry: SharedWith) => {
    setError(null);
    setStatus(null);
    try {
      await endpoints.unshare(notebookId, entry.id);
      show((sharedWith ?? []).filter((s) => s.id !== entry.id));
      // What the person made privately goes with them; the count follows.
      void countHidden();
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
              Each person gets an email with a link to this notebook. Paste as many addresses as you like, separated by commas, spaces or
              new lines.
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
        <ul ref={list} className="share-list">
          {/* The newest first, so whoever was just added shows at the top. */}
          {[...sharedWith].sort((a, b) => b.since - a.since).map((s) => (
            <li key={s.id}>
              <span>
                <strong>{s.label}</strong>
                {accessNote(s) ? <span className="help"> {accessNote(s)}</span> : null}
              </span>
              <span className="share-actions">
                {s.kind === "person" && !s.joined && s.label.includes("@") ? (
                  <button type="button" className="text-button" onClick={() => resend(s)}>
                    Resend{" "}<span className="sr-only">invitation to {s.label}</span>
                  </button>
                ) : null}
                <button type="button" className="text-button danger" onClick={() => remove(s)}>
                  Remove{" "}<span className="sr-only">{s.label}</span>
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {settings ? (
        <div className="share-setting">
          <span className="check-row">
            <input id={canAddId} type="checkbox" checked={settings.members_can_add} disabled={savingSettings} onChange={(e) => void setSetting("members_can_add", e.target.checked)} aria-describedby={`${canAddId}-help`} />
            <label htmlFor={canAddId}>People with access can add sources</label>
          </span>
          <p className="help" id={`${canAddId}-help`}>
            Their uploads count toward your storage.
          </p>
          <span className="check-row">
            <input id={`${canAddId}-copies`} type="checkbox" checked={settings.allow_copies} disabled={savingSettings} onChange={(e) => void setSetting("allow_copies", e.target.checked)} aria-describedby={`${canAddId}-copies-help`} />
            <label htmlFor={`${canAddId}-copies`}>People with access can make their own copy of the sources</label>
          </span>
          <p className="help" id={`${canAddId}-copies-help`}>
            A copy is theirs: removing their access later does not remove it.
          </p>
        </div>
      ) : null}

      {hidden && hidden.notes + hidden.artifacts > 0 ? (
        <div className="share-setting">
          <p className="help">
            People you share with have made {[hidden.notes ? plural(hidden.notes, "private note") : "", hidden.artifacts ? plural(hidden.artifacts, "private study aid") : ""].filter(Boolean).join(" and ")} here. Only
            their authors can read them, and they count toward this notebook's limits.
          </p>
          <div>
            <button type="button" className="button secondary small" onClick={() => setConfirmClear(true)}>
              Delete their private items
            </button>
          </div>
        </div>
      ) : null}
      {confirmClear ? (
        <ConfirmDialog
          title="Delete private items?"
          message="This deletes every note and study aid that people you share with have kept private here. What they showed to everyone stays. You will not see them first, and this cannot be undone."
          confirmLabel="Delete private items"
          onConfirm={clearHidden}
          onClose={() => setConfirmClear(false)}
        />
      ) : null}

      <p className="help share-rules">
        People you share with can read the sources, ask questions and make notes and study aids
        {settings?.members_can_add === false ? "" : ", and add sources"}. Each person ticks their own sources. Notes and study aids
        they make are visible only to them unless they choose to show them to everyone; yours are shown to everyone unless you make
        them private. They can change only what they added. Their conversations stay private to them, and their questions use their
        own CAIL allowance. Removing someone deletes what they kept private. Only you can rename, delete or share this notebook.
      </p>
    </Modal>
  );
}
