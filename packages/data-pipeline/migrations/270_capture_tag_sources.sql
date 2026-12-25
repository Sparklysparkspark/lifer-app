-- Who put a tag on a photo: a connected app's confirmed tags (also in captures_all.tags), its
-- suggestions (only here, never in tags or a file) and tags the user turned down (rejected, so a
-- re-send doesn't bring them back). A tag in captures_all.tags with no row here is the user's own.
-- `region` is x, y, w, h as fractions of the upright photo.
CREATE TABLE capture_tag_sources (
  capture_id uuid NOT NULL REFERENCES captures_all(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tag        text NOT NULL,
  source     text NOT NULL,
  state      text NOT NULL CHECK (state IN ('confirmed', 'suggested', 'rejected')),
  region     real[] NULL CHECK (region IS NULL OR array_length(region, 1) = 4),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (capture_id, source, tag)
);

CREATE INDEX capture_tag_sources_user_source_idx ON capture_tag_sources (user_id, source);

-- The rows ride with their capture in sync, so a change to them is a change to the capture.
CREATE FUNCTION capture_tag_sources_touch_captures() RETURNS trigger AS $$
BEGIN
  IF current_setting('lifer.sync_apply', true) = 'on' THEN
    RETURN NULL;
  END IF;
  UPDATE captures_all SET updated_at = now() WHERE id IN (SELECT capture_id FROM changed);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- One trigger per event: a trigger with transition tables can't take several.
CREATE TRIGGER capture_tag_sources_touch_ins AFTER INSERT ON capture_tag_sources
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION capture_tag_sources_touch_captures();
CREATE TRIGGER capture_tag_sources_touch_upd AFTER UPDATE ON capture_tag_sources
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION capture_tag_sources_touch_captures();
CREATE TRIGGER capture_tag_sources_touch_del AFTER DELETE ON capture_tag_sources
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION capture_tag_sources_touch_captures();
