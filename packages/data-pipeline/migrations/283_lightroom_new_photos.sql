-- New Lifer photos into Lightroom: only photos imported after Keep in step was first agreed go across,
-- and only the albums the person picks become collections, inside a set they name.
ALTER TABLE lightroom_catalogs
  ADD COLUMN adds_since timestamptz NULL,
  ADD COLUMN albums uuid[] NOT NULL DEFAULT '{}',
  -- NULL is the app's own name.
  ADD COLUMN album_set text NULL;
-- A catalogue already kept in step starts adding from now, never its whole library.
UPDATE lightroom_catalogs SET adds_since = now() WHERE keep_in_step;
