-- Storage held for uploads in flight, so concurrent uploads cannot together pass a person's
-- stored-bytes limit. A row is inserted only when the person's stored bytes plus live reservations
-- plus the new upload fit the limit, and deleted when the upload ends. A Worker that dies mid-upload
-- leaves a row that stops counting at expires_at.
CREATE TABLE upload_reservations (
  id TEXT PRIMARY KEY,
  owner_subject TEXT NOT NULL,
  notebook_id TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX upload_reservations_owner ON upload_reservations(owner_subject, expires_at);
