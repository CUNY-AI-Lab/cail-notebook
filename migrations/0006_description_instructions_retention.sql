-- What a notebook's owner tells the people it is shared with: a short description shown above an
-- empty conversation, and how answers are given (standard or tutor mode, plus optional instructions).
ALTER TABLE notebooks ADD COLUMN description TEXT;
ALTER TABLE notebooks ADD COLUMN instructions TEXT;
ALTER TABLE notebooks ADD COLUMN answer_mode TEXT NOT NULL DEFAULT 'standard';  -- 'standard' | 'tutor'
-- Retention goes from 180 to 400 idle days: 400 × 86,400,000 ms.
UPDATE notebooks SET delete_after = last_active_at + 34560000000;
