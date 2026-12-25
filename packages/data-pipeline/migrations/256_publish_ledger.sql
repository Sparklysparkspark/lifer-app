-- What each destination holds: one row per moment (its group capture), so a run sends only what's
-- new or changed. original_id has no foreign key: the row records what was sent even after the
-- library's file changes.
CREATE TABLE publish_ledger (
  destination_id  uuid NOT NULL REFERENCES publish_destinations(id) ON DELETE CASCADE,
  capture_id      uuid NOT NULL REFERENCES captures_all(id) ON DELETE CASCADE,
  original_id     uuid NOT NULL,
  source_sha256   text NOT NULL,
  sent_sha1       text NOT NULL,
  metadata_hash   text NOT NULL,
  -- Folder-relative path, Immich asset id or Photos media item id.
  remote_ref      text NOT NULL,
  albums          text[] NOT NULL DEFAULT '{}',
  sent_at         timestamptz NOT NULL DEFAULT now(),
  checked_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (destination_id, capture_id)
);
CREATE INDEX publish_ledger_checked_idx ON publish_ledger (destination_id, checked_at);
CREATE INDEX publish_ledger_capture_idx ON publish_ledger (capture_id);
