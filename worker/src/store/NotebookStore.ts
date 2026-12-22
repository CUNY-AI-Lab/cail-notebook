// One SQLite Durable Object per notebook (plan section 2.3). Object name: "<subject>:<notebookId>",
// built only in store/address.ts. This class makes no network calls: the Worker embeds and calls
// models, and hands this object text, vectors and results.
import { DurableObject } from "cloudflare:workers";
import { EVIDENCE_BODY_MAX_BYTES, EVIDENCE_ROWS_PER_AUTHOR, EVIDENCE_ROWS_PER_SOURCE } from "../artifacts/evidence-limits";
import { TITLE_FROM } from "../crossref";
import type { AnswerCut, Artifact, ArtifactKind, Citation, FindHit, MatrixBody, FindResult, JobState, Message, Note, Section, SourceKind, SourceSummary, TextWindow, Thread } from "../../../shared/types";
import { OUTLINE_FROM_TOKENS, planSections, SECTION_INPUT_TOKENS } from "./sections";
import { estimateTokens, normalise, pageAt, splitPassages, type PageRange } from "../passages";
import { DIMENSIONS, ftsQuery, fuse, normalised, queryTerms, topRows } from "./search";
import { snippetFor } from "./find";
import { MIGRATIONS, SCHEMA_VERSION } from "./schema";
import { labelSeconds } from "../../../shared/transcribe";

/** Source text is stored in chunks: a SQLite row in a Durable Object holds at most 2 MB. */
const TEXT_CHUNK = 200_000;
/** A copy moves text this many characters at a time, and passages (with vectors) this many at a time. */
export const COPY_TEXT_CHARS = 500_000;
export const COPY_PASSAGES = 400;

/** One part of a source on its way into a copy. */
export interface CopyPart {
  n: number;
  part: number;
  parts: number;
  /** How many passages the original source has: the copy is ready only when it has them all. */
  passage_total: number;
  /** In the first part: the source's details and outline. */
  source: {
    kind: string;
    title: string;
    origin: string | null;
    language: string | null;
    page_count: number;
    char_count: number;
    token_estimate: number;
    pages: string;
    summary: string | null;
    topics: string;
    questions: string;
    authors: string;
    year: string | null;
    created_at: number;
    sections: Array<{ idx: number; title: string; from_seq: number; to_seq: number; summary: string | null }>;
  } | null;
  text: string | null;
  passages: Array<{ seq: number; start: number; end: number; page: string | null; heading: string | null; tokens: number; vector: Uint8Array | null }> | null;
}
/** Sources without a page map are shown in windows of this many characters. */
const VIRTUAL_PAGE = 20_000;
const EMBED_BATCH = 96;

export class StoreError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "StoreError";
  }
}

export interface NewSource {
  kind: SourceKind;
  title: string;
  origin: string | null;
  language: string | null;
  text: string;
  pages: PageRange[];
  /** Where the title came from (crossref.ts TITLE_FROM); 0 or absent: the person typed it. */
  title_auto?: number;
}

export interface StoreLimits {
  sources: number;
  passages: number;
  sourceChars: number;
}

export interface Hit {
  /** Citable passage ID, e.g. "S3.41". */
  id: string;
  source_id: string;
  source_n: number;
  source_title: string;
  seq: number;
  page: string | null;
  heading: string | null;
  /** The hit's passage plus one neighbour on each side, for context. */
  text: string;
  /** The same span as separate citable passages (the hit and its neighbours), in order. */
  passages: ContextPassage[];
}

/** What a source's study-aid evidence is stored under. */
export interface EvidenceKey {
  kind: string;
  model: string;
  prompt_version: number;
  /** A hash of the focus, or "" for none. */
  focus_hash: string;
  /** The language asked for, or "". */
  language: string;
}

export interface ContextPassage {
  id: string;
  source_n: number;
  page: string | null;
  text: string;
}

/** What a study aid drew on, kept beside its body. */
interface ArtifactMeta {
  sources_used: number[];
  sources_offered: number;
  sources_unused?: number[];
  focus: string | null;
  items_dropped?: number;
  evidence?: { candidates: number; dropped: number; moved: number };
}

export interface SourceForModel {
  id: string;
  n: number;
  title: string;
  language: string | null;
  summary: string | null;
  topics: string[];
  token_estimate: number;
  status: string;
  /** Sections in its outline (0 when it has none). */
  sections: number;
}

export interface Stats {
  source_count: number;
  passage_count: number;
  stored_bytes: number;
  /** The part of stored_bytes that is study-aid evidence. */
  evidence_bytes: number;
}

type Row = Record<string, SqlStorageValue>;

interface VectorCache {
  ids: Int32Array;
  sources: string[];
  matrix: Int8Array;
}

/** Who is asking for conversations: a hash of their subject, and whether they own the notebook. */
export interface ThreadViewer {
  author: string;
  owner: boolean;
}

/** How much of an outlined source's beginning its summary request shows, in characters. */
export const SUMMARY_BEGINNING_CHARS = 6_000;

export { EVIDENCE_BODY_MAX_BYTES, EVIDENCE_ROWS_PER_AUTHOR, EVIDENCE_ROWS_PER_SOURCE } from "../artifacts/evidence-limits";

export type AuthoredKind = "source" | "note" | "artifact";
const AUTHORED_TABLES: Record<AuthoredKind, string> = { source: "sources", note: "notes", artifact: "artifacts" };

/** Notes and study aids each person may keep: the owner, each member, and the notebook in all. */
export const ITEM_LIMITS = {
  note: { owner: 500, member: 100, total: 2_000 },
  artifact: { owner: 200, member: 40, total: 600 },
} as const;

const PASSAGE_ID = /^S(\d{1,4})\.(\d{1,6})$/u;

/**
 * Brings a store's schema up to `target` (the latest by default), one version per transaction.
 * Exported for the upgrade test, which builds an older version first.
 */
export function applyMigrations(storage: DurableObjectStorage, target = SCHEMA_VERSION): void {
  const sql = storage.sql;
  sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)");
  const row = sql.exec("SELECT value FROM meta WHERE key = 'schema_version'").toArray()[0];
  const version = row ? Number(row.value) : 0;
  for (let v = version; v < Math.min(target, SCHEMA_VERSION); v++) {
    storage.transactionSync(() => {
      for (const statement of MIGRATIONS[v] ?? []) sql.exec(statement);
      sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)", String(v + 1));
    });
  }
}

/** The title of a conversation nobody has asked anything in yet. */
export const NEW_THREAD = "New conversation";

/** The author column value for something the viewer creates: NULL for the owner's. */
const authorFor = (viewer: ThreadViewer) => (viewer.owner ? null : viewer.author);

/** Whether a row with this author is the viewer's own. */
const isMine = (author: SqlStorageValue, viewer: ThreadViewer | undefined) => (viewer ? (viewer.owner ? author === null : author === viewer.author) : false);

/** Notes and study aids a viewer may see: shared ones and their own. Parameters: author, owner flag. */
const VISIBLE = "(shared = 1 OR author = ? OR (author IS NULL AND ? = 1))";
const visibleArgs = (viewer: ThreadViewer) => [viewer.author, viewer.owner ? 1 : 0] as const;

