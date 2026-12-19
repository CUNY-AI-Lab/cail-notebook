-- The deletion warning by email (phase 13), sent through Admission's AdmissionSharing entrypoint by
-- the daily sweep. The owner's subject is notebooks.owner_subject, as for every owner lookup.
-- When Admission accepted the warning for the current deletion date; cleared by use and by Keep.
ALTER TABLE notebooks ADD COLUMN warned_at INTEGER;
-- The warning's request ID, kept across retries until the result is final, so Admission sees one warning.
ALTER TABLE notebooks ADD COLUMN warning_request_id TEXT;
-- Not before this time (Admission asked to wait, or was briefly unavailable).
ALTER TABLE notebooks ADD COLUMN warning_retry_at INTEGER;
-- Set when Admission answered with a final refusal or could not say whether it sent: never resent
-- for this deletion date.
ALTER TABLE notebooks ADD COLUMN warning_stopped_at INTEGER;
