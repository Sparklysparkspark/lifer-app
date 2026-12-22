-- A folder ignored in Review: its photos, and any added to it or its subfolders later, stay out of
-- every scan. Matched by path, and by drive-relative path so a drive mounted under another name
-- still matches.
CREATE TABLE ignored_library_folders (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path                  text NOT NULL,
  volume_id             uuid REFERENCES storage_volumes(id) ON DELETE SET NULL,
  volume_relative_path  text,
  ignored_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, path)
);