export class NotebookStore extends DurableObject {
  private sql: SqlStorage;
  private vectors: VectorCache | null = null;
  private texts = new Map<string, string>();

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => this.migrate());
  }

  private migrate(): void {
    applyMigrations(this.ctx.storage);
  }

  private meta(key: string): string | null {
    const row = this.sql.exec("SELECT value FROM meta WHERE key = ?", key).toArray()[0];
    return row ? String(row.value) : null;
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", key, value);
  }

  /** Records the owner and the embedding model on first use. Idempotent. */
  async init(owner: string, embeddingModel: string): Promise<{ embedding_model: string }> {
    const existing = this.meta("owner_subject");
    if (existing && existing !== owner) throw new StoreError("not_found");
    if (!existing) this.setMeta("owner_subject", owner);
    if (!this.meta("embedding_model")) this.setMeta("embedding_model", embeddingModel);
    return { embedding_model: this.meta("embedding_model") ?? embeddingModel };
  }

  async embeddingModel(): Promise<string | null> {
    return this.meta("embedding_model");
  }

  async schemaVersion(): Promise<number> {
    return Number(this.meta("schema_version"));
  }

  async stats(): Promise<Stats> {
    // Stored bytes: the originals plus study-aid evidence (BUILD-PLAN-5 phase 1).
    const row = this.sql
      .exec("SELECT (SELECT COUNT(*) FROM sources) AS s, (SELECT COUNT(*) FROM passages) AS p, (SELECT COALESCE(SUM(original_bytes), 0) FROM sources) AS o, (SELECT COALESCE(SUM(bytes), 0) FROM evidence) AS e")
      .one();
    return { source_count: Number(row.s), passage_count: Number(row.p), stored_bytes: Number(row.o) + Number(row.e), evidence_bytes: Number(row.e) };
  }

  // ---- Sources ----

  async addSource(input: NewSource, limits: StoreLimits, viewer?: ThreadViewer): Promise<SourceSummary> {
    const { text, pages } = normalise(input.text, input.pages);
    if (!text) throw new StoreError("source_empty");
    if (text.length > limits.sourceChars) throw new StoreError("source_too_long");
    const stats = await this.stats();
    if (stats.source_count >= limits.sources) throw new StoreError("too_many_sources");
    const passages = splitPassages(text, pages, input.language ?? undefined);
    if (stats.passage_count + passages.length > limits.passages) throw new StoreError("too_many_passages");
    const id = crypto.randomUUID();
    const jobId = crypto.randomUUID();
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      const n = Number(this.meta("next_source_n") ?? "1");
      this.setMeta("next_source_n", String(n + 1));
      this.sql.exec(
        `INSERT INTO sources (id, n, kind, title, origin, language, page_count, char_count, token_estimate, status, status_detail, pages, included, topics, job_id, created_at, author, title_auto, file_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'indexing', NULL, ?, 1, '[]', ?, ?, ?, ?, ?)`,
        // A title made from the file name keeps that name: it can still fill authors and year last.
        id, n, input.kind, input.title, input.origin, input.language, pages.length, text.length, estimateTokens(text), JSON.stringify(pages), jobId, now, viewer ? authorFor(viewer) : null, input.title_auto ?? 0, input.title_auto === TITLE_FROM.fileName ? input.title : null,
      );
      for (let at = 0, chunk = 0; at < text.length; at += TEXT_CHUNK, chunk++) {
        this.sql.exec("INSERT INTO source_text (source_id, chunk, text) VALUES (?, ?, ?)", id, chunk, text.slice(at, at + TEXT_CHUNK));
      }
      for (const p of passages) {
        const passageId = Number(
          this.sql.exec(
            "INSERT INTO passages (source_id, seq, start_char, end_char, page_label, heading, token_estimate) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id",
            id, p.seq, p.start, p.end, p.page, p.heading, p.tokens,
          ).one().id,
        );
        this.sql.exec("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", passageId, text.slice(p.start, p.end));
      }
      this.sql.exec("INSERT INTO jobs (id, source_id, kind, cursor, total, state, updated_at) VALUES (?, ?, 'embed', 0, ?, 'embedding', ?)", jobId, id, passages.length, now);
    });
    this.texts.set(id, text);
    return this.summary(id, viewer);
  }

  private summaryRow(row: Row, viewer?: ThreadViewer): SourceSummary {
    const job = row.job_id ? this.jobRow(String(row.job_id)) : null;
    return {
      id: String(row.id),
      n: Number(row.n),
      kind: String(row.kind) as SourceKind,
      title: String(row.title),
      origin: row.origin === null ? null : String(row.origin),
      language: row.language === null ? null : String(row.language),
      page_count: Number(row.page_count),
      char_count: Number(row.char_count),
      token_estimate: Number(row.token_estimate),
      status: String(row.status) as SourceSummary["status"],
      status_detail: row.status_detail === null ? null : String(row.status_detail),
      included: Number(row.included) === 1,
      has_original: row.r2_key !== null,
      original_type: row.original_type === null ? null : String(row.original_type),
      summary: row.summary === null ? null : String(row.summary),
      topics: JSON.parse(String(row.topics ?? "[]")) as string[],
      questions: JSON.parse(String(row.questions ?? "[]")) as string[],
      authors: JSON.parse(String(row.authors ?? "[]")) as string[],
      year: row.year === null || row.year === undefined ? null : String(row.year),
      doi: row.doi === null || row.doi === undefined ? null : String(row.doi),
      section_count: Number(this.sql.exec("SELECT COUNT(*) AS c FROM sections WHERE source_id = ?", String(row.id)).one().c),
      job: job && job.state !== "done" ? job : null,
      created_at: Number(row.created_at),
      mine: isMine(row.author ?? null, viewer),
    };
  }

  /** One source as the viewer sees it (`mine` is false without a viewer). */
  private summary(id: string, viewer?: ThreadViewer): SourceSummary {
    const row = this.sql.exec("SELECT * FROM sources WHERE id = ?", id).toArray()[0];
    if (!row) throw new StoreError("source_not_found");
    return this.summaryRow(row, viewer);
  }

  async listSources(viewer?: ThreadViewer): Promise<SourceSummary[]> {
    return this.sql.exec("SELECT * FROM sources ORDER BY n").toArray().map((row) => this.summaryRow(row, viewer));
  }

  async getSource(id: string, viewer?: ThreadViewer): Promise<SourceSummary> {
    return this.summary(id, viewer);
  }

  async updateSource(id: string, patch: { title?: string; included?: boolean; authors?: string[]; year?: string | null }, viewer?: ThreadViewer): Promise<SourceSummary> {
    this.summary(id);
    // A title the person sets is theirs: no automatic title replaces it.
    if (patch.title !== undefined) this.sql.exec("UPDATE sources SET title = ?, title_auto = 0 WHERE id = ?", patch.title, id);
    if (patch.authors !== undefined) this.sql.exec("UPDATE sources SET authors = ? WHERE id = ?", JSON.stringify(patch.authors), id);
    if (patch.year !== undefined) this.sql.exec("UPDATE sources SET year = ? WHERE id = ?", patch.year, id);
    if (patch.included !== undefined) this.sql.exec("UPDATE sources SET included = ? WHERE id = ?", patch.included ? 1 : 0, id);
    return this.summary(id, viewer);
  }

  /**
   * What identifying a source starts from: where its title came from, its DOI, the file name its title
   * was made from, its first two pages' text (`head`, at most 8,000 characters) and, for a source of 40
   * pages or more, its first 12 pages (`front`, at most 24,000: a book's title and copyright pages), and
   * where a byline would be (`byline`: the first page, or `head` when the first page has under 200 characters).
   */
  async identity(id: string): Promise<{ title: string; title_auto: number; doi: string | null; head: string; front: string; byline: string; file_name: string | null; authors: string[]; year: string | null }> {
    const row = this.sql.exec("SELECT title, title_auto, doi, pages, file_name, authors, year FROM sources WHERE id = ?", id).toArray()[0];
    if (!row) throw new StoreError("source_not_found");
    const pages = JSON.parse(String(row.pages ?? "[]")) as PageRange[];
    const text = this.text(id);
    const end = Math.min(8_000, pages.length >= 2 ? (pages[1] as PageRange)[1] : 8_000);
    const head = text.slice(0, end);
    const front = pages.length >= 40 ? text.slice(0, Math.min(24_000, (pages[11] as PageRange)[1])) : head;
    const firstEnd = pages.length ? Math.min(8_000, (pages[0] as PageRange)[1]) : head.length;
    const byline = firstEnd >= 200 ? text.slice(0, firstEnd) : head;
    return {
      title: String(row.title),
      title_auto: Number(row.title_auto ?? 0),
      doi: row.doi === null ? null : String(row.doi),
      head,
      front,
      byline,
      file_name: row.file_name === null || row.file_name === undefined ? null : String(row.file_name),
      authors: JSON.parse(String(row.authors ?? "[]")) as string[],
      year: row.year === null || row.year === undefined ? null : String(row.year),
    };
  }

  /**
   * Records what identified a source. Its title changes only when the person has not set it and the
   * new title comes from a better step (crossref.ts TITLE_FROM), or from the same step when `stale`
   * (the current automatic title is not printed in the document); a DOI is kept once found; authors
   * and year fill only what is empty.
   */
  async identify(id: string, found: { title?: string | null; from: number; stale?: boolean; authors?: string[]; year?: string | null; doi?: string | null }, viewer?: ThreadViewer): Promise<SourceSummary> {
    const row = this.sql.exec("SELECT title_auto, doi FROM sources WHERE id = ?", id).toArray()[0];
    if (!row) throw new StoreError("source_not_found");
    const current = Number(row.title_auto ?? 0);
    this.ctx.storage.transactionSync(() => {
      if (found.title && current > 0 && (found.from > current || (found.stale === true && found.from === current))) this.sql.exec("UPDATE sources SET title = ?, title_auto = ? WHERE id = ?", found.title, found.from, id);
      if (found.doi && row.doi === null) this.sql.exec("UPDATE sources SET doi = ? WHERE id = ?", found.doi, id);
      if (found.authors?.length) this.sql.exec("UPDATE sources SET authors = ? WHERE id = ? AND authors = '[]'", JSON.stringify(found.authors), id);
      if (found.year) this.sql.exec("UPDATE sources SET year = ? WHERE id = ? AND year IS NULL", found.year, id);
    });
    return this.summary(id, viewer);
  }

  /** Records an original file stored in R2 for a source. */
  async setOriginal(id: string, r2Key: string, bytes: number, type: string, viewer?: ThreadViewer): Promise<SourceSummary> {
    this.summary(id);
    this.sql.exec("UPDATE sources SET r2_key = ?, original_bytes = ?, original_type = ? WHERE id = ?", r2Key, bytes, type, id);
    return this.summary(id, viewer);
  }

  async original(id: string): Promise<{ r2_key: string; type: string } | null> {
    const row = this.sql.exec("SELECT r2_key, original_type FROM sources WHERE id = ?", id).toArray()[0];
    if (!row) throw new StoreError("source_not_found");
    return row.r2_key === null ? null : { r2_key: String(row.r2_key), type: String(row.original_type) };
  }

  /** Removes a source's rows, FTS entries and vectors in one transaction. Returns its R2 key, if any. */
  async deleteSource(id: string): Promise<{ r2_key: string | null }> {
    const row = this.sql.exec("SELECT r2_key FROM sources WHERE id = ?", id).toArray()[0];
    if (!row) throw new StoreError("source_not_found");
    this.ctx.storage.transactionSync(() => {
      for (const passage of this.sql.exec("SELECT id FROM passages WHERE source_id = ?", id)) this.sql.exec("DELETE FROM passages_fts WHERE rowid = ?", passage.id);
      this.sql.exec("DELETE FROM passages WHERE source_id = ?", id);
      this.sql.exec("DELETE FROM source_text WHERE source_id = ?", id);
      this.sql.exec("DELETE FROM jobs WHERE source_id = ?", id);
      this.sql.exec("DELETE FROM sections WHERE source_id = ?", id);
      this.sql.exec("DELETE FROM evidence WHERE source_id = ?", id);
      this.sql.exec("DELETE FROM sources WHERE id = ?", id);
    });
    this.texts.delete(id);
    this.vectors = null;
    return { r2_key: row.r2_key === null ? null : String(row.r2_key) };
  }

  /** Marks a source as failed with a fixed code (never free text). */
  async failSource(id: string, code: string): Promise<SourceSummary> {
    this.summary(id);
    this.sql.exec("UPDATE sources SET status = 'failed', status_detail = ? WHERE id = ?", code, id);
    return this.summary(id);
  }

  private text(id: string): string {
    const cached = this.texts.get(id);
    if (cached !== undefined) return cached;
    const text = this.sql.exec("SELECT text FROM source_text WHERE source_id = ? ORDER BY chunk", id).toArray().map((row) => String(row.text)).join("");
    this.texts.set(id, text);
    return text;
  }

  private pages(id: string): PageRange[] {
    const row = this.sql.exec("SELECT pages FROM sources WHERE id = ?", id).toArray()[0];
    return row ? (JSON.parse(String(row.pages ?? "[]")) as PageRange[]) : [];
  }

  /** Page-ranged text and passage ranges for the viewer. `around` (a passage seq) picks the window. */
  async textWindow(id: string, request: { from?: number; to?: number; around?: number; at?: number }): Promise<TextWindow> {
    this.summary(id);
    const text = this.text(id);
    let pages = this.pages(id).map(([start, end, label]) => ({ start, end, label: label as string | null }));
    if (pages.length === 0) {
      pages = [];
      for (let at = 0; at < text.length || at === 0; at += VIRTUAL_PAGE) {
        pages.push({ start: at, end: Math.min(text.length, at + VIRTUAL_PAGE), label: null });
        if (text.length === 0) break;
      }
    }
    let from = Math.max(0, Math.min(pages.length - 1, request.from ?? 0));
    let to = Math.max(from, Math.min(pages.length - 1, request.to ?? from));
    if (request.around !== undefined) {
      const passage = this.sql.exec("SELECT start_char FROM passages WHERE source_id = ? AND seq = ?", id, request.around).toArray()[0];
      if (passage) {
        const start = Number(passage.start_char);
        let index = pages.findIndex((page) => start >= page.start && start < page.end);
        if (index < 0) index = Math.max(0, pages.findLastIndex((page) => page.start <= start));
        from = Math.max(0, index - 1);
        to = Math.min(pages.length - 1, index + 1);
      }
    }
    if (request.at !== undefined) {
      // A time in a transcript: the last section that starts at or before it.
      let index = -1;
      pages.forEach((page, i) => {
        const seconds = labelSeconds(page.label);
        if (seconds !== null && seconds <= (request.at as number)) index = i;
      });
      if (index < 0 && pages.some((page) => labelSeconds(page.label) !== null)) index = 0;
      if (index >= 0) {
        from = index;
        to = Math.min(pages.length - 1, index + 2);
      }
    }
    if (to - from > 9) to = from + 9;
    const startChar = pages[from]?.start ?? 0;
    const endChar = pages[to]?.end ?? text.length;
    const passages = this.sql
      .exec("SELECT seq, start_char, end_char FROM passages WHERE source_id = ? AND end_char > ? AND start_char < ? ORDER BY seq", id, startChar, endChar)
      .toArray()
      .map((row) => ({ seq: Number(row.seq), start: Number(row.start_char), end: Number(row.end_char) }));
    return {
      source_id: id,
      page_count: pages.length,
      from,
      to,
      pages: pages.slice(from, to + 1).map((page, i) => ({ index: from + i, ...page })),
      offset: startChar,
      text: text.slice(startChar, endChar),
      passages,
      ...(() => {
        const sections = this.sql.exec("SELECT idx, title, from_seq FROM sections WHERE source_id = ? ORDER BY idx", id).toArray();
        return sections.length ? { sections: sections.map((r) => ({ idx: Number(r.idx), title: String(r.title), from_seq: Number(r.from_seq) })) } : {};
      })(),
    };
  }

  // ---- Indexing jobs ----

  private jobRow(id: string): JobState | null {
    const row = this.sql.exec("SELECT * FROM jobs WHERE id = ?", id).toArray()[0];
    if (!row) return null;
    return { id: String(row.id), source_id: String(row.source_id), state: String(row.state) as JobState["state"], cursor: Number(row.cursor), total: Number(row.total) };
  }

  async job(id: string): Promise<JobState> {
    const job = this.jobRow(id);
    if (!job) throw new StoreError("job_not_found");
    return job;
  }

  /** The next passages to embed, or none when the job has moved past embedding. */
  async nextBatch(jobId: string): Promise<{ job: JobState; passages: Array<{ id: number; text: string }> }> {
    const job = await this.job(jobId);
    if (job.state !== "embedding") return { job, passages: [] };
    const text = this.text(job.source_id);
    const passages = this.sql
      .exec("SELECT id, start_char, end_char FROM passages WHERE source_id = ? AND embedded = 0 ORDER BY seq LIMIT ?", job.source_id, EMBED_BATCH)
      .toArray()
      .map((row) => ({ id: Number(row.id), text: text.slice(Number(row.start_char), Number(row.end_char)) }));
    if (passages.length === 0) {
      this.sql.exec("UPDATE jobs SET state = 'summarising', updated_at = ? WHERE id = ?", Date.now(), jobId);
      return { job: await this.job(jobId), passages: [] };
    }
    return { job, passages };
  }

  /**
   * Stores int8 vectors for passages. Idempotent: `cursor` must equal the job's cursor (a replay of
   * an earlier step is answered with the current state), and a passage already embedded is skipped.
   */
  async storeVectors(jobId: string, cursor: number, rows: Array<{ id: number; vector: Uint8Array }>): Promise<JobState> {
    const job = await this.job(jobId);
    if (job.state !== "embedding" || job.cursor !== cursor) return job;
    this.ctx.storage.transactionSync(() => {
      let written = 0;
      for (const row of rows) {
        if (row.vector.byteLength !== DIMENSIONS) throw new StoreError("vector_invalid");
        written += this.sql.exec("UPDATE passages SET vector = ?, embedded = 1 WHERE id = ? AND source_id = ? AND embedded = 0", row.vector, row.id, job.source_id).rowsWritten;
      }
      const embedded = Number(this.sql.exec("SELECT COUNT(*) AS c FROM passages WHERE source_id = ? AND embedded = 1", job.source_id).one().c);
      if (embedded >= job.total) this.afterEmbedding(jobId, job.source_id);
      else this.sql.exec("UPDATE jobs SET cursor = ?, updated_at = ? WHERE id = ?", embedded, Date.now(), jobId);
      if (written > 0) this.vectors = null;
    });
    return this.job(jobId);
  }

  /**
   * After embedding (or when a refresh starts): a long source gets an outline first, its sections
   * computed now with no summaries yet; a shorter one goes straight to the summary. Runs inside the
   * caller's transaction.
   */
  private afterEmbedding(jobId: string, sourceId: string): void {
    const tokens = Number(this.sql.exec("SELECT token_estimate FROM sources WHERE id = ?", sourceId).one().token_estimate);
    if (tokens <= OUTLINE_FROM_TOKENS) {
      this.sql.exec("UPDATE jobs SET cursor = total, state = 'summarising', updated_at = ? WHERE id = ?", Date.now(), jobId);
      return;
    }
    const rows = this.sql.exec("SELECT seq, heading, token_estimate FROM passages WHERE source_id = ? ORDER BY seq", sourceId).toArray();
    const plan = planSections(rows.map((r) => ({ seq: Number(r.seq), heading: r.heading === null ? null : String(r.heading), tokens: Number(r.token_estimate) })));
    this.sql.exec("DELETE FROM sections WHERE source_id = ?", sourceId);
    plan.forEach((section, idx) => this.sql.exec("INSERT INTO sections (source_id, idx, title, from_seq, to_seq, summary) VALUES (?, ?, ?, ?, ?, NULL)", sourceId, idx, section.title, section.from_seq, section.to_seq));
    this.sql.exec("UPDATE jobs SET cursor = 0, total = ?, state = 'outlining', updated_at = ? WHERE id = ?", plan.length, Date.now(), jobId);
  }

  /** The section the outlining step summarises next: its heading and its text, up to 6,000 tokens. */
  async sectionInput(jobId: string): Promise<{ title: string; heading: string; idx: number; text: string } | null> {
    const job = await this.job(jobId);
    if (job.state !== "outlining") return null;
    const section = this.sql.exec("SELECT idx, title, from_seq, to_seq FROM sections WHERE source_id = ? AND idx = ?", job.source_id, job.cursor).toArray()[0];
    if (!section) return null;
    const text = this.text(job.source_id);
    let used = 0;
    let start = -1;
    let end = 0;
    for (const row of this.sql.exec("SELECT start_char, end_char, token_estimate FROM passages WHERE source_id = ? AND seq BETWEEN ? AND ? ORDER BY seq", job.source_id, section.from_seq, section.to_seq)) {
      if (start < 0) start = Number(row.start_char);
      else if (used + Number(row.token_estimate) > SECTION_INPUT_TOKENS) break;
      used += Number(row.token_estimate);
      end = Number(row.end_char);
    }
    return { title: this.summary(job.source_id).title, heading: String(section.title), idx: Number(section.idx), text: text.slice(Math.max(0, start), end) };
  }

  /**
   * Stores one section's title and summary (either may be null: the heading stays, the summary stays
   * empty) and moves on; after the last section, the job goes to the summary step.
   */
  async storeSection(jobId: string, cursor: number, title: string | null, summary: string | null): Promise<JobState> {
    const job = await this.job(jobId);
    if (job.state !== "outlining" || job.cursor !== cursor) return job;
    this.ctx.storage.transactionSync(() => {
      if (title) this.sql.exec("UPDATE sections SET title = ? WHERE source_id = ? AND idx = ?", title, job.source_id, cursor);
      this.sql.exec("UPDATE sections SET summary = ? WHERE source_id = ? AND idx = ?", summary, job.source_id, cursor);
      const next = cursor + 1;
      this.sql.exec("UPDATE jobs SET cursor = ?, state = CASE WHEN ? >= total THEN 'summarising' ELSE state END, updated_at = ? WHERE id = ?", next, next, Date.now(), jobId);
    });
    return this.job(jobId);
  }

  /** A source's outline, in order (empty when it has none). */
  async sections(sourceId: string): Promise<Section[]> {
    return this.sql
      .exec("SELECT idx, title, from_seq, to_seq, summary FROM sections WHERE source_id = ? ORDER BY idx", sourceId)
      .toArray()
      .map((r) => ({ idx: Number(r.idx), title: String(r.title), from_seq: Number(r.from_seq), to_seq: Number(r.to_seq), summary: r.summary === null ? null : String(r.summary) }));
  }

  /** The outline of a source by its number, for the chat's `outline` tool (allowed sources only). */
  async outlineOf(n: number, sourceIds?: string[]): Promise<{ n: number; sections: Section[] } | null> {
    const row = this.sql.exec("SELECT id FROM sources WHERE n = ?", n).toArray()[0];
    if (!row) return null;
    const id = String(row.id);
    if (!this.allowedSources(sourceIds).has(id)) return null;
    return { n, sections: await this.sections(id) };
  }

  /**
   * What the summary step reads: for an outlined source, its section titles and summaries; otherwise
   * the first passages, up to a token budget.
   */
  async summaryInput(jobId: string, budgetTokens: number): Promise<{ title: string; text: string; outlined: boolean; beginning?: string }> {
    const job = await this.job(jobId);
    const source = this.summary(job.source_id);
    const outline = await this.sections(job.source_id);
    if (outline.some((s) => s.summary)) {
      // The outline, and the source's first pages too: the title, byline and copyright page are
      // where its authors and year are printed (BUILD-PLAN-5 phase 2).
      const beginning = this.text(job.source_id).slice(0, SUMMARY_BEGINNING_CHARS);
      const lines = outline.map((s) => `§${s.idx + 1} ${s.title}${s.summary ? `: ${s.summary}` : ""}`).join("\n");
      return { title: source.title, text: lines.slice(0, Math.max(0, budgetTokens * 4 - beginning.length)), outlined: true, beginning };
    }
    const text = this.text(job.source_id);
    let used = 0;
    let end = 0;
    for (const row of this.sql.exec("SELECT end_char, token_estimate FROM passages WHERE source_id = ? ORDER BY seq", job.source_id)) {
      if (used + Number(row.token_estimate) > budgetTokens) break;
      used += Number(row.token_estimate);
      end = Number(row.end_char);
    }
    return { title: source.title, text: text.slice(0, end || Math.min(text.length, budgetTokens * 4)), outlined: false };
  }

  /**
   * Writes a ready source's summary, topics and questions again: a job that starts at the summary
   * step, driven by the same step loop as indexing. The source stays ready and usable meanwhile.
   */
  async resummarise(sourceId: string, viewer?: ThreadViewer): Promise<SourceSummary> {
    const source = this.summary(sourceId, viewer);
    if (source.status !== "ready") throw new StoreError("source_not_ready");
    if (source.job) return source;
    const jobId = crypto.randomUUID();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT INTO jobs (id, source_id, kind, cursor, total, state, updated_at) VALUES (?, ?, 'summary', 0, 0, 'summarising', ?)", jobId, sourceId, Date.now());
      this.sql.exec("UPDATE sources SET job_id = ? WHERE id = ?", jobId, sourceId);
      // A long source is outlined (again) first.
      this.afterEmbedding(jobId, sourceId);
    });
    return this.summary(sourceId, viewer);
  }

  /** Ends a job: stores the summary, topics and questions (when the model gave them) and marks the source ready. */
  async finishJob(jobId: string, summary: string | null, topics: string[], questions: string[] = [], details?: { authors: string[]; year: string | null }): Promise<SourceSummary> {
    const job = await this.job(jobId);
    if (job.state === "done") return this.summary(job.source_id);
    this.ctx.storage.transactionSync(() => {
      // No summary (the model could not write one) keeps whatever the source had: nothing for a new
      // source, the earlier summary when refreshing.
      if (summary === null) this.sql.exec("UPDATE sources SET status = 'ready', status_detail = NULL WHERE id = ?", job.source_id);
      else
        this.sql.exec(
          "UPDATE sources SET summary = ?, topics = ?, questions = ?, status = 'ready', status_detail = NULL WHERE id = ?",
          summary,
          JSON.stringify(topics),
          JSON.stringify(questions),
          job.source_id,
        );
      // Bibliographic details the model found fill only what nobody has entered.
      if (details?.authors.length) this.sql.exec("UPDATE sources SET authors = ? WHERE id = ? AND authors = '[]'", JSON.stringify(details.authors), job.source_id);
      if (details?.year) this.sql.exec("UPDATE sources SET year = ? WHERE id = ? AND year IS NULL", details.year, job.source_id);
      this.sql.exec("UPDATE jobs SET state = 'done', updated_at = ? WHERE id = ?", Date.now(), jobId);
    });
    return this.summary(job.source_id);
  }

  // ---- Retrieval ----

  private loadVectors(): VectorCache {
    if (this.vectors) return this.vectors;
    const rows = this.sql.exec("SELECT id, source_id, vector FROM passages WHERE embedded = 1 ORDER BY id").toArray();
    const ids = new Int32Array(rows.length);
    const sources: string[] = [];
    const matrix = new Int8Array(rows.length * DIMENSIONS);
    rows.forEach((row, i) => {
      ids[i] = Number(row.id);
      sources.push(String(row.source_id));
      matrix.set(new Int8Array(row.vector as ArrayBuffer), i * DIMENSIONS);
    });
    this.vectors = { ids, sources, matrix };
    return this.vectors;
  }

  /**
   * The sources a request may use. Each person ticks their own sources: when a request names them,
   * exactly those (that exist and have not failed) are used, whatever the owner ticked; an empty list
   * means none. Without a list, the owner's ticks (`included`) apply.
   */
  private allowedSources(sourceIds?: string[]): Set<string> {
    if (sourceIds === undefined || sourceIds === null) return new Set(this.sql.exec("SELECT id FROM sources WHERE included = 1 AND status != 'failed'").toArray().map((row) => String(row.id)));
    const wanted = new Set(sourceIds);
    return new Set(this.sql.exec("SELECT id FROM sources WHERE status != 'failed'").toArray().map((row) => String(row.id)).filter((id) => wanted.has(id)));
  }

  /**
   * "Find in sources": exact words, no model. Every source that has not failed (or `sourceIds`),
   * whatever is ticked. Passages with all the words; when none has them all, passages with any.
   */
  async find(request: { query: string; sourceIds?: string[]; limit?: number }): Promise<FindResult> {
    const terms = queryTerms(request.query);
    if (!terms.length) return { hits: [], total: 0, matched: "all" };
    const limit = Math.max(1, Math.min(200, request.limit ?? 50));
    const scope = request.sourceIds ? JSON.stringify(request.sourceIds) : null;
    for (const matched of terms.length > 1 ? (["all", "any"] as const) : (["all"] as const)) {
      const rows = this.sql
        .exec(
          `SELECT p.source_id, p.seq, p.page_label, p.start_char, p.end_char, s.n, s.title FROM passages_fts f
             JOIN passages p ON p.id = f.rowid JOIN sources s ON s.id = p.source_id
           WHERE passages_fts MATCH ? AND s.status != 'failed' AND (? IS NULL OR s.id IN (SELECT value FROM json_each(?)))
           ORDER BY s.n, p.seq`,
          ftsQuery(request.query, 32, matched === "all" ? "AND" : "OR"),
          scope,
          scope,
        )
        .toArray();
      if (!rows.length && matched === "all" && terms.length > 1) continue;
      const hits: FindHit[] = rows.slice(0, limit).map((row) => {
        const text = this.text(String(row.source_id)).slice(Number(row.start_char), Number(row.end_char));
        return {
          source_id: String(row.source_id),
          source_n: Number(row.n),
          source_title: String(row.title),
          seq: Number(row.seq),
          page: row.page_label === null ? null : String(row.page_label),
          ...snippetFor(text, terms),
        };
      });
      return { hits, total: rows.length, matched };
    }
    return { hits: [], total: 0, matched: "any" };
  }

  /**
   * Hybrid search: int8 vector scan plus FTS5 BM25, fused by reciprocal rank. `debug` (the local
   * eval route only) also returns the two ranked lists of passage row IDs before fusion.
   */
  async search(request: { query: string; vector: number[] | null; sourceIds?: string[]; k?: number; debug?: boolean }): Promise<{ hits: Hit[]; vector_used: boolean; lists?: { vector: number[]; keyword: number[] } }> {
    const allowed = this.allowedSources(request.sourceIds);
    if (allowed.size === 0) return { hits: [], vector_used: false };
    const k = Math.max(1, Math.min(30, request.k ?? 12));
    const lists: number[][] = [];
    const debug = { vector: [] as number[], keyword: [] as number[] };
    let vectorUsed = false;
    if (request.vector && request.vector.length === DIMENSIONS) {
      const cache = this.loadVectors();
      const query = normalised(request.vector);
      const top = topRows(cache.matrix, DIMENSIONS, query, (row) => allowed.has(cache.sources[row] as string), 40);
      debug.vector = top.map(({ row }) => cache.ids[row] as number);
      lists.push(debug.vector);
      vectorUsed = true;
    }
    const match = ftsQuery(request.query);
    if (match) {
      const ids = this.sql
        .exec(
          "SELECT p.id AS id FROM passages_fts f JOIN passages p ON p.id = f.rowid WHERE passages_fts MATCH ? AND p.source_id IN (SELECT value FROM json_each(?)) ORDER BY f.rank LIMIT 40",
          match, JSON.stringify([...allowed]),
        )
        .toArray()
        .map((row) => Number(row.id));
      debug.keyword = ids;
      lists.push(ids);
    }
    const fused = fuse(lists);
    return { hits: this.hitsFor(fused, k), vector_used: vectorUsed, ...(request.debug ? { lists: debug } : {}) };
  }

  /** Turns ranked passage row IDs into hits, merging adjacent passages of one source. */
  private hitsFor(rankedIds: number[], k: number): Hit[] {
    const rows = new Map<number, Row>();
    for (const id of rankedIds) {
      const row = this.sql.exec("SELECT p.id, p.source_id, p.seq, p.page_label, p.heading, s.n, s.title FROM passages p JOIN sources s ON s.id = p.source_id WHERE p.id = ?", id).toArray()[0];
      if (row) rows.set(id, row);
    }
    const hits: Hit[] = [];
    const taken = new Map<string, Array<{ from: number; to: number }>>();
    for (const id of rankedIds) {
      if (hits.length >= k) break;
      const row = rows.get(id);
      if (!row) continue;
      const sourceId = String(row.source_id);
      const seq = Number(row.seq);
      const spans = taken.get(sourceId) ?? [];
      // A passage next to (or inside the context of) one already returned adds nothing new.
      if (spans.some((span) => seq >= span.from - 1 && seq <= span.to + 1)) continue;
      spans.push({ from: seq - 1, to: seq + 1 });
      taken.set(sourceId, spans);
      const text = this.text(sourceId);
      const span = this.sql
        .exec("SELECT seq, start_char, end_char, page_label FROM passages WHERE source_id = ? AND seq BETWEEN ? AND ? ORDER BY seq", sourceId, seq - 1, seq + 1)
        .toArray();
      const around = { a: Number(span[0]?.start_char ?? 0), b: Number(span.at(-1)?.end_char ?? 0) };
      const n = Number(row.n);
      hits.push({
        id: `S${Number(row.n)}.${seq}`,
        source_id: sourceId,
        source_n: Number(row.n),
        source_title: String(row.title),
        seq,
        page: row.page_label === null ? null : String(row.page_label),
        heading: row.heading === null ? null : String(row.heading),
        text: text.slice(around.a, around.b).trim(),
        passages: span.map((p) => ({ id: `S${n}.${Number(p.seq)}`, source_n: n, page: p.page_label === null ? null : String(p.page_label), text: text.slice(Number(p.start_char), Number(p.end_char)).trim() })),
      });
    }
    return hits;
  }

  /** Up to 30 consecutive passages of one source, by its number, if the request may use that source. */
  async readPassages(sourceN: number, fromSeq: number, toSeq: number, sourceIds?: string[]): Promise<ContextPassage[]> {
    const source = this.sql.exec("SELECT id FROM sources WHERE n = ?", sourceN).toArray()[0];
    if (!source || !this.allowedSources(sourceIds).has(String(source.id))) return [];
    const id = String(source.id);
    const from = Math.max(1, Math.floor(fromSeq));
    const to = Math.min(from + 29, Math.max(from, Math.floor(toSeq)));
    const text = this.text(id);
    return this.sql
      .exec("SELECT seq, start_char, end_char, page_label FROM passages WHERE source_id = ? AND seq BETWEEN ? AND ? ORDER BY seq", id, from, to)
      .toArray()
      .map((row) => ({ id: `S${sourceN}.${Number(row.seq)}`, source_n: sourceN, page: row.page_label === null ? null : String(row.page_label), text: text.slice(Number(row.start_char), Number(row.end_char)).trim() }));
  }

  /** The text of specific passages by ID (only from sources the request may use), in the order asked. */
  async passagesByIds(ids: string[], sourceIds?: string[]): Promise<ContextPassage[]> {
    const out: ContextPassage[] = [];
    for (const id of ids.slice(0, 60)) {
      const match = PASSAGE_ID.exec(id);
      if (!match) continue;
      const [passage] = await this.readPassages(Number(match[1]), Number(match[2]), Number(match[2]), sourceIds);
      if (passage) out.push(passage);
    }
    return out;
  }

  /** Sources offered to the model: included ones (optionally only those asked for), not failed. */
  async sourcesForModel(sourceIds?: string[]): Promise<SourceForModel[]> {
    const allowed = this.allowedSources(sourceIds);
    return this.sql
      .exec("SELECT id, n, title, language, summary, topics, token_estimate, status, (SELECT COUNT(*) FROM sections x WHERE x.source_id = sources.id) AS sections FROM sources ORDER BY n")
      .toArray()
      .filter((row) => allowed.has(String(row.id)))
      .map((row) => ({
        id: String(row.id),
        n: Number(row.n),
        title: String(row.title),
        language: row.language === null ? null : String(row.language),
        summary: row.summary === null ? null : String(row.summary),
        topics: JSON.parse(String(row.topics ?? "[]")) as string[],
        token_estimate: Number(row.token_estimate),
        status: String(row.status),
        sections: Number(row.sections),
      }));
  }

  /** Every passage of the given sources, in order (whole-context mode). */
  /**
   * For a study aid over an outlined source: the best passage of each section for any of the query
   * vectors (the section's first passage when there are no vectors), in section order.
   */
  async sectionPicks(sourceId: string, vectors: Array<number[] | null>): Promise<Array<{ section: number; passage: ContextPassage }>> {
    const source = this.sql.exec("SELECT n FROM sources WHERE id = ?", sourceId).toArray()[0];
    if (!source) return [];
    const outline = await this.sections(sourceId);
    if (!outline.length) return [];
    const seqOf = new Map<number, number>();
    for (const row of this.sql.exec("SELECT id, seq FROM passages WHERE source_id = ?", sourceId)) seqOf.set(Number(row.id), Number(row.seq));
    const cache = this.loadVectors();
    const queries = vectors.filter((v): v is number[] => Array.isArray(v) && v.length === DIMENSIONS).map((v) => normalised(v));
    const text = this.text(sourceId);
    const out: Array<{ section: number; passage: ContextPassage }> = [];
    for (const section of outline) {
      let bestSeq = section.from_seq;
      let bestScore = -Infinity;
      for (const query of queries) {
        const [top] = topRows(cache.matrix, DIMENSIONS, query, (row) => {
          const seq = seqOf.get(cache.ids[row] as number);
          return seq !== undefined && seq >= section.from_seq && seq <= section.to_seq;
        }, 1);
        if (top && top.score > bestScore) {
          bestScore = top.score;
          bestSeq = seqOf.get(cache.ids[top.row] as number) ?? bestSeq;
        }
      }
      const row = this.sql.exec("SELECT seq, start_char, end_char, page_label FROM passages WHERE source_id = ? AND seq = ?", sourceId, bestSeq).toArray()[0];
      if (!row) continue;
      out.push({ section: section.idx, passage: { id: `S${Number(source.n)}.${Number(row.seq)}`, source_n: Number(source.n), page: row.page_label === null ? null : String(row.page_label), text: text.slice(Number(row.start_char), Number(row.end_char)).trim() } });
    }
    return out;
  }

  async allPassages(sourceIds: string[]): Promise<ContextPassage[]> {
    const result: ContextPassage[] = [];
    for (const id of sourceIds) {
      const source = this.sql.exec("SELECT n FROM sources WHERE id = ?", id).toArray()[0];
      if (!source) continue;
      const text = this.text(id);
      for (const row of this.sql.exec("SELECT seq, start_char, end_char, page_label FROM passages WHERE source_id = ? ORDER BY seq", id)) {
        result.push({ id: `S${Number(source.n)}.${Number(row.seq)}`, source_n: Number(source.n), page: row.page_label === null ? null : String(row.page_label), text: text.slice(Number(row.start_char), Number(row.end_char)).trim() });
      }
    }
    return result;
  }

  // ---- Study-aid evidence (BUILD-PLAN-4 phase 3) ----

  /** A source's stored evidence for one kind, model, prompt version, focus and language, or null. A hit marks the row used. */
  async evidence(sourceId: string, key: EvidenceKey): Promise<string | null> {
    const where = "source_id = ? AND kind = ? AND model = ? AND prompt_version = ? AND focus_hash = ? AND language = ?";
    const args = [sourceId, key.kind, key.model, key.prompt_version, key.focus_hash, key.language] as const;
    const row = this.sql.exec(`SELECT body FROM evidence WHERE ${where}`, ...args).toArray()[0];
    if (!row) return null;
    this.sql.exec(`UPDATE evidence SET used_at = ? WHERE ${where}`, Date.now(), ...args);
    return String(row.body);
  }

  /** Which of these sources already have evidence for the key. */
  async evidenceCached(sourceIds: string[], key: EvidenceKey): Promise<string[]> {
    return sourceIds.filter(
      (id) => this.sql.exec("SELECT 1 FROM evidence WHERE source_id = ? AND kind = ? AND model = ? AND prompt_version = ? AND focus_hash = ? AND language = ?", id, key.kind, key.model, key.prompt_version, key.focus_hash, key.language).toArray().length > 0,
    );
  }

  /**
   * Stores a source's evidence (replacing any for the same key) and returns whether it stored it (a
   * source deleted meanwhile stores nothing). A row made for a focus belongs to whoever asked, so it
   * leaves with a member; a row with no focus is shared and belongs to no one. In the same
   * transaction, the source's rows of older prompt versions go (they can never be read again). Shared
   * rows are capped at EVIDENCE_ROWS_PER_SOURCE and each member's at EVIDENCE_ROWS_PER_AUTHOR, the
   * least recently used of the same group going first: a member's asking evicts only their own rows.
   * A body over EVIDENCE_BODY_MAX_BYTES is not stored (false), never cut.
   */
  async putEvidence(sourceId: string, key: EvidenceKey, body: string, viewer: ThreadViewer): Promise<boolean> {
    let stored = false;
    this.ctx.storage.transactionSync(() => {
      if (!this.sql.exec("SELECT 1 FROM sources WHERE id = ?", sourceId).toArray().length) return;
      const now = Date.now();
      const author = key.focus_hash ? authorFor(viewer) : null;
      const bytes = new TextEncoder().encode(body).length;
      if (bytes > EVIDENCE_BODY_MAX_BYTES) return;
      this.sql.exec(
        "INSERT OR REPLACE INTO evidence (source_id, kind, model, prompt_version, focus_hash, language, body, created_at, author, bytes, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        sourceId, key.kind, key.model, key.prompt_version, key.focus_hash, key.language, body, now, author, bytes, now,
      );
      this.sql.exec("DELETE FROM evidence WHERE source_id = ? AND prompt_version < ?", sourceId, key.prompt_version);
      if (author === null)
        this.sql.exec(
          "DELETE FROM evidence WHERE rowid IN (SELECT rowid FROM evidence WHERE source_id = ? AND author IS NULL ORDER BY used_at DESC, rowid DESC LIMIT -1 OFFSET ?)",
          sourceId, EVIDENCE_ROWS_PER_SOURCE,
        );
      else
        this.sql.exec(
          "DELETE FROM evidence WHERE rowid IN (SELECT rowid FROM evidence WHERE source_id = ? AND author = ? ORDER BY used_at DESC, rowid DESC LIMIT -1 OFFSET ?)",
          sourceId, author, EVIDENCE_ROWS_PER_AUTHOR,
        );
      stored = true;
    });
    return stored;
  }

  /**
   * Frees at least `bytes` of evidence if the notebook holds that much, least recently used first:
   * members' focused rows before shared ones, and only members' when `membersOnly`. Evidence is a
   * cache, so an upload never waits on it (the original-upload route calls this when it lacks room).
   * Returns the bytes freed.
   */
  async trimEvidence(bytes: number, membersOnly: boolean): Promise<number> {
    let freed = 0;
    this.ctx.storage.transactionSync(() => {
      const rows = this.sql
        .exec(`SELECT rowid AS r, bytes FROM evidence ${membersOnly ? "WHERE author IS NOT NULL " : ""}ORDER BY (author IS NULL), used_at, rowid`)
        .toArray();
      const gone: number[] = [];
      for (const row of rows) {
        if (freed >= bytes) break;
        gone.push(Number(row.r));
        freed += Number(row.bytes);
      }
      for (let i = 0; i < gone.length; i += 100) {
        const part = gone.slice(i, i + 100);
        this.sql.exec(`DELETE FROM evidence WHERE rowid IN (${part.map(() => "?").join(",")})`, ...part);
      }
    });
    return freed;
  }

  /** Passages of one source by sequence number, in order (for checking a quote near the cited passage). */
  async passagesOf(sourceId: string, seqs: number[]): Promise<ContextPassage[]> {
    const source = this.sql.exec("SELECT n FROM sources WHERE id = ?", sourceId).toArray()[0];
    if (!source || !seqs.length) return [];
    const text = this.text(sourceId);
    const out: ContextPassage[] = [];
    for (const seq of [...new Set(seqs)].sort((a, b) => a - b).slice(0, 200)) {
      const row = this.sql.exec("SELECT seq, start_char, end_char, page_label FROM passages WHERE source_id = ? AND seq = ?", sourceId, seq).toArray()[0];
      if (row) out.push({ id: `S${Number(source.n)}.${Number(row.seq)}`, source_n: Number(source.n), page: row.page_label === null ? null : String(row.page_label), text: text.slice(Number(row.start_char), Number(row.end_char)).trim() });
    }
    return out;
  }

  /** Resolves passage IDs ("S3.41") to citation details; unknown IDs are left out. */
  async resolvePassages(ids: string[]): Promise<Array<Omit<Citation, "marker">>> {
    const result: Array<Omit<Citation, "marker">> = [];
    for (const id of ids.slice(0, 2000)) {
      const match = PASSAGE_ID.exec(id);
      if (!match) continue;
      const row = this.sql
        .exec("SELECT s.id AS source_id, s.n, s.title, p.seq, p.page_label FROM passages p JOIN sources s ON s.id = p.source_id WHERE s.n = ? AND p.seq = ?", Number(match[1]), Number(match[2]))
        .toArray()[0];
      if (!row) continue;
      result.push({ id, source_id: String(row.source_id), source_n: Number(row.n), source_title: String(row.title), page: row.page_label === null ? null : String(row.page_label), seq: Number(row.seq) });
    }
    return result;
  }

  // ---- Authorship (sharing) ----

  /** Records who added a source, note or output. Called right after it is created. */
  async markAuthor(kind: AuthoredKind, id: string, author: string): Promise<void> {
    this.sql.exec(`UPDATE ${AUTHORED_TABLES[kind]} SET author = ? WHERE id = ?`, author, id);
  }

  /** Who added it: a subject hash, null for the owner's, or undefined when there is no such item. */
  async authorOf(kind: AuthoredKind, id: string): Promise<string | null | undefined> {
    const row = this.sql.exec(`SELECT author FROM ${AUTHORED_TABLES[kind]} WHERE id = ?`, id).toArray()[0];
    if (!row) return undefined;
    return row.author === null ? null : String(row.author);
  }

  // ---- Threads and messages ----

  /**
   * The conversations one person can see: their own, plus, for the owner, those from before
   * sharing (author NULL). Conversations are private to the person who started them.
   */
  async listThreads(viewer: ThreadViewer): Promise<Thread[]> {
    return this.sql
      .exec("SELECT id, title, created_at FROM threads WHERE author = ? OR (author IS NULL AND ? = 1) ORDER BY created_at DESC", viewer.author, viewer.owner ? 1 : 0)
      .toArray()
      .map((row) => ({ id: String(row.id), title: String(row.title), created_at: Number(row.created_at) }));
  }

  async createThread(title: string, viewer: ThreadViewer): Promise<Thread> {
    const thread = { id: crypto.randomUUID(), title, created_at: Date.now() };
    this.sql.exec("INSERT INTO threads (id, title, created_at, author) VALUES (?, ?, ?, ?)", thread.id, thread.title, thread.created_at, viewer.author);
    return thread;
  }

  /** True only when the conversation exists and is the viewer's: someone else's is "not found". */
  async hasThread(id: string, viewer: ThreadViewer): Promise<boolean> {
    return this.sql.exec("SELECT 1 FROM threads WHERE id = ? AND (author = ? OR (author IS NULL AND ? = 1))", id, viewer.author, viewer.owner ? 1 : 0).toArray().length > 0;
  }

  async renameThread(id: string, title: string): Promise<Thread> {
    const row = this.sql.exec("UPDATE threads SET title = ? WHERE id = ? RETURNING id, title, created_at", title, id).toArray()[0];
    if (!row) throw new StoreError("not_found");
    return { id: String(row.id), title: String(row.title), created_at: Number(row.created_at) };
  }

  /** Names a conversation after its first question, unless the person has already named it. */
  async nameThread(id: string, title: string): Promise<void> {
    this.sql.exec("UPDATE threads SET title = ? WHERE id = ? AND title = ?", title, id, NEW_THREAD);
  }

  async deleteThread(id: string): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM messages WHERE thread_id = ?", id);
      this.sql.exec("DELETE FROM threads WHERE id = ?", id);
    });
  }

  private messageRow(row: Row): Message {
    return {
      id: String(row.id),
      thread_id: String(row.thread_id),
      role: String(row.role) as Message["role"],
      content: String(row.content),
      citations: JSON.parse(String(row.citations ?? "[]")) as Citation[],
      model: row.model === null ? null : String(row.model),
      sources_used: row.sources_used === null ? null : String(row.sources_used),
      cut: row.cut === null ? null : (String(row.cut) as AnswerCut),
      created_at: Number(row.created_at),
    };
  }

  async messages(threadId: string, limit = 500): Promise<Message[]> {
    return this.sql
      .exec("SELECT * FROM (SELECT *, rowid AS rid FROM messages WHERE thread_id = ? ORDER BY created_at DESC, rid DESC LIMIT ?) ORDER BY created_at, rid", threadId, limit)
      .toArray()
      .map((row) => this.messageRow(row));
  }

  async addMessage(message: Omit<Message, "id" | "created_at">): Promise<Message> {
    const row: Message = { ...message, id: crypto.randomUUID(), created_at: Date.now() };
    this.sql.exec(
      "INSERT INTO messages (id, thread_id, role, content, citations, model, sources_used, cut, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      row.id, row.thread_id, row.role, row.content, JSON.stringify(row.citations), row.model, row.sources_used, row.cut ?? null, row.created_at,
    );
    return row;
  }

  // ---- Notes ----

  private noteRow(row: Row, viewer: ThreadViewer): Note {
    return { id: String(row.id), title: String(row.title), body: String(row.body), updated_at: Number(row.updated_at), mine: isMine(row.author ?? null, viewer), shared: Number(row.shared) === 1 };
  }

  /** The notes this viewer may see: shared ones and their own. */
  async listNotes(viewer: ThreadViewer): Promise<Note[]> {
    return this.sql
      .exec(`SELECT id, title, body, updated_at, author, shared FROM notes WHERE ${VISIBLE} ORDER BY updated_at DESC`, ...visibleArgs(viewer))
      .toArray()
      .map((row) => this.noteRow(row, viewer));
  }

  /**
   * Writes a note. A new one is the viewer's: shown to everyone when the owner writes it, private
   * when a member does. The route checks that the viewer may change an existing one.
   */
  async saveNote(note: { id?: string; title: string; body: string }, viewer: ThreadViewer): Promise<Note> {
    const updatedAt = Date.now();
    if (note.id) {
      const written = this.sql.exec("UPDATE notes SET title = ?, body = ?, updated_at = ? WHERE id = ?", note.title, note.body, updatedAt, note.id).rowsWritten;
      if (written === 0) throw new StoreError("note_not_found");
      return this.noteRow(this.sql.exec("SELECT * FROM notes WHERE id = ?", note.id).one(), viewer);
    }
    this.checkItemLimit("note", viewer);
    const id = crypto.randomUUID();
    this.sql.exec("INSERT INTO notes (id, title, body, updated_at, author, shared) VALUES (?, ?, ?, ?, ?, ?)", id, note.title, note.body, updatedAt, authorFor(viewer), viewer.owner ? 1 : 0);
    return this.noteRow(this.sql.exec("SELECT * FROM notes WHERE id = ?", id).one(), viewer);
  }

  async deleteNote(id: string): Promise<boolean> {
    return this.sql.exec("DELETE FROM notes WHERE id = ?", id).rowsWritten > 0;
  }

  // ---- Notes and study aids: who may see and change them ----

  /**
   * Limits are per person, so one member cannot fill the notebook for everyone: the owner keeps their
   * own allowance whatever members make, each member has a smaller one, and members together have a
   * ceiling (the notebook's total less the owner's share), which keeps storage bounded.
   */
  private checkItemLimit(kind: "note" | "artifact", viewer: ThreadViewer): void {
    const table = AUTHORED_TABLES[kind];
    const limit = ITEM_LIMITS[kind];
    const count = (where: string, ...args: SqlStorageValue[]) => Number(this.sql.exec(`SELECT COUNT(*) AS c FROM ${table} WHERE ${where}`, ...args).one().c);
    if (viewer.owner) {
      if (count("author IS NULL") >= limit.owner) throw new StoreError(kind === "note" ? "too_many_notes" : "too_many_artifacts");
      return;
    }
    if (count("author = ?", viewer.author) >= limit.member) throw new StoreError(kind === "note" ? "member_notes_limit" : "member_artifacts_limit");
    if (count("author IS NOT NULL") >= limit.total - limit.owner) throw new StoreError(kind === "note" ? "members_notes_full" : "members_artifacts_full");
  }

  /** How many private notes and study aids members have made: the owner sees the count, never the content. */
  async memberPrivateItems(): Promise<{ notes: number; artifacts: number }> {
    const count = (table: string) => Number(this.sql.exec(`SELECT COUNT(*) AS c FROM ${table} WHERE author IS NOT NULL AND shared = 0`).one().c);
    return { notes: count("notes"), artifacts: count("artifacts") };
  }

  /**
   * The owner clears members' private notes and study aids (what members showed to everyone stays),
   * and the evidence members' focused study aids were made from.
   */
  async deleteMemberPrivateItems(): Promise<{ notes: number; artifacts: number; evidence: number }> {
    let counts = { notes: 0, artifacts: 0, evidence: 0 };
    this.ctx.storage.transactionSync(() => {
      counts = {
        notes: this.sql.exec("DELETE FROM notes WHERE author IS NOT NULL AND shared = 0").rowsWritten,
        artifacts: this.sql.exec("DELETE FROM artifacts WHERE author IS NOT NULL AND shared = 0").rowsWritten,
        evidence: this.sql.exec("DELETE FROM evidence WHERE author IS NOT NULL").rowsWritten,
      };
    });
    return counts;
  }

  /** How a note or study aid stands for this viewer; undefined when it does not exist or is hidden from them. */
  async itemAccess(kind: "note" | "artifact", id: string, viewer: ThreadViewer): Promise<{ mine: boolean; shared: boolean } | undefined> {
    const row = this.sql.exec(`SELECT author, shared FROM ${AUTHORED_TABLES[kind]} WHERE id = ? AND ${VISIBLE}`, id, ...visibleArgs(viewer)).toArray()[0];
    if (!row) return undefined;
    return { mine: isMine(row.author ?? null, viewer), shared: Number(row.shared) === 1 };
  }

  /** Shows a note or study aid to everyone with access, or makes it private to its author again. */
  async setShared(kind: "note" | "artifact", id: string, shared: boolean): Promise<void> {
    this.sql.exec(`UPDATE ${AUTHORED_TABLES[kind]} SET shared = ? WHERE id = ?`, shared ? 1 : 0, id);
  }

  async getNote(id: string, viewer: ThreadViewer): Promise<Note> {
    const row = this.sql.exec("SELECT * FROM notes WHERE id = ?", id).toArray()[0];
    if (!row) throw new StoreError("note_not_found");
    return this.noteRow(row, viewer);
  }

  async getArtifact(id: string, viewer: ThreadViewer): Promise<Artifact> {
    const row = this.sql.exec("SELECT * FROM artifacts WHERE id = ?", id).toArray()[0];
    if (!row) throw new StoreError("artifact_not_found");
    return this.artifactRow(row, viewer);
  }

  /**
   * What a member leaves behind when they leave: their private notes, private study aids, their
   * conversations and the evidence made for their focus go; what they showed to everyone, and the
   * sources they added, stay.
   */
  async deleteAuthored(author: string): Promise<{ notes: number; artifacts: number; threads: number; evidence: number }> {
    let counts = { notes: 0, artifacts: 0, threads: 0, evidence: 0 };
    this.ctx.storage.transactionSync(() => {
      const notes = this.sql.exec("DELETE FROM notes WHERE author = ? AND shared = 0", author).rowsWritten;
      const artifacts = this.sql.exec("DELETE FROM artifacts WHERE author = ? AND shared = 0", author).rowsWritten;
      this.sql.exec("DELETE FROM messages WHERE thread_id IN (SELECT id FROM threads WHERE author = ?)", author);
      const threads = this.sql.exec("DELETE FROM threads WHERE author = ?", author).rowsWritten;
      const evidence = this.sql.exec("DELETE FROM evidence WHERE author = ?", author).rowsWritten;
      counts = { notes, artifacts, threads, evidence };
    });
    return counts;
  }

  // ---- Studio outputs ----

  private artifactRow(row: Row, viewer: ThreadViewer): Artifact {
    // `_meta` (what it drew on, and the focus) rides in the stored JSON, so it needed no migration.
    const stored = JSON.parse(String(row.body)) as { body: unknown; citations: Citation[]; mode: Artifact["mode"]; _meta?: ArtifactMeta };
    const meta = stored._meta;
    return {
      id: String(row.id),
      kind: String(row.kind) as ArtifactKind,
      title: String(row.title),
      body: stored.body,
      citations: stored.citations,
      mode: stored.mode,
      model: row.model === null ? null : String(row.model),
      created_at: Number(row.created_at),
      mine: isMine(row.author ?? null, viewer),
      shared: Number(row.shared) === 1,
      ...(meta ? { sources_used: meta.sources_used, sources_offered: meta.sources_offered, sources_unused: meta.sources_unused ?? [], focus: meta.focus, ...(meta.items_dropped ? { items_dropped: meta.items_dropped } : {}), ...(meta.evidence ? { evidence: meta.evidence } : {}) } : {}),
    };
  }

  /** The study aids this viewer may see: shared ones and their own. */
  async listArtifacts(viewer: ThreadViewer): Promise<Artifact[]> {
    return this.sql.exec(`SELECT * FROM artifacts WHERE ${VISIBLE} ORDER BY created_at DESC`, ...visibleArgs(viewer)).toArray().map((row) => this.artifactRow(row, viewer));
  }

  /** Saves a study aid as the viewer's: shown to everyone when the owner made it, private when a member did. */
  async addArtifact(artifact: Omit<Artifact, "id" | "created_at" | "mine" | "shared">, viewer: ThreadViewer): Promise<Artifact> {
    const id = crypto.randomUUID();
    this.checkItemLimit("artifact", viewer);
    this.sql.exec(
      "INSERT INTO artifacts (id, kind, title, body, model, created_at, author, shared) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id, artifact.kind, artifact.title,
      JSON.stringify({
        body: artifact.body,
        citations: artifact.citations,
        mode: artifact.mode,
        ...(artifact.sources_used ? { _meta: { sources_used: artifact.sources_used, sources_offered: artifact.sources_offered ?? 0, sources_unused: artifact.sources_unused ?? [], focus: artifact.focus ?? null, ...(artifact.items_dropped ? { items_dropped: artifact.items_dropped } : {}), ...(artifact.evidence ? { evidence: artifact.evidence } : {}) } satisfies ArtifactMeta } : {}),
      }),
      artifact.model, Date.now(), authorFor(viewer), viewer.owner ? 1 : 0,
    );
    return this.artifactRow(this.sql.exec("SELECT * FROM artifacts WHERE id = ?", id).one(), viewer);
  }

  async deleteArtifact(id: string): Promise<boolean> {
    return this.sql.exec("DELETE FROM artifacts WHERE id = ?", id).rowsWritten > 0;
  }

  /**
   * Adds or replaces one source's row of a table (phase 9), numbering its citations after the
   * table's highest marker (a passage already cited keeps its number), and takes the source off
   * the list still to do. Runs in one step, so rows made at once cannot take the same numbers.
   */
  async appendMatrixRow(id: string, viewer: ThreadViewer, sourceId: string, row: { status: "ok" | "failed"; cells: Array<{ text: string; targets: Array<Omit<Citation, "marker">> }> }): Promise<Artifact> {
    const found = this.sql.exec("SELECT * FROM artifacts WHERE id = ? AND kind = 'matrix'", id).toArray()[0];
    if (!found) throw new StoreError("artifact_not_found");
    const stored = JSON.parse(String(found.body)) as { body: MatrixBody; citations: Citation[]; mode: Artifact["mode"] };
    const table = stored.body;
    const known = table.pending.includes(sourceId) || table.rows.some((r) => r.source_id === sourceId);
    if (!known) throw new StoreError("source_not_found");
    const n = this.sql.exec("SELECT n FROM sources WHERE id = ?", sourceId).toArray()[0];
    const byId = new Map(stored.citations.map((c) => [c.id, c.marker]));
    let next = stored.citations.reduce((m, c) => Math.max(m, c.marker), 0);
    const cells = row.cells.map((cell) => ({
      text: cell.text,
      citations: cell.targets.map((target) => {
        let marker = byId.get(target.id);
        if (marker === undefined) {
          marker = ++next;
          byId.set(target.id, marker);
          stored.citations.push({ ...target, marker });
        }
        return marker;
      }),
    }));
    const made = { source_id: sourceId, source_n: n ? Number(n.n) : 0, status: row.status, cells };
    const at = table.rows.findIndex((r) => r.source_id === sourceId);
    if (at >= 0) table.rows[at] = made;
    else table.rows.push(made);
    table.pending = table.pending.filter((p) => p !== sourceId);
    this.sql.exec("UPDATE artifacts SET body = ? WHERE id = ?", JSON.stringify(stored), id);
    return this.artifactRow(this.sql.exec("SELECT * FROM artifacts WHERE id = ?", id).one(), viewer);
  }

  // ---- Copies (phase 11) ----

  /**
   * One part of a ready source for a copy: the first parts carry its text, COPY_TEXT_CHARS at a
   * time (the first also its details and outline); the rest its passages with their vectors,
   * COPY_PASSAGES at a time. Kept small so each RPC message stays well under 4 MB. Null when there
   * is no ready source with that number.
   */
  async exportSource(n: number, part: number): Promise<CopyPart | null> {
    const row = this.sql.exec("SELECT * FROM sources WHERE n = ? AND status = 'ready'", n).toArray()[0];
    if (!row) return null;
    const id = String(row.id);
    const chars = Number(row.char_count);
    const textParts = Math.max(1, Math.ceil(chars / COPY_TEXT_CHARS));
    const passageCount = Number(this.sql.exec("SELECT COUNT(*) AS c FROM passages WHERE source_id = ?", id).one().c);
    const parts = textParts + Math.ceil(passageCount / COPY_PASSAGES);
    if (!Number.isInteger(part) || part < 0 || part >= parts) return null;
    const base: CopyPart = { n, part, parts, passage_total: passageCount, source: null, text: null, passages: null };
    if (part < textParts) {
      const text = this.text(id).slice(part * COPY_TEXT_CHARS, (part + 1) * COPY_TEXT_CHARS);
      if (part > 0) return { ...base, text };
      const sections = this.sql.exec("SELECT idx, title, from_seq, to_seq, summary FROM sections WHERE source_id = ? ORDER BY idx", id).toArray();
      return {
        ...base,
        text,
        source: {
          kind: String(row.kind),
          title: String(row.title),
          origin: row.origin === null ? null : String(row.origin),
          language: row.language === null ? null : String(row.language),
          page_count: Number(row.page_count),
          char_count: chars,
          token_estimate: Number(row.token_estimate),
          pages: String(row.pages),
          summary: row.summary === null ? null : String(row.summary),
          topics: String(row.topics ?? "[]"),
          questions: String(row.questions ?? "[]"),
          authors: String(row.authors ?? "[]"),
          year: row.year === null || row.year === undefined ? null : String(row.year),
          created_at: Number(row.created_at),
          sections: sections.map((x) => ({ idx: Number(x.idx), title: String(x.title), from_seq: Number(x.from_seq), to_seq: Number(x.to_seq), summary: x.summary === null ? null : String(x.summary) })),
        },
      };
    }
    const from = (part - textParts) * COPY_PASSAGES;
    const passages = this.sql
      .exec("SELECT seq, start_char, end_char, page_label, heading, token_estimate, vector FROM passages WHERE source_id = ? ORDER BY seq LIMIT ? OFFSET ?", id, COPY_PASSAGES, from)
      .toArray()
      .map((p) => ({
        seq: Number(p.seq),
        start: Number(p.start_char),
        end: Number(p.end_char),
        page: p.page_label === null ? null : String(p.page_label),
        heading: p.heading === null ? null : String(p.heading),
        tokens: Number(p.token_estimate),
        vector: p.vector === null ? null : new Uint8Array(p.vector as ArrayBuffer),
      }));
    return { ...base, passages };
  }

  /**
   * Adds one part of a copied source, keeping its number. Idempotent: a part already added changes
   * nothing. The copy's sources are the copier's own (author NULL), all ticked, with no original
   * file. The search index is rebuilt from the text (the FTS table cannot be copied); the vectors
   * come across as they are, so the passages are already embedded. The last part makes it ready.
   */
  async importSource(part: CopyPart): Promise<{ done: boolean }> {
    const existing = this.sql.exec("SELECT id, status, char_count FROM sources WHERE n = ?", part.n).toArray()[0];
    if (existing && String(existing.status) === "ready") return { done: true };
    this.ctx.storage.transactionSync(() => {
      let id = existing ? String(existing.id) : null;
      if (!id) {
        if (!part.source) throw new StoreError("copy_out_of_order");
        const s = part.source;
        id = crypto.randomUUID();
        this.sql.exec(
          `INSERT INTO sources (id, n, kind, title, origin, language, page_count, char_count, token_estimate, status, status_detail, pages, included, summary, topics, questions, authors, year, job_id, created_at, author)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'indexing', NULL, ?, 1, ?, ?, ?, ?, ?, NULL, ?, NULL)`,
          id, part.n, s.kind, s.title, s.origin, s.language, s.page_count, s.char_count, s.token_estimate, s.pages, s.summary, s.topics, s.questions, s.authors, s.year, s.created_at,
        );
        for (const x of s.sections) this.sql.exec("INSERT INTO sections (source_id, idx, title, from_seq, to_seq, summary) VALUES (?, ?, ?, ?, ?, ?)", id, x.idx, x.title, x.from_seq, x.to_seq, x.summary);
        const next = Number(this.meta("next_source_n") ?? "1");
        if (part.n >= next) this.setMeta("next_source_n", String(part.n + 1));
      }
      if (part.text !== null) {
        this.sql.exec("INSERT OR REPLACE INTO source_text (source_id, chunk, text) VALUES (?, ?, ?)", id, part.part, part.text);
        this.texts.delete(id);
      }
      if (part.passages) {
        const text = this.text(id);
        const chars = Number(this.sql.exec("SELECT char_count FROM sources WHERE id = ?", id).one().char_count);
        if (text.length !== chars) throw new StoreError("copy_out_of_order");
        for (const p of part.passages) {
          if (this.sql.exec("SELECT 1 FROM passages WHERE source_id = ? AND seq = ?", id, p.seq).toArray().length) continue;
          if (p.vector && p.vector.byteLength !== DIMENSIONS) throw new StoreError("vector_invalid");
          const passageId = Number(
            this.sql.exec(
              "INSERT INTO passages (source_id, seq, start_char, end_char, page_label, heading, token_estimate, embedded, vector) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
              id, p.seq, p.start, p.end, p.page, p.heading, p.tokens, p.vector ? 1 : 0, p.vector,
            ).one().id,
          );
          this.sql.exec("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", passageId, text.slice(p.start, p.end));
        }
        this.vectors = null;
      }
      if (part.part === part.parts - 1) {
        // Ready only when every part arrived: the whole text and every passage of the original.
        const chars = Number(this.sql.exec("SELECT char_count FROM sources WHERE id = ?", id).one().char_count);
        const have = Number(this.sql.exec("SELECT COUNT(*) AS c FROM passages WHERE source_id = ?", id).one().c);
        if (this.text(id).length !== chars || have !== part.passage_total) throw new StoreError("copy_out_of_order");
        // A copy keeps no original file, so the text and vectors it stores are what it counts
        // against the copier's storage (original_bytes is the counted size; r2_key stays NULL).
        this.sql.exec("UPDATE sources SET status = 'ready', original_bytes = ? WHERE id = ?", chars + have * DIMENSIONS, id);
      }
    });
    return { done: part.part === part.parts - 1 };
  }

  /** The source numbers already copied whole. */
  async copiedNumbers(): Promise<number[]> {
    return this.sql.exec("SELECT n FROM sources WHERE status = 'ready' ORDER BY n").toArray().map((r) => Number(r.n));
  }

  /** Ends a copy: a source only partly copied (no job, not ready) is removed. Returns how many. */
  async finishCopy(): Promise<number> {
    const partial = this.sql.exec("SELECT id FROM sources WHERE status = 'indexing' AND job_id IS NULL").toArray().map((r) => String(r.id));
    for (const id of partial) await this.deleteSource(id);
    return partial.length;
  }

  // ---- Deletion ----

  /** Deletes everything this object stores. */
  async destroy(): Promise<void> {
    this.vectors = null;
    this.texts.clear();
    await this.ctx.storage.deleteAll();
  }

  /** Rows per table (tests and the deletion check use it). */
  async rowCounts(): Promise<Record<string, number>> {
    const tables = this.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'passages_fts_%'").toArray().map((row) => String(row.name));
    const counts: Record<string, number> = {};
    for (const table of tables) counts[table] = Number(this.sql.exec(`SELECT COUNT(*) AS c FROM "${table}"`).one().c);
    return counts;
  }
}

export { pageAt };
