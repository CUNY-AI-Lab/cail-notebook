// D1 index of notebooks: listing, ownership, per-person limits, the retention clock. No source text.
import type { NotebookRole, NotebookSettings, NotebookSummary, SharedWith } from "../../shared/types";
import type { SharingProfile } from "./sharing";
import { DAY_MS } from "./limits";
import { uuidv7 } from "./ids";

interface Row {
  id: string;
  owner_subject: string;
  title: string;
  source_count: number;
  passage_count: number;
  stored_bytes: number;
  created_at: number;
  last_active_at: number;
  delete_after: number;
  member_count?: number;
  owner_name?: string | null;
  members_can_add?: number;
  description?: string | null;
  instructions?: string | null;
  answer_mode?: string;
  allow_copies?: number;
  copied_from?: string | null;
}

const settingsOf = (row: Row): NotebookSettings => ({
  members_can_add: row.members_can_add !== 0,
  description: row.description || null,
  answer_mode: row.answer_mode === "tutor" ? "tutor" : "standard",
  instructions: row.instructions || null,
  allow_copies: row.allow_copies !== 0,
});

/** People and classes a notebook is shared with (link members from before email sharing, plus shares). */
const MEMBER_COUNT =
  "((SELECT COUNT(*) FROM notebook_members m WHERE m.notebook_id = notebooks.id AND m.share_id IS NULL) + (SELECT COUNT(*) FROM notebook_shares x WHERE x.notebook_id = notebooks.id)) AS member_count";

/** True when the caller may open the notebook as a member: a link member, or shared by handle or class. */
const MEMBER_OF = `(EXISTS (SELECT 1 FROM notebook_members j WHERE j.notebook_id = notebooks.id AND j.member_subject = ?2)
  OR EXISTS (SELECT 1 FROM notebook_shares s WHERE s.notebook_id = notebooks.id
    AND ((s.kind = 'person' AND s.target IN (SELECT value FROM json_each(?3)))
      OR (s.kind = 'class' AND s.target IN (SELECT value FROM json_each(?4))))))`;

const profileArgs = (profile: SharingProfile | null) => [JSON.stringify(profile?.handles ?? []), JSON.stringify(profile?.classIds ?? [])] as const;

const summary = (row: Row, role: NotebookRole = "owner"): NotebookSummary => ({
  id: row.id,
  title: row.title,
  source_count: row.source_count,
  passage_count: row.passage_count,
  stored_bytes: row.stored_bytes,
  created_at: row.created_at,
  last_active_at: row.last_active_at,
  delete_after: row.delete_after,
  role,
  member_count: row.member_count ?? 0,
  owner_name: role === "member" ? (row.owner_name ?? null) : null,
  ...(role === "owner" && row.copied_from ? { copying: true } : {}),
});

export async function listNotebooks(db: D1Database, subject: string): Promise<NotebookSummary[]> {
  const { results } = await db.prepare(`SELECT *, ${MEMBER_COUNT} FROM notebooks WHERE owner_subject = ? ORDER BY last_active_at DESC`).bind(subject).all<Row>();
  return results.map((row) => summary(row));
}

/** Notebooks other people have shared with the caller (by email, by class, or an older link). */
export async function listSharedNotebooks(db: D1Database, subject: string, profile: SharingProfile | null): Promise<NotebookSummary[]> {
  const { results } = await db
    .prepare(`SELECT notebooks.*, ${MEMBER_COUNT} FROM notebooks WHERE owner_subject != ?2 AND ${MEMBER_OF} ORDER BY notebooks.last_active_at DESC LIMIT ?1`)
    .bind(200, subject, ...profileArgs(profile))
    .all<Row>();
  return results.map((row) => summary(row, "member"));
}

/** The caller's notebook, or null: another person's notebook is indistinguishable from none. */
export async function ownedNotebook(db: D1Database, subject: string, id: string): Promise<NotebookSummary | null> {
  const row = await db.prepare(`SELECT *, ${MEMBER_COUNT} FROM notebooks WHERE id = ? AND owner_subject = ?`).bind(id, subject).first<Row>();
  return row ? summary(row) : null;
}

