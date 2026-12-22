// NotebookStore schema: an append-only list of migrations. Never edit a shipped entry and never use
// CREATE TABLE IF NOT EXISTS to add a column (a Media Tools production failure): add a new entry.
// test/store.test.ts checks that a frozen v1 database upgraded to the latest equals a fresh one.

export const MIGRATIONS: readonly (readonly string[])[] = [
  // v1
  [
    `CREATE TABLE sources (
      id TEXT PRIMARY KEY,
      n INTEGER NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      origin TEXT,
      language TEXT,
      page_count INTEGER NOT NULL DEFAULT 0,
      char_count INTEGER NOT NULL DEFAULT 0,
      token_estimate INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      status_detail TEXT,
      pages TEXT NOT NULL DEFAULT '[]',
      r2_key TEXT,
      original_bytes INTEGER NOT NULL DEFAULT 0,
      original_type TEXT,
      included INTEGER NOT NULL DEFAULT 1,
      summary TEXT,
      topics TEXT NOT NULL DEFAULT '[]',
      job_id TEXT,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE source_text (
      source_id TEXT NOT NULL,
      chunk INTEGER NOT NULL,
      text TEXT NOT NULL,
      PRIMARY KEY (source_id, chunk)
    )`,
    `CREATE TABLE passages (
      id INTEGER PRIMARY KEY,
      source_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      start_char INTEGER NOT NULL,
      end_char INTEGER NOT NULL,
      page_label TEXT,
      heading TEXT,
      token_estimate INTEGER NOT NULL,
      embedded INTEGER NOT NULL DEFAULT 0,
      vector BLOB
    )`,
    "CREATE UNIQUE INDEX passages_source_seq ON passages(source_id, seq)",
    "CREATE INDEX passages_embedded ON passages(source_id, embedded)",
    "CREATE VIRTUAL TABLE passages_fts USING fts5(text, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2')",
    "CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL)",
    `CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      citations TEXT NOT NULL DEFAULT '[]',
      model TEXT,
      sources_used TEXT,
      created_at INTEGER NOT NULL
    )`,
    "CREATE INDEX messages_thread ON messages(thread_id, created_at)",
    "CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, updated_at INTEGER NOT NULL)",
    "CREATE TABLE artifacts (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, model TEXT, created_at INTEGER NOT NULL)",
    `CREATE TABLE jobs (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      cursor INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
  ],
  // v2: sharing. Each conversation belongs to the person who started it (a hash of their subject);
  // NULL marks conversations from before sharing, which are the owner's.
  ["ALTER TABLE threads ADD COLUMN author TEXT"],
  // v3: who added each source, note and output (a hash of their subject; NULL is the owner's), so a
  // member can change or delete only what they added.
  ["ALTER TABLE sources ADD COLUMN author TEXT", "ALTER TABLE notes ADD COLUMN author TEXT", "ALTER TABLE artifacts ADD COLUMN author TEXT"],
  // v4: who sees a note or study aid. The owner's (author NULL) stay visible to everyone; a member's
  // become visible only to that member until they choose to show them. Nothing is moved or deleted.
  [
    "ALTER TABLE notes ADD COLUMN shared INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE artifacts ADD COLUMN shared INTEGER NOT NULL DEFAULT 0",
    "UPDATE notes SET shared = 1 WHERE author IS NULL",
    "UPDATE artifacts SET shared = 1 WHERE author IS NULL",
  ],
  // v5: up to three questions each source can answer, written with its summary; the empty
  // conversation offers them as starters.
  ["ALTER TABLE sources ADD COLUMN questions TEXT NOT NULL DEFAULT '[]'"],
  // v6: outlines of long sources (sections, each a range of passages with a short summary) and the
  // bibliographic details a source states about itself.
  [
    `CREATE TABLE sections (
      source_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      title TEXT NOT NULL,
      from_seq INTEGER NOT NULL,
      to_seq INTEGER NOT NULL,
      summary TEXT,
      PRIMARY KEY (source_id, idx)
    )`,
    "ALTER TABLE sources ADD COLUMN authors TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE sources ADD COLUMN year TEXT",
  ],
  // v7: where a source's title came from (0: typed by a person, or older than this; 1: file name;
  // 2: PDF metadata; 3: the document's own text; 4: Crossref), so only a better automatic title
  // replaces it, and the DOI it was identified by.
  ["ALTER TABLE sources ADD COLUMN title_auto INTEGER NOT NULL DEFAULT 0", "ALTER TABLE sources ADD COLUMN doi TEXT"],
  // v8: study-aid evidence, one row per source, kind, model, prompt version, focus and language:
  // the candidate items one source gave, with verified quotes (BUILD-PLAN-4 phase 3). Kept until
  // its source is deleted, so a second study aid of the same kind reads nothing again.
  [
    `CREATE TABLE evidence (
      source_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt_version INTEGER NOT NULL,
      focus_hash TEXT NOT NULL,
      language TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (source_id, kind, model, prompt_version, focus_hash, language)
    )`,
  ],
  // v9: evidence counted, bounded and purged with its maker (BUILD-PLAN-5 phase 1). `author` is the
  // member whose focus a row answers (NULL for the owner's, and for rows with no focus, which everyone
  // shares); `bytes` counts toward the notebook's storage; `used_at` picks what goes when a source
  // holds too many rows. Focused rows from before this cannot be attributed (the hash is one-way):
  // they are a cache, remade on the next request, so they go. `sources.file_name` keeps the name a
  // title was made from (phase 2), so a "Author - YYYY - Title" name can fill details last.
  [
    "ALTER TABLE evidence ADD COLUMN author TEXT",
    "ALTER TABLE evidence ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE evidence ADD COLUMN used_at INTEGER NOT NULL DEFAULT 0",
    "DELETE FROM evidence WHERE focus_hash <> ''",
    "UPDATE evidence SET bytes = LENGTH(CAST(body AS BLOB)), used_at = created_at",
    "CREATE INDEX evidence_author ON evidence (author) WHERE author IS NOT NULL",
    "ALTER TABLE sources ADD COLUMN file_name TEXT",
  ],
  // v10: why an answer ends early ("stopped", "length" or "dropped"); NULL for a whole answer.
  ["ALTER TABLE messages ADD COLUMN cut TEXT"],
];

export const SCHEMA_VERSION = MIGRATIONS.length;
