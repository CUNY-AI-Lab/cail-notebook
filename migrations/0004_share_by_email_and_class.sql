-- Sharing by CUNY email and by class, through Admission's AdmissionSharing entrypoint. Replaces
-- invitation links: unused links stop working (existing link members keep their access).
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
  UNIQUE (notebook_id, kind, target)
);
CREATE INDEX notebook_shares_target ON notebook_shares(kind, target);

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
