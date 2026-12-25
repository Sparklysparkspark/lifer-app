-- Two-way sync with Lightroom Classic: each catalogue Lifer has read, by its own id (Adobe_DBID), so
-- a moved or renamed .lrcat stays the same catalogue.
CREATE TABLE lightroom_catalogs (
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  catalog_uuid text NOT NULL,
  path         text NOT NULL,
  -- The keyword each kind of entity lives under; renameable or pointed at an existing keyword.
  roots        jsonb NOT NULL DEFAULT '{"species": "Species", "event": "Events", "team": "Teams", "player": "Players", "place": "Places"}',
  -- Keywords never read (Lightroom's ids).
  ignored      text[] NOT NULL DEFAULT '{}',
  keep_in_step boolean NOT NULL DEFAULT false,
  -- The feed and re-read only move these on after a batch is applied, so nothing is lost offline.
  feed_cursor  timestamptz NULL,
  -- The highest touchTime (seconds from 2001) the last re-read took in.
  read_through double precision NULL,
  paused       jsonb NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, catalog_uuid)
);

-- One row per Lifer photo that is a Lightroom photo in scope: what "inside a Lightroom scope" means.
CREATE TABLE lightroom_photos (
  user_id      uuid NOT NULL,
  catalog_uuid text NOT NULL,
  capture_id   uuid NOT NULL REFERENCES captures_all(id) ON DELETE CASCADE,
  image_uuid   text NOT NULL,
  -- The file as the catalogue has it, which the plugin finds the photo by.
  path         text NOT NULL,
  PRIMARY KEY (user_id, catalog_uuid, capture_id),
  FOREIGN KEY (user_id, catalog_uuid) REFERENCES lightroom_catalogs ON DELETE CASCADE
);
CREATE INDEX idx_lightroom_photos_capture ON lightroom_photos (capture_id);

-- A Lightroom keyword and what it stands for in Lifer. Kept by Lightroom's id, so a rename on either
-- side updates the one row.
CREATE TABLE lightroom_keyword_links (
  user_id      uuid NOT NULL,
  catalog_uuid text NOT NULL,
  keyword_uuid text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('species', 'event', 'tag', 'place', 'status')),
  entity_id    uuid NULL,
  tag          text NULL,
  name_seen    text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, catalog_uuid, keyword_uuid),
  FOREIGN KEY (user_id, catalog_uuid) REFERENCES lightroom_catalogs ON DELETE CASCADE
);
CREATE INDEX idx_lightroom_keyword_links_entity ON lightroom_keyword_links (entity_id) WHERE entity_id IS NOT NULL;
CREATE INDEX idx_lightroom_keyword_links_tag ON lightroom_keyword_links (user_id, tag) WHERE kind = 'tag';

-- Every change sync made, either way, for Undo and to tell an echo from a new edit. The re-read
-- trims rows older than 30 days.
CREATE TABLE lightroom_sync_ledger (
  id           bigserial PRIMARY KEY,
  user_id      uuid NOT NULL,
  catalog_uuid text NOT NULL,
  batch        uuid NOT NULL,
  capture_id   uuid NOT NULL REFERENCES captures_all(id) ON DELETE CASCADE,
  keyword_uuid text NULL,
  field        text NOT NULL,
  op           text NOT NULL CHECK (op IN ('add', 'remove', 'set')),
  value        text NULL,
  source       text NOT NULL CHECK (source IN ('lifer', 'lightroom')),
  at           timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id, catalog_uuid) REFERENCES lightroom_catalogs ON DELETE CASCADE
);
CREATE INDEX idx_lightroom_sync_ledger_photo ON lightroom_sync_ledger (user_id, catalog_uuid, capture_id);
CREATE INDEX idx_lightroom_sync_ledger_batch ON lightroom_sync_ledger (batch);

-- A deleted event takes its keyword links with it, in the same transaction, whichever path deletes it.
CREATE FUNCTION lightroom_trip_links_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM lightroom_keyword_links WHERE user_id = OLD.user_id AND kind = 'event' AND entity_id = OLD.id;
  RETURN OLD;
END $$;
CREATE TRIGGER trips_lightroom_links_delete AFTER DELETE ON trips
  FOR EACH ROW EXECUTE FUNCTION lightroom_trip_links_delete();
