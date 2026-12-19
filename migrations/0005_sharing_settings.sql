-- Whether people a notebook is shared with may add sources to it. On for every notebook, as before;
-- the owner can turn it off in the Share dialog.
ALTER TABLE notebooks ADD COLUMN members_can_add INTEGER NOT NULL DEFAULT 1;
