-- Desktop: several folders read into one import, offered again together under Recent folders.
-- `key` is the paths sorted, so the same folders in any order are one set.
CREATE TABLE import_source_folder_sets (
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key              text NOT NULL,
  paths            text[] NOT NULL,
  last_imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