export interface NotebookAccess {
  notebook: NotebookSummary;
  /** Whose notebook it is: its Durable Object, R2 prefix and storage limit are the owner's. */
  ownerSubject: string;
  role: NotebookRole;
  /** The owner's choices for people the notebook is shared with. */
  settings: NotebookSettings;
}

export type { NotebookSettings };

/**
 * The notebook if the caller owns it or it is shared with them, else null. Anyone else gets the
 * same null as for a notebook that does not exist. `profile` is the caller's handles and classes;
 * null checks ownership and link membership only.
 */
export async function accessibleNotebook(db: D1Database, subject: string, id: string, profile: SharingProfile | null = null): Promise<NotebookAccess | null> {
  const row = await db
    .prepare(`SELECT *, ${MEMBER_COUNT} FROM notebooks WHERE id = ?1 AND (owner_subject = ?2 OR ${MEMBER_OF})`)
    .bind(id, subject, ...profileArgs(profile))
    .first<Row>();
  if (!row) return null;
  const role: NotebookRole = row.owner_subject === subject ? "owner" : "member";
  return { notebook: summary(row, role), ownerSubject: row.owner_subject, role, settings: settingsOf(row) };
}

export async function countNotebooks(db: D1Database, subject: string): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS c FROM notebooks WHERE owner_subject = ?").bind(subject).first<{ c: number }>();
  return row?.c ?? 0;
}

/** Inserts a notebook only while the person is under `max` (one statement, so two requests cannot both pass). */
export async function createNotebook(db: D1Database, subject: string, title: string, max: number, retentionDays: number, now = Date.now()): Promise<NotebookSummary | null> {
  const id = uuidv7(now);
  const result = await db
    .prepare(
      `INSERT INTO notebooks (id, owner_subject, title, created_at, last_active_at, delete_after)
       SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM notebooks WHERE owner_subject = ?) < ?`,
    )
    .bind(id, subject, title, now, now, now + retentionDays * DAY_MS, subject, max)
    .run();
  if (!result.meta.changes) return null;
  return ownedNotebook(db, subject, id);
}

export async function renameNotebook(db: D1Database, subject: string, id: string, title: string): Promise<void> {
  await db.prepare("UPDATE notebooks SET title = ? WHERE id = ? AND owner_subject = ?").bind(title, id, subject).run();
}

/** The owner's sharing settings. */
export async function setNotebookSettings(db: D1Database, subject: string, id: string, settings: Partial<NotebookSettings>): Promise<void> {
  const columns: Array<[string, string | number | null]> = [];
  if (settings.members_can_add !== undefined) columns.push(["members_can_add", settings.members_can_add ? 1 : 0]);
  if (settings.description !== undefined) columns.push(["description", settings.description]);
  if (settings.answer_mode !== undefined) columns.push(["answer_mode", settings.answer_mode]);
  if (settings.instructions !== undefined) columns.push(["instructions", settings.instructions]);
  if (settings.allow_copies !== undefined) columns.push(["allow_copies", settings.allow_copies ? 1 : 0]);
  if (!columns.length) return;
  await db
    .prepare(`UPDATE notebooks SET ${columns.map(([name]) => `${name} = ?`).join(", ")} WHERE id = ? AND owner_subject = ?`)
    .bind(...columns.map(([, value]) => value), id, subject)
    .run();
}

/** Resets the retention clock (any activity, or "Keep"). */
export async function touchNotebook(db: D1Database, subject: string, id: string, retentionDays: number, now = Date.now()): Promise<void> {
  // A new deletion date: any warning for the old one is forgotten.
  await db
    .prepare("UPDATE notebooks SET last_active_at = ?, delete_after = ?, warned_at = NULL, warning_request_id = NULL, warning_retry_at = NULL, warning_stopped_at = NULL WHERE id = ? AND owner_subject = ?")
    .bind(now, now + retentionDays * DAY_MS, id, subject)
    .run();
}

