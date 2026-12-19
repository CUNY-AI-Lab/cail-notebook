// Read-only access to a persisted local store (`--persist` of eval:all) with node:sqlite, for the
// free, offline scripts: passage sampling, question checks and retrieval variants. Each notebook is
// one Durable Object SQLite file; it is found by the source IDs the harness state recorded for it.
// Never open a store while `wrangler dev` is writing to it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function readState(persist, statePath) {
  const path = statePath ?? join(persist, "eval-state.json");
  if (!existsSync(path)) throw new Error(`no harness state at ${path}`);
  return JSON.parse(readFileSync(path, "utf8"));
}

/** The Durable Object SQLite files of a persisted store. */
function objectFiles(persist) {
  const root = join(persist, "v3", "do");
  const dirs = readdirSync(root).filter((d) => d.endsWith("-NotebookStore"));
  return dirs.flatMap((d) => readdirSync(join(root, d)).filter((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite").map((f) => join(root, d, f)));
}

/**
 * Opens the store of one notebook of the harness state: { db, sources: [{ id, file, title, n, text,
 * passages: [{ seq, start, end, page_label, heading, text }] }] }, sources in the state's order.
 */
export function openNotebook(persist, state, name) {
  const entry = state.notebooks?.[name];
  if (!entry) throw new Error(`notebook ${name} is not in the harness state`);
  const wanted = Object.entries(entry.sources);
  for (const file of objectFiles(persist)) {
    const db = new DatabaseSync(file, { readOnly: true });
    let ids;
    try {
      ids = new Set(db.prepare("SELECT id FROM sources").all().map((r) => r.id));
    } catch {
      db.close();
      continue;
    }
    if (!wanted.length || !wanted.every(([, s]) => ids.has(s.id))) {
      db.close();
      continue;
    }
    const textOf = db.prepare("SELECT text FROM source_text WHERE source_id = ? ORDER BY chunk");
    const rowOf = db.prepare("SELECT id, n, title FROM sources WHERE id = ?");
    const passagesOf = db.prepare("SELECT seq, start_char, end_char, page_label, heading FROM passages WHERE source_id = ? ORDER BY seq");
    const sources = wanted.map(([fileName, s]) => {
      const row = rowOf.get(s.id);
      const text = textOf.all(s.id).map((r) => String(r.text)).join("");
      const passages = passagesOf.all(s.id).map((p) => ({ seq: p.seq, start: p.start_char, end: p.end_char, page_label: p.page_label, heading: p.heading, text: text.slice(p.start_char, p.end_char) }));
      return { id: s.id, file: fileName, title: row?.title ?? fileName, n: row?.n ?? s.n, text, passages };
    });
    return { db, file, sources };
  }
  throw new Error(`no stored object holds notebook ${name}'s sources`);
}
