// D1 index of notebooks: listing, ownership, per-person limits, the retention clock. No source text.
import type { NotebookInvite, NotebookMember, NotebookRole, NotebookSummary } from "../../shared/types";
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
}

/** Members per notebook, open invitations per notebook, and how long an invitation link works. */
export const SHARING_LIMITS = { members: 10, invites: 20, inviteDays: 7 } as const;

const MEMBER_COUNT = "(SELECT COUNT(*) FROM notebook_members m WHERE m.notebook_id = notebooks.id) AS member_count";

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
});

export async function listNotebooks(db: D1Database, subject: string): Promise<NotebookSummary[]> {
  const { results } = await db.prepare(`SELECT *, ${MEMBER_COUNT} FROM notebooks WHERE owner_subject = ? ORDER BY last_active_at DESC`).bind(subject).all<Row>();
  return results.map((row) => summary(row));
}

/** Notebooks other people have shared with the caller. */
export async function listSharedNotebooks(db: D1Database, subject: string): Promise<NotebookSummary[]> {
  const { results } = await db
    .prepare(`SELECT notebooks.*, ${MEMBER_COUNT} FROM notebooks JOIN notebook_members j ON j.notebook_id = notebooks.id WHERE j.member_subject = ? ORDER BY notebooks.last_active_at DESC`)
    .bind(subject)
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
}

/**
 * The notebook if the caller owns it or it is shared with them, else null. Anyone else gets the
 * same null as for a notebook that does not exist.
 */
