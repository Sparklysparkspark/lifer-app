-- Photos an import couldn't file on its own: no species in their tags or names (unrecognized), or
-- several (ambiguous). Kept so they're tried again when matching improves, and listed for the user
-- to settle. A row goes once its file is imported, ignored, or gone from disk.
CREATE TABLE set_aside_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path text NOT NULL,
  -- The folder the import walked. While it's missing (an unplugged drive), its files wait.
  root text NOT NULL,
  -- Tagged as an original would be, so a drive mounted under a new name still finds the file.
  volume_id uuid REFERENCES storage_volumes(id) ON DELETE SET NULL,
  volume_relative_path text,
  -- The walk was a registered drive's own Lifer Originals folder.
  volume_walk boolean NOT NULL DEFAULT false,
  content_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('ambiguous', 'unrecognized')),
  -- The species it could be (ambiguous), and the tags it carries.
  scientific_names text[] NOT NULL DEFAULT '{}',
  keywords text[] NOT NULL DEFAULT '{}',
  -- iNaturalist's guess for an unrecognized photo, when the import looked one up.
  suggestion jsonb,
  -- How it was imported, so a retry or a pick imports it the same way.
  organize boolean NOT NULL,
  foreign_folder boolean NOT NULL,
  cull_option text NOT NULL,
  -- What it was last tried with: a newer matcher or catalog tries it again.
  matcher_version integer NOT NULL,
  catalog_version bigint,
  first_tried_at timestamptz NOT NULL DEFAULT now(),
  last_tried_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, path)
);
CREATE INDEX set_aside_files_hash ON set_aside_files (user_id, content_hash);
