-- Whether people a notebook is shared with may add sources to it. On for every notebook, as before;
-- the owner can turn it off in the Share dialog.
ALTER TABLE notebooks ADD COLUMN members_can_add INTEGER NOT NULL DEFAULT 1;

-- Which share gave a member their access, against the opaque author key their private notes and
-- study aids carry in the notebook store, so removing the share can remove what they made there.
-- `share_id` is a notebook_shares id, or a notebook_members id for someone who joined by an older
-- link. Recorded when a member opens the notebook or saves something; nothing is backfilled.
CREATE TABLE share_authors (
  notebook_id TEXT NOT NULL,
  share_id TEXT NOT NULL,
  author TEXT NOT NULL,
  PRIMARY KEY (notebook_id, share_id, author)
);
CREATE INDEX share_authors_author ON share_authors(notebook_id, author);
