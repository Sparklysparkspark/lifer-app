-- Photos a folder import left out because they show no wildlife (sure), or probably none (maybe).
-- Kept quietly, by content hash, so a rescan doesn't check them again, and listed apart from the
-- photos waiting for a species so the person can still import any of them.
ALTER TABLE set_aside_files DROP CONSTRAINT set_aside_files_status_check;
ALTER TABLE set_aside_files ADD CONSTRAINT set_aside_files_status_check
  CHECK (status IN ('ambiguous', 'unrecognized', 'not_wildlife', 'maybe_wildlife'));
-- What it looks like instead, e.g. "a landscape".
ALTER TABLE set_aside_files ADD COLUMN looks_like text;
-- Checked and kept (or the person said import anyway): a retry or rescan doesn't check it again.
ALTER TABLE set_aside_files ADD COLUMN wildlife_checked boolean NOT NULL DEFAULT false;
CREATE INDEX set_aside_files_status ON set_aside_files (user_id, status);
