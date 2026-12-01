-- Whether a JPEG is the camera's own (no editor made it), read from its tags at import or the
-- first time Reorganize needs it, so its preview and its moves agree without rereading files.
ALTER TABLE originals ADD COLUMN camera_original boolean;

-- "Use another drive this time": a drive standing in for a missing one, until an hour after it
-- was last used. Kept here so a restart doesn't forget it.
CREATE TABLE drive_substitutes (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_volume_id uuid NOT NULL REFERENCES storage_volumes(id) ON DELETE CASCADE,
  to_volume_id uuid NOT NULL REFERENCES storage_volumes(id) ON DELETE CASCADE,
  used_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, from_volume_id)
);

-- Setup's kept folders, imported in place one after another once the species lists are in. A row
-- stays until its import finishes, so a restart picks it up again.
CREATE TABLE in_place_imports (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  folder text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, folder)
);

-- A copy on another drive whose original is gone for good (purged from the Trash), removed once
-- its drive is connected and the file there still has the content Lifer copied.
CREATE TABLE copy_removals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  volume_id uuid NOT NULL REFERENCES storage_volumes(id) ON DELETE CASCADE,
  volume_relative_path text NOT NULL,
  content_hash text NOT NULL,
  -- To the system Trash rather than deleted, as its original was.
  to_trash boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX copy_removals_volume ON copy_removals (volume_id);