/** Notebooks due a deletion warning: within `warnMs` of deletion, not yet warned, not stopped, not waiting. */
export async function notebooksToWarn(db: D1Database, now: number, warnMs: number, limit = 100): Promise<Array<{ id: string; owner_subject: string; title: string; delete_after: number; warning_request_id: string | null }>> {
  const { results } = await db
    .prepare(
      `SELECT id, owner_subject, title, delete_after, warning_request_id FROM notebooks
       WHERE delete_after > ?1 AND delete_after - ?1 <= ?2 AND warned_at IS NULL AND warning_stopped_at IS NULL
         AND (warning_retry_at IS NULL OR warning_retry_at <= ?1)
       ORDER BY delete_after LIMIT ?3`,
    )
    .bind(now, warnMs, limit)
    .all<{ id: string; owner_subject: string; title: string; delete_after: number; warning_request_id: string | null }>();
  return results;
}

/** Records the warning's state; each write is for the deletion date it was made for, so a Keep in between wins. */
export async function setWarning(
  db: D1Database,
  id: string,
  deleteAfter: number,
  change: { requestId?: string; warnedAt?: number; retryAt?: number | null; stoppedAt?: number },
): Promise<void> {
  const columns: Array<[string, string | number | null]> = [];
  if (change.requestId !== undefined) columns.push(["warning_request_id", change.requestId]);
  if (change.warnedAt !== undefined) columns.push(["warned_at", change.warnedAt]);
  if (change.retryAt !== undefined) columns.push(["warning_retry_at", change.retryAt]);
  if (change.stoppedAt !== undefined) columns.push(["warning_stopped_at", change.stoppedAt]);
  if (!columns.length) return;
  await db
    .prepare(`UPDATE notebooks SET ${columns.map(([name]) => `${name} = ?`).join(", ")} WHERE id = ? AND delete_after = ?`)
    .bind(...columns.map(([, value]) => value), id, deleteAfter)
    .run();
}

/** The notebook a copy is being filled from, or null when it is not (or no longer) a copy in progress. */
export async function copiedFrom(db: D1Database, subject: string, id: string): Promise<string | null> {
  const row = await db.prepare("SELECT copied_from FROM notebooks WHERE id = ? AND owner_subject = ?").bind(id, subject).first<{ copied_from: string | null }>();
  return row?.copied_from ?? null;
}

export async function setCopiedFrom(db: D1Database, subject: string, id: string, from: string | null): Promise<void> {
  await db.prepare("UPDATE notebooks SET copied_from = ? WHERE id = ? AND owner_subject = ?").bind(from, id, subject).run();
}

/** Bytes the person has stored, with live upload reservations. */
export async function usedBytes(db: D1Database, subject: string, now: number): Promise<number> {
  const row = await db
    .prepare("SELECT (SELECT COALESCE(SUM(stored_bytes), 0) FROM notebooks WHERE owner_subject = ?1) + (SELECT COALESCE(SUM(bytes), 0) FROM upload_reservations WHERE owner_subject = ?1 AND expires_at > ?2) AS b")
    .bind(subject, now)
    .first<{ b: number }>();
  return row?.b ?? 0;
}

/**
 * The person's bytes that evidence cannot give back: stored bytes less evidence, with live upload
 * reservations. An upload that does not fit even so is refused before any evidence is freed.
 */
export async function originalBytes(db: D1Database, subject: string, now: number): Promise<number> {
  const row = await db
    .prepare("SELECT (SELECT COALESCE(SUM(stored_bytes - evidence_bytes), 0) FROM notebooks WHERE owner_subject = ?1) + (SELECT COALESCE(SUM(bytes), 0) FROM upload_reservations WHERE owner_subject = ?1 AND expires_at > ?2) AS b")
    .bind(subject, now)
    .first<{ b: number }>();
  return row?.b ?? 0;
}

