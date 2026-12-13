-- For a photo whose file named its time zone (taken_at_zoned), taken_at is the true instant, so
-- its UTC day can differ from the day on the camera. This is that zone's UTC offset in minutes:
-- taken_at + offset is the camera's wall clock, which day, month and year SQL goes by. NULL means
-- taken_at already is the wall clock (no zone) or the offset isn't known yet (filled from the
-- file in the background).
ALTER TABLE captures_all ADD COLUMN taken_at_offset_minutes integer;

-- A `SELECT *` view freezes its column list (see migrations 098 and 130), so it's recreated.
DROP VIEW captures;
CREATE VIEW captures AS SELECT * FROM captures_all WHERE deleted_at IS NULL AND hidden_at IS NULL;

-- Read back from the file and not synced, so filling it in is no edit to push.
CREATE OR REPLACE FUNCTION captures_all_touch_updated_at() RETURNS trigger AS $$
BEGIN
  IF (to_jsonb(NEW) - 'pushed_at' - 'remote_id' - 'remote_updated_at' - 'subject_count' - 'inat_ignored_at' - 'taken_at_offset_minutes' - 'updated_at')
     = (to_jsonb(OLD) - 'pushed_at' - 'remote_id' - 'remote_updated_at' - 'subject_count' - 'inat_ignored_at' - 'taken_at_offset_minutes' - 'updated_at') THEN
    RETURN NEW;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
