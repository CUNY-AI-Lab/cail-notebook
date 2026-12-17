// The owner's sharing dialog: make a single-use invitation link, and see or remove who has access.
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import type { NotebookInvite, NotebookMember } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { Modal } from "../components/Modal";
import { formatDate } from "../lib/format";
import { joinUrl } from "../lib/route";

export function ShareDialog({ notebookId, title, onClose, onCountChange }: { notebookId: string; title: string; onClose: () => void; onCountChange?: (members: number) => void }) {
  const [members, setMembers] = useState<NotebookMember[] | null>(null);
  const [invites, setInvites] = useState<NotebookInvite[]>([]);
  const [days, setDays] = useState(7);
  const [label, setLabel] = useState("");
  const [link, setLink] = useState<{ url: string; label: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labelId = useId();
  const linkId = useId();

  const load = useCallback(async () => {
    try {
      const r = await endpoints.sharing(notebookId);
      setMembers(r.members);
      setInvites(r.invites);
      setDays(r.limits.inviteDays);
      onCountChange?.(r.members.length);
    } catch (e) {
      setError(messageOf(e));
    }
  }, [notebookId, onCountChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!label.trim()) return;
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const { invite, token } = await endpoints.createInvite(notebookId, label.trim());
      setLink({ url: joinUrl(token), label: invite.label });
      setLabel("");
      await load();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      setError("Copying was blocked. Select the link and copy it yourself.");
    }
  };

  const act = async (run: () => Promise<unknown>) => {
    setError(null);
    try {
      await run();
      await load();
    } catch (e) {
      setError(messageOf(e));
    }
  };

  return (
    <Modal title={`Share “${title}”`} onClose={onClose} description="Invite another CAIL member. Each link works once, for one person, and expires after a week.">
      <form className="share-form" onSubmit={create}>
        <label htmlFor={labelId}>Who is this link for?</label>
        <div className="create-row">
          <input id={labelId} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Zach, or HIST 210 co-teacher" maxLength={80} required />
          <button className="button primary" type="submit" disabled={busy || !label.trim()}>
            {busy ? "Making link…" : "Make link"}
          </button>
        </div>
        <p className="help">The name is only for you, so you can tell people apart. CAIL Notebook does not see their email.</p>
      </form>

      {link ? (
        <div className="share-link" role="status">
          <label htmlFor={linkId}>Link for {link.label}. Send it to them yourself; it will not be shown again.</label>
          <div className="create-row">
            <input id={linkId} value={link.url} readOnly onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="button secondary" onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      ) : null}

      {error ? <p className="error-text" role="alert">{error}</p> : null}

      <h3 className="share-heading">People with access</h3>
      {members === null && !error ? <p className="loading" role="status">Loading…</p> : null}
      {members?.length === 0 ? <p className="help">Only you, so far.</p> : null}
      {members?.length ? (
        <ul className="share-list">
          {members.map((m) => (
            <li key={m.id}>
              <span>
                <strong>{m.label}</strong> <span className="help">joined {formatDate(m.joined_at)}</span>
              </span>
              <button type="button" className="text-button danger" onClick={() => act(() => endpoints.removeMember(notebookId, m.id))}>
                Remove{" "}<span className="sr-only">{m.label}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {invites.length ? (
        <>
          <h3 className="share-heading">Links not used yet</h3>
          <ul className="share-list">
            {invites.map((i) => (
              <li key={i.id}>
                <span>
                  <strong>{i.label}</strong> <span className="help">expires {formatDate(i.expires_at)}</span>
                </span>
                <button type="button" className="text-button danger" onClick={() => act(() => endpoints.revokeInvite(notebookId, i.id))}>
                  Withdraw{" "}<span className="sr-only">link for {i.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <p className="help share-rules">
        People you share with can read and add sources, ask questions, and use notes and study outputs. They can change or delete
        only what they added. Their conversations stay private to them, and their questions use their own CAIL allowance. Files they add count toward your storage. Only you can
        rename, delete or share this notebook. Links expire after {days} days.
      </p>
    </Modal>
  );
}
