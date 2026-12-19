-- Study-aid evidence held in each notebook, in bytes (BUILD-PLAN-5 phase 1). It is part of
-- stored_bytes; kept apart so an upload can tell, without asking every notebook, whether the owner's
-- originals alone fit their limit before any evidence is freed. Written with the other counts.
ALTER TABLE notebooks ADD COLUMN evidence_bytes INTEGER NOT NULL DEFAULT 0;
