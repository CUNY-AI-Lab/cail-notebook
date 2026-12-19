-- Personal copies of a notebook (phase 11). The owner can forbid them; new notebooks allow them.
ALTER TABLE notebooks ADD COLUMN allow_copies INTEGER NOT NULL DEFAULT 1;
-- The source notebook's ID while a copy is in progress, else NULL.
ALTER TABLE notebooks ADD COLUMN copied_from TEXT;
-- Notebooks shared before this release start with copying off; their owners can turn it on.
UPDATE notebooks SET allow_copies = 0
 WHERE id IN (SELECT notebook_id FROM notebook_shares UNION SELECT notebook_id FROM notebook_members);
