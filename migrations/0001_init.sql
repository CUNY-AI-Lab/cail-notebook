-- CAIL Notebook index. Holds no source text: which notebooks a person has, their sizes and
-- the retention clock. Everything else lives in the notebook's Durable Object.
CREATE TABLE notebooks (
  id TEXT PRIMARY KEY,                 -- UUIDv7
  owner_subject TEXT NOT NULL,         -- verified opaque subject
  title TEXT NOT NULL,
  source_count INTEGER NOT NULL DEFAULT 0,
  passage_count INTEGER NOT NULL DEFAULT 0,
  stored_bytes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL,
  delete_after INTEGER NOT NULL        -- last_active_at + retention
);
CREATE INDEX notebooks_owner ON notebooks(owner_subject, last_active_at DESC);
CREATE INDEX notebooks_delete_after ON notebooks(delete_after);