/** Evidence bytes one notebook holds, as last counted. */
/** The owner's notebooks whose counts show stored evidence, most evidence first. */
export async function notebooksWithEvidence(db: D1Database, subject: string): Promise<string[]> {
  const { results } = await db.prepare("SELECT id FROM notebooks WHERE owner_subject = ? AND evidence_bytes > 0 ORDER BY evidence_bytes DESC").bind(subject).all<{ id: string }>();
  return results.map((row) => row.id);
}

export async function evidenceBytes(db: D1Database, subject: string, id: string): Promise<number> {
  const row = await db.prepare("SELECT evidence_bytes FROM notebooks WHERE id = ? AND owner_subject = ?").bind(id, subject).first<{ evidence_bytes: number }>();
  return row?.evidence_bytes ?? 0;
}

export async function setCounts(db: D1Database, subject: string, id: string, counts: { source_count: number; passage_count: number; stored_bytes: number; evidence_bytes?: number }): Promise<void> {
  await db
    .prepare("UPDATE notebooks SET source_count = ?, passage_count = ?, stored_bytes = ?, evidence_bytes = ? WHERE id = ? AND owner_subject = ?")
    .bind(counts.source_count, counts.passage_count, counts.stored_bytes, counts.evidence_bytes ?? 0, id, subject)
    .run();
}

export async function deleteNotebookRow(db: D1Database, subject: string, id: string): Promise<void> {
  // The owner check rides on each statement so a wrong subject deletes nothing.
  const mine = "EXISTS (SELECT 1 FROM notebooks WHERE id = ?1 AND owner_subject = ?2)";
  await db.batch([
    db.prepare(`DELETE FROM notebook_members WHERE notebook_id = ?1 AND ${mine}`).bind(id, subject),
    db.prepare(`DELETE FROM notebook_invites WHERE notebook_id = ?1 AND ${mine}`).bind(id, subject),
    db.prepare(`DELETE FROM notebook_shares WHERE notebook_id = ?1 AND ${mine}`).bind(id, subject),
    db.prepare(`DELETE FROM share_invites WHERE notebook_id = ?1 AND ${mine}`).bind(id, subject),
    db.prepare(`DELETE FROM share_authors WHERE notebook_id = ?1 AND ${mine}`).bind(id, subject),
    db.prepare("DELETE FROM upload_reservations WHERE notebook_id = ? AND owner_subject = ?").bind(id, subject),
    db.prepare("DELETE FROM notebooks WHERE id = ? AND owner_subject = ?").bind(id, subject),
  ]);
}

/** How long an upload's reservation counts if the Worker never releases it (past the request deadline). */
export const RESERVATION_TTL_MS = 15 * 60 * 1000;

/**
 * Holds `bytes` of the person's storage for an upload in flight. One statement, so the check and the
 * hold cannot interleave with another upload's: the row is inserted only if stored bytes, live
 * reservations and this upload together fit `limit`. Returns false when they do not.
 */
