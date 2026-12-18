-- Sharing by CUNY email and by class, through Admission's AdmissionSharing entrypoint. Every person
-- shared with by email also gets an emailed single-use invitation (Admission sends it). Replaces the
-- hand-made invitation links: unused ones stop working; people who joined by one keep their access.
--
-- A person is stored as a sharing handle: an opaque token Admission derives from an email with a
-- key the notebook does not hold, so the notebook can match a signed-in person to a share without
-- Admission telling it who anyone is. A class is stored by its Admission class ID.
CREATE TABLE notebook_shares (
  id TEXT PRIMARY KEY,
  notebook_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('person', 'class')),
  target TEXT NOT NULL,                -- sharing handle (person) or class ID (class)
  label TEXT NOT NULL,                 -- the email the owner typed, or the class title
  created_at INTEGER NOT NULL,
  joined_at INTEGER,                   -- when someone first opened the notebook from its emailed invitation
  UNIQUE (notebook_id, kind, target)
);
CREATE INDEX notebook_shares_target ON notebook_shares(kind, target);

-- The emailed invitation for a person share: one live link per share (re-sharing replaces it). Only
-- the link's SHA-256 is kept. Whoever signs in from it joins as a member tied to the share.
CREATE TABLE share_invites (
  share_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  notebook_id TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  delivery TEXT NOT NULL CHECK (delivery IN ('sending', 'sent', 'failed', 'unknown'))
);
CREATE INDEX share_invites_notebook ON share_invites(notebook_id);

-- Members who joined from an emailed invitation belong to that share: removing it removes them.
ALTER TABLE notebook_members ADD COLUMN share_id TEXT;

-- People an owner has shared with, offered as suggestions next time. Only what the owner typed.
CREATE TABLE share_contacts (
  owner_subject TEXT NOT NULL,
  handle TEXT NOT NULL,
  email TEXT NOT NULL,
  last_used_at INTEGER NOT NULL,
  PRIMARY KEY (owner_subject, handle)
);

-- A short-lived cache of each signed-in person's handles and classes from Admission, keyed by a
-- hash of their subject, so a request does not call Admission every time.
CREATE TABLE sharing_profiles (
  subject_hash TEXT PRIMARY KEY,
  handles TEXT NOT NULL,               -- JSON array of sharing handles
  class_ids TEXT NOT NULL,             -- JSON array of class IDs
  display_name TEXT,
  fetched_at INTEGER NOT NULL
);

-- Shown to people a notebook is shared with ("Shared by …"), and used to suggest sharing back.
ALTER TABLE notebooks ADD COLUMN owner_name TEXT;
ALTER TABLE notebooks ADD COLUMN owner_handle TEXT;

DELETE FROM notebook_invites;
