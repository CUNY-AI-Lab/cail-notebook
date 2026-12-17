// D1 index of notebooks: listing, ownership, per-person limits, the retention clock. No source text.
import type { NotebookSummary } from "../../shared/types";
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
}

const summary = (row: Row): NotebookSummary => ({
  id: row.id,
  title: row.title,
  source_count: row.source_count,
  passage_count: row.passage_count,
  stored_bytes: row.stored_bytes,
  created_at: row.created_at,
  last_active_at: row.last_active_at,
  delete_after: row.delete_after,
});

export async function listNotebooks(db: D1Database, subject: string): Promise<NotebookSummary[]> {
  const { results } = await db.prepare("SELECT * FROM notebooks WHERE owner_subject = ? ORDER BY last_active_at DESC").bind(subject).all<Row>();
  return results.map(summary);
}

/** The caller's notebook, or null: another person's notebook is indistinguishable from none. */
export async function ownedNotebook(db: D1Database, subject: string, id: string): Promise<NotebookSummary | null> {
  const row = await db.prepare("SELECT * FROM notebooks WHERE id = ? AND owner_subject = ?").bind(id, subject).first<Row>();
  return row ? summary(row) : null;
}

export async function countNotebooks(db: D1Database, subject: string): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS c FROM notebooks WHERE owner_subject = ?").bind(subject).first<{ c: number }>();
  return row?.c ?? 0;
}

export async function storedBytes(db: D1Database, subject: string): Promise<number> {
  const row = await db.prepare("SELECT COALESCE(SUM(stored_bytes), 0) AS b FROM notebooks WHERE owner_subject = ?").bind(subject).first<{ b: number }>();
  return row?.b ?? 0;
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
  await db.prepare("DELETE FROM notebooks WHERE id = ? AND owner_subject = ?").bind(id, subject).run();
}

export async function expiredNotebooks(db: D1Database, now: number, limit = 100): Promise<Array<{ id: string; owner_subject: string }>> {
  const { results } = await db.prepare("SELECT id, owner_subject FROM notebooks WHERE delete_after < ? ORDER BY delete_after LIMIT ?").bind(now, limit).all<{ id: string; owner_subject: string }>();
  return results;
}