export async function reserveUpload(
  db: D1Database,
  r: { id: string; subject: string; notebookId: string; bytes: number; limit: number; now: number },
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO upload_reservations (id, owner_subject, notebook_id, bytes, expires_at)
       SELECT ?1, ?2, ?3, ?4, ?5
       WHERE (SELECT COALESCE(SUM(stored_bytes), 0) FROM notebooks WHERE owner_subject = ?2)
           + (SELECT COALESCE(SUM(bytes), 0) FROM upload_reservations WHERE owner_subject = ?2 AND expires_at > ?6)
           + ?4 <= ?7`,
    )
    .bind(r.id, r.subject, r.notebookId, r.bytes, r.now + RESERVATION_TTL_MS, r.now, r.limit)
    .run();
  return result.meta.changes === 1;
}

export async function releaseUpload(db: D1Database, id: string, now: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM upload_reservations WHERE id = ?").bind(id),
    db.prepare("DELETE FROM upload_reservations WHERE expires_at <= ?").bind(now),
  ]);
}

export async function expiredNotebooks(db: D1Database, now: number, limit = 100): Promise<Array<{ id: string; owner_subject: string }>> {
  const { results } = await db.prepare("SELECT id, owner_subject FROM notebooks WHERE delete_after < ? ORDER BY delete_after LIMIT ?").bind(now, limit).all<{ id: string; owner_subject: string }>();
  return results;
}

// ---- Sharing ----

/** True when the notebook is shared with one of these classes. */
export async function sharedWithClasses(db: D1Database, notebookId: string, classIds: string[]): Promise<boolean> {
  if (!classIds.length) return false;
  return (
    (await db.prepare("SELECT 1 FROM notebook_shares WHERE notebook_id = ? AND kind = 'class' AND target IN (SELECT value FROM json_each(?)) LIMIT 1").bind(notebookId, JSON.stringify(classIds)).first()) !== null
  );
}

export async function hasShares(db: D1Database, notebookId: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 FROM notebook_shares WHERE notebook_id = ? LIMIT 1").bind(notebookId).first()) !== null;
}

/** Everyone the notebook is shared with, as its owner sees them: never a subject or a handle. */
export async function listSharedWith(db: D1Database, notebookId: string): Promise<SharedWith[]> {
  const [shares, members] = await Promise.all([
    db
      .prepare(
        `SELECT s.id, s.kind, s.label, s.created_at, s.joined_at, i.delivery, i.expires_at
           FROM notebook_shares s LEFT JOIN share_invites i ON i.share_id = s.id
          WHERE s.notebook_id = ? ORDER BY s.kind DESC, s.created_at, s.rowid`,
      )
      .bind(notebookId)
      .all<{ id: string; kind: "person" | "class"; label: string; created_at: number; joined_at: number | null; delivery: SharedWith["invitation"] | null; expires_at: number | null }>(),
    db.prepare("SELECT id, label, joined_at FROM notebook_members WHERE notebook_id = ? AND share_id IS NULL ORDER BY joined_at").bind(notebookId).all<{ id: string; label: string; joined_at: number }>(),
  ]);
  return [
    ...shares.results.map((r) => ({
      id: r.id,
      kind: r.kind,
      label: r.label,
      since: r.created_at,
      joined: r.joined_at !== null,
      invitation: r.kind === "person" && !r.joined_at ? (r.delivery ?? null) : null,
      invitation_expires_at: r.kind === "person" && !r.joined_at ? r.expires_at : null,
    })),
    ...members.results.map((r) => ({ id: r.id, kind: "link" as const, label: r.label, since: r.joined_at, joined: true, invitation: null, invitation_expires_at: null })),
  ];
}

/**
 * Shares the notebook with people (handles) or classes while it stays under its limit for that kind
 * (each insert checks the count in the same statement). Returns each entry's share ID (existing
 * shares included), or null for one that did not fit.
 */
export async function addShares(
  db: D1Database,
  notebookId: string,
  kind: "person" | "class",
  entries: Array<{ target: string; label: string }>,
  limit: number,
  now = Date.now(),
): Promise<Array<{ id: string | null; added: boolean }>> {
  const out: Array<{ id: string | null; added: boolean }> = [];
  for (const entry of entries) {
    const id = uuidv7(now);
    const result = await db
      .prepare(
        `INSERT INTO notebook_shares (id, notebook_id, kind, target, label, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT COUNT(*) FROM notebook_shares WHERE notebook_id = ?2 AND kind = ?3) < ?7
         ON CONFLICT (notebook_id, kind, target) DO NOTHING`,
      )
      .bind(id, notebookId, kind, entry.target, entry.label, now, limit)
      .run();
    if (result.meta.changes === 1) out.push({ id, added: true });
    else {
      const existing = await db.prepare("SELECT id FROM notebook_shares WHERE notebook_id = ? AND kind = ? AND target = ?").bind(notebookId, kind, entry.target).first<{ id: string }>();
      out.push({ id: existing?.id ?? null, added: false });
    }
  }
  return out;
}

/** Records a fresh emailed invitation for a person share, replacing any earlier one. */
export async function putInvitation(db: D1Database, shareId: string, notebookId: string, hash: string, now: number, expiresAt: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO share_invites (share_id, token_hash, notebook_id, sent_at, expires_at, delivery) VALUES (?1, ?2, ?3, ?4, ?5, 'sending')
       ON CONFLICT (share_id) DO UPDATE SET token_hash = ?2, sent_at = ?4, expires_at = ?5, delivery = 'sending'`,
    )
    .bind(shareId, hash, notebookId, now, expiresAt)
    .run();
}

