-- The detector's top animal score for a capture's photo, beside subject_count (which counts only
-- confident boxes). Correct the ID judges a stored photo by it as import judged the new one, so a
-- distant bird seen faintly keeps its reading. NULL: not read since this column came.
ALTER TABLE captures_all ADD COLUMN subject_score real CHECK (subject_score BETWEEN 0 AND 1);

-- A `SELECT *` view freezes its column list (see migrations 098 and 130), so it's recreated.
DROP VIEW captures;
CREATE VIEW captures AS SELECT * FROM captures_all WHERE deleted_at IS NULL AND hidden_at IS NULL;

-- Read from the photo and not synced, like subject_count, so filling it in is no edit to push.
CREATE OR REPLACE FUNCTION captures_all_touch_updated_at() RETURNS trigger AS $$
BEGIN
  IF (to_jsonb(NEW) - 'pushed_at' - 'remote_id' - 'remote_updated_at' - 'subject_count' - 'subject_score' - 'inat_ignored_at' - 'taken_at_offset_minutes' - 'updated_at')
     = (to_jsonb(OLD) - 'pushed_at' - 'remote_id' - 'remote_updated_at' - 'subject_count' - 'subject_score' - 'inat_ignored_at' - 'taken_at_offset_minutes' - 'updated_at') THEN
    RETURN NEW;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