export async function accessibleNotebook(db: D1Database, subject: string, id: string): Promise<NotebookAccess | null> {
  const row = await db
    .prepare(
      `SELECT *, ${MEMBER_COUNT} FROM notebooks WHERE id = ?1
         AND (owner_subject = ?2 OR EXISTS (SELECT 1 FROM notebook_members j WHERE j.notebook_id = notebooks.id AND j.member_subject = ?2))`,
    )
    .bind(id, subject)
    .first<Row>();
  if (!row) return null;
  const role: NotebookRole = row.owner_subject === subject ? "owner" : "member";
  return { notebook: summary(row, role), ownerSubject: row.owner_subject, role };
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

/** Resets the retention clock (any activity, or "Keep"). */
export async function touchNotebook(db: D1Database, subject: string, id: string, retentionDays: number, now = Date.now()): Promise<void> {
  await db.prepare("UPDATE notebooks SET last_active_at = ?, delete_after = ? WHERE id = ? AND owner_subject = ?").bind(now, now + retentionDays * DAY_MS, id, subject).run();
}

export async function setCounts(db: D1Database, subject: string, id: string, counts: { source_count: number; passage_count: number; stored_bytes: number }): Promise<void> {
  await db
    .prepare("UPDATE notebooks SET source_count = ?, passage_count = ?, stored_bytes = ? WHERE id = ? AND owner_subject = ?")
    .bind(counts.source_count, counts.passage_count, counts.stored_bytes, id, subject)
    .run();
}

export async function deleteNotebookRow(db: D1Database, subject: string, id: string): Promise<void> {
  // The owner check rides on each statement so a wrong subject deletes nothing.
  const mine = "EXISTS (SELECT 1 FROM notebooks WHERE id = ?1 AND owner_subject = ?2)";
  await db.batch([
    db.prepare(`DELETE FROM notebook_members WHERE notebook_id = ?1 AND ${mine}`).bind(id, subject),
    db.prepare(`DELETE FROM notebook_invites WHERE notebook_id = ?1 AND ${mine}`).bind(id, subject),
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

/** Hex SHA-256 of an invitation secret: only the hash is stored. */
export async function tokenHash(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 32 random bytes, base64url: the secret in an invitation link. */
export function newInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

export const INVITE_TOKEN = /^[A-Za-z0-9_-]{43}$/u;

export async function listMembers(db: D1Database, notebookId: string): Promise<NotebookMember[]> {
  const { results } = await db.prepare("SELECT id, label, joined_at FROM notebook_members WHERE notebook_id = ? ORDER BY joined_at").bind(notebookId).all<NotebookMember>();
  return results;
}

export async function listInvites(db: D1Database, notebookId: string, now = Date.now()): Promise<NotebookInvite[]> {
  const { results } = await db
    .prepare("SELECT id, label, created_at, expires_at FROM notebook_invites WHERE notebook_id = ? AND expires_at > ? ORDER BY created_at")
    .bind(notebookId, now)
    .all<NotebookInvite>();
  return results;
}

/**
 * Makes an invitation for a notebook the owner holds, while the notebook is under both the member
 * and open-invitation limits (one statement, so two requests cannot both pass). Returns null when
 * it is full.
 */
export async function createInvite(
  db: D1Database,
  r: { ownerSubject: string; notebookId: string; label: string; token: string; now: number },
): Promise<NotebookInvite | null> {
  const invite: NotebookInvite = { id: uuidv7(r.now), label: r.label, created_at: r.now, expires_at: r.now + SHARING_LIMITS.inviteDays * DAY_MS };
  const result = await db
    .prepare(
      `INSERT INTO notebook_invites (id, token_hash, notebook_id, label, created_at, expires_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6
       WHERE EXISTS (SELECT 1 FROM notebooks WHERE id = ?3 AND owner_subject = ?7)
         AND (SELECT COUNT(*) FROM notebook_members WHERE notebook_id = ?3) < ?8
         AND (SELECT COUNT(*) FROM notebook_invites WHERE notebook_id = ?3 AND expires_at > ?5) < ?9`,
    )
    .bind(invite.id, await tokenHash(r.token), r.notebookId, r.label, r.now, invite.expires_at, r.ownerSubject, SHARING_LIMITS.members, SHARING_LIMITS.invites)
    .run();
  return result.meta.changes === 1 ? invite : null;
}

export async function revokeInvite(db: D1Database, notebookId: string, inviteId: string): Promise<boolean> {
  const result = await db.prepare("DELETE FROM notebook_invites WHERE id = ? AND notebook_id = ?").bind(inviteId, notebookId).run();
  return result.meta.changes === 1;
}

export async function removeMember(db: D1Database, notebookId: string, memberId: string): Promise<boolean> {
  const result = await db.prepare("DELETE FROM notebook_members WHERE id = ? AND notebook_id = ?").bind(memberId, notebookId).run();
  return result.meta.changes === 1;
}

/** A member leaves a notebook shared with them. */
export async function leaveNotebook(db: D1Database, notebookId: string, subject: string): Promise<boolean> {
  const result = await db.prepare("DELETE FROM notebook_members WHERE notebook_id = ? AND member_subject = ?").bind(notebookId, subject).run();
  return result.meta.changes === 1;
}

export type RedeemResult = { ok: true; notebookId: string } | { ok: false; reason: "invalid" | "full" };

/**
 * Opens an invitation link. The owner opening their own link, or a member opening another, lands
 * on the notebook without using the link up. Anyone else uses it up (deleting it is the gate, so
 * two people opening one link cannot both join) and becomes a member while the notebook is under
 * its member limit.
 */
export async function redeemInvite(db: D1Database, token: string, subject: string, now = Date.now()): Promise<RedeemResult> {
  const hash = await tokenHash(token);
  const found = await db
    .prepare(
      `SELECT i.notebook_id AS notebook_id, n.owner_subject AS owner_subject,
              EXISTS (SELECT 1 FROM notebook_members j WHERE j.notebook_id = i.notebook_id AND j.member_subject = ?2) AS member
         FROM notebook_invites i JOIN notebooks n ON n.id = i.notebook_id
        WHERE i.token_hash = ?1 AND i.expires_at > ?3`,
    )
    .bind(hash, subject, now)
    .first<{ notebook_id: string; owner_subject: string; member: number }>();
  if (!found) return { ok: false, reason: "invalid" };
  if (found.owner_subject === subject || found.member) return { ok: true, notebookId: found.notebook_id };
  const taken = await db.prepare("DELETE FROM notebook_invites WHERE token_hash = ? AND expires_at > ? RETURNING notebook_id, label").bind(hash, now).first<{ notebook_id: string; label: string }>();
  if (!taken) return { ok: false, reason: "invalid" };
  const joined = await db
    .prepare(
      `INSERT INTO notebook_members (id, notebook_id, member_subject, label, joined_at)
       SELECT ?1, ?2, ?3, ?4, ?5
       WHERE EXISTS (SELECT 1 FROM notebooks WHERE id = ?2)
         AND (SELECT COUNT(*) FROM notebook_members WHERE notebook_id = ?2) < ?6
       ON CONFLICT (notebook_id, member_subject) DO NOTHING`,
    )
    .bind(uuidv7(now), taken.notebook_id, subject, taken.label, now, SHARING_LIMITS.members)
    .run();
  if (joined.meta.changes !== 1) {
    const already = await db.prepare("SELECT 1 FROM notebook_members WHERE notebook_id = ? AND member_subject = ?").bind(taken.notebook_id, subject).first();
    if (!already) return { ok: false, reason: "full" };
  }
  return { ok: true, notebookId: taken.notebook_id };
}

export async function deleteExpiredInvites(db: D1Database, now: number): Promise<void> {
  await db.prepare("DELETE FROM notebook_invites WHERE expires_at <= ?").bind(now).run();
}