export async function setDelivery(db: D1Database, shareId: string, hash: string, delivery: "sent" | "failed" | "unknown"): Promise<void> {
  await db.prepare("UPDATE share_invites SET delivery = ? WHERE share_id = ? AND token_hash = ?").bind(delivery, shareId, hash).run();
}

export async function personShare(db: D1Database, notebookId: string, shareId: string): Promise<{ id: string; label: string; joined: boolean } | null> {
  const row = await db.prepare("SELECT id, label, joined_at FROM notebook_shares WHERE id = ? AND notebook_id = ? AND kind = 'person'").bind(shareId, notebookId).first<{ id: string; label: string; joined_at: number | null }>();
  return row ? { id: row.id, label: row.label, joined: row.joined_at !== null } : null;
}

export async function tokenHash(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

export const INVITE_TOKEN = /^[A-Za-z0-9_-]{43}$/u;

/**
 * Uses an emailed invitation. The owner, or someone who already has access, opening it lands on the
 * notebook without using it up. Anyone else signed in becomes a member tied to the share, and the
 * link stops working.
 */
export async function redeemInvitation(
  db: D1Database,
  token: string,
  subject: string,
  profile: SharingProfile | null,
  now = Date.now(),
): Promise<{ ok: true; notebookId: string } | { ok: false }> {
  const hash = await tokenHash(token);
  const found = await db.prepare("SELECT share_id, notebook_id FROM share_invites WHERE token_hash = ? AND expires_at > ?").bind(hash, now).first<{ share_id: string; notebook_id: string }>();
  if (!found) return { ok: false };
  if (await accessibleNotebook(db, subject, found.notebook_id, profile)) return { ok: true, notebookId: found.notebook_id };
  const taken = await db.prepare("DELETE FROM share_invites WHERE token_hash = ? AND expires_at > ? RETURNING share_id, notebook_id").bind(hash, now).first<{ share_id: string; notebook_id: string }>();
  if (!taken) return { ok: false };
  const share = await db.prepare("SELECT label FROM notebook_shares WHERE id = ? AND notebook_id = ?").bind(taken.share_id, taken.notebook_id).first<{ label: string }>();
  if (!share) return { ok: false };
  await db.batch([
    db
      .prepare(
        `INSERT INTO notebook_members (id, notebook_id, member_subject, label, joined_at, share_id)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM notebooks WHERE id = ?2)
         ON CONFLICT (notebook_id, member_subject) DO NOTHING`,
      )
      .bind(uuidv7(now), taken.notebook_id, subject, share.label, now, taken.share_id),
    db.prepare("UPDATE notebook_shares SET joined_at = COALESCE(joined_at, ?) WHERE id = ?").bind(now, taken.share_id),
  ]);
  return { ok: true, notebookId: taken.notebook_id };
}

/**
 * Records which shares give a member their access, against their author key, so removing a share can
 * remove what they made. Every share that matches them now is recorded (a person, a class, or the
 * member row of an invitation or older link).
 */
export async function recordShareAuthor(db: D1Database, notebookId: string, subject: string, author: string, profile: SharingProfile | null): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO share_authors (notebook_id, share_id, author)
       SELECT ?1, id, ?3 FROM notebook_shares WHERE notebook_id = ?1
         AND ((kind = 'person' AND target IN (SELECT value FROM json_each(?4))) OR (kind = 'class' AND target IN (SELECT value FROM json_each(?5))))
       UNION SELECT ?1, COALESCE(share_id, id), ?3 FROM notebook_members WHERE notebook_id = ?1 AND member_subject = ?2`,
    )
    .bind(notebookId, subject, author, ...profileArgs(profile))
    .run();
}

/**
 * Whether one share exists in the notebook, and the author keys whose private items may go when it
 * is removed. Only purge when it is certain nobody among them keeps access another way: every other
 * live share must be an email share (or an older link membership) recorded to someone else. A live
 * class share, or a live share with nobody recorded yet, could still include them, so nobody is
 * purged then; the owner's "Delete their private items" still clears what is left.
 */
export async function sharePurgePlan(db: D1Database, notebookId: string, shareId: string): Promise<{ exists: boolean; authors: string[] }> {
  const exists = await db
    .prepare("SELECT 1 FROM notebook_shares WHERE id = ?1 AND notebook_id = ?2 UNION ALL SELECT 1 FROM notebook_members WHERE id = ?1 AND notebook_id = ?2 LIMIT 1")
    .bind(shareId, notebookId)
    .first();
  if (!exists) return { exists: false, authors: [] };
  const linked = (await db.prepare("SELECT author FROM share_authors WHERE notebook_id = ? AND share_id = ?").bind(notebookId, shareId).all<{ author: string }>()).results.map((r) => r.author);
  if (!linked.length) return { exists: true, authors: [] };
  const classes = await db.prepare("SELECT 1 FROM notebook_shares WHERE notebook_id = ? AND kind = 'class' AND id != ? LIMIT 1").bind(notebookId, shareId).first();
  if (classes) return { exists: true, authors: [] };
  const authors: string[] = [];
  for (const author of linked) {
    // A live share other than this one that nobody is recorded against yet, or that is recorded to
    // this author, means they may keep access.
    const uncertain = await db
      .prepare(
        `WITH live(id) AS (
           SELECT id FROM notebook_shares WHERE notebook_id = ?1 AND id != ?3
           UNION SELECT id FROM notebook_members WHERE notebook_id = ?1 AND share_id IS NULL AND id != ?3)
         SELECT 1 FROM live
         WHERE NOT EXISTS (SELECT 1 FROM share_authors a WHERE a.notebook_id = ?1 AND a.share_id = live.id)
            OR EXISTS (SELECT 1 FROM share_authors a WHERE a.notebook_id = ?1 AND a.share_id = live.id AND a.author = ?2)
         LIMIT 1`,
      )
      .bind(notebookId, author, shareId)
      .first();
    if (!uncertain) authors.push(author);
  }
  return { exists: true, authors };
}

/**
 * Stops sharing with one person, class or older link member, and forgets who was recorded against
 * it. Returns whether it existed. Call after purging what `sharePurgePlan` allowed, so a failed
 * purge leaves the share in place to be removed (and purged) again.
 */
export async function removeShare(db: D1Database, notebookId: string, shareId: string): Promise<boolean> {
  const [share] = await db.batch([
    db.prepare("DELETE FROM notebook_shares WHERE id = ? AND notebook_id = ?").bind(shareId, notebookId),
    db.prepare("DELETE FROM share_invites WHERE share_id = ? AND notebook_id = ?").bind(shareId, notebookId),
    db.prepare("DELETE FROM notebook_members WHERE share_id = ? AND notebook_id = ?").bind(shareId, notebookId),
  ]);
  let removed = share!.meta.changes === 1;
  if (!removed) removed = (await db.prepare("DELETE FROM notebook_members WHERE id = ? AND notebook_id = ?").bind(shareId, notebookId).run()).meta.changes === 1;
  await db.prepare("DELETE FROM share_authors WHERE notebook_id = ? AND share_id = ?").bind(notebookId, shareId).run();
  return removed;
}

/** Forgets a member's recorded shares (when they leave). */
export async function forgetShareAuthor(db: D1Database, notebookId: string, author: string): Promise<void> {
  await db.prepare("DELETE FROM share_authors WHERE notebook_id = ? AND author = ?").bind(notebookId, author).run();
}

/** A person leaves a notebook shared with them: their link membership and every share to one of their handles. */
export async function leaveNotebook(db: D1Database, notebookId: string, subject: string, profile: SharingProfile): Promise<void> {
  await db.batch([
    // A share the person joined from an emailed invitation goes with them.
    db.prepare("DELETE FROM share_invites WHERE notebook_id = ?1 AND share_id IN (SELECT share_id FROM notebook_members WHERE notebook_id = ?1 AND member_subject = ?2)").bind(notebookId, subject),
    db.prepare("DELETE FROM notebook_shares WHERE notebook_id = ?1 AND id IN (SELECT share_id FROM notebook_members WHERE notebook_id = ?1 AND member_subject = ?2)").bind(notebookId, subject),
    db.prepare("DELETE FROM notebook_members WHERE notebook_id = ? AND member_subject = ?").bind(notebookId, subject),
    db.prepare("DELETE FROM notebook_shares WHERE notebook_id = ? AND kind = 'person' AND target IN (SELECT value FROM json_each(?))").bind(notebookId, JSON.stringify(profile.handles)),
  ]);
}

/** Records the owner's name and one of their handles, so people can see who shared and share back. */
export async function setOwnerIdentity(db: D1Database, notebookId: string, ownerSubject: string, profile: SharingProfile): Promise<void> {
  await db
    .prepare("UPDATE notebooks SET owner_name = ?, owner_handle = COALESCE(?, owner_handle) WHERE id = ? AND owner_subject = ?")
    .bind(profile.displayName, profile.handles[0] ?? null, notebookId, ownerSubject)
    .run();
}

/** Remembers the addresses an owner shared with, for suggestions. Keeps the 200 most recent. */
export async function rememberContacts(db: D1Database, ownerSubject: string, contacts: Array<{ handle: string; email: string }>, now = Date.now()): Promise<void> {
  if (!contacts.length) return;
  await db.batch([
    ...contacts.map((c) =>
      db
        .prepare(
          `INSERT INTO share_contacts (owner_subject, handle, email, last_used_at) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT (owner_subject, handle) DO UPDATE SET email = ?3, last_used_at = ?4`,
        )
        .bind(ownerSubject, c.handle, c.email, now),
    ),
    db
      .prepare("DELETE FROM share_contacts WHERE owner_subject = ?1 AND handle NOT IN (SELECT handle FROM share_contacts WHERE owner_subject = ?1 ORDER BY last_used_at DESC LIMIT 200)")
      .bind(ownerSubject),
  ]);
}

export async function contacts(db: D1Database, ownerSubject: string): Promise<Array<{ handle: string; email: string }>> {
  const { results } = await db.prepare("SELECT handle, email FROM share_contacts WHERE owner_subject = ? ORDER BY last_used_at DESC LIMIT 200").bind(ownerSubject).all<{ handle: string; email: string }>();
  return results;
}

/** Owners of notebooks shared with the caller who can be shared back with (their name and a handle). */
export async function sharersWithMe(db: D1Database, subject: string, profile: SharingProfile | null): Promise<Array<{ notebookId: string; ownerName: string | null; ownerHandle: string; title: string }>> {
  const { results } = await db
    .prepare(`SELECT id, owner_name, owner_handle, title FROM notebooks WHERE owner_subject != ?2 AND owner_handle IS NOT NULL AND ${MEMBER_OF} ORDER BY last_active_at DESC LIMIT ?1`)
    .bind(100, subject, ...profileArgs(profile))
    .all<{ id: string; owner_name: string | null; owner_handle: string; title: string }>();
  return results.map((r) => ({ notebookId: r.id, ownerName: r.owner_name, ownerHandle: r.owner_handle, title: r.title }));
}

export async function pruneSharingProfiles(db: D1Database, now: number): Promise<void> {
  await db.batch([db.prepare("DELETE FROM sharing_profiles WHERE fetched_at < ?").bind(now - DAY_MS), db.prepare("DELETE FROM share_invites WHERE expires_at <= ?").bind(now)]);
}
