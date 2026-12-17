-- Sharing a notebook with other CAIL members. Doorway gives the notebook only an opaque subject,
-- never an email, so a person is invited by a single-use link: the owner names the invitation
-- ("for Zach") and whoever opens the link while signed in becomes a member. The link's secret is
-- never stored, only its SHA-256.
CREATE TABLE notebook_members (
  id TEXT PRIMARY KEY,                 -- opaque handle the owner's page uses to remove a member
  notebook_id TEXT NOT NULL,
  member_subject TEXT NOT NULL,        -- verified opaque subject; never sent to a browser
  label TEXT NOT NULL,                 -- the name the owner gave the invitation
  joined_at INTEGER NOT NULL,
  UNIQUE (notebook_id, member_subject)
);
CREATE INDEX notebook_members_member ON notebook_members(member_subject);

CREATE TABLE notebook_invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,     -- hex SHA-256 of the link's secret
  notebook_id TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX notebook_invites_notebook ON notebook_invites(notebook_id, expires_at);
