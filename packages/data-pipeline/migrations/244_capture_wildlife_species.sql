-- The species a photo had before it moved out of Wildlife, so moving it back restores it.
ALTER TABLE captures_all ADD COLUMN wildlife_species_id uuid NULL REFERENCES species ON DELETE SET NULL;
-- Deleting a species looks its photos up here (ON DELETE SET NULL); merges delete many at once.
CREATE INDEX captures_all_wildlife_species_id_idx ON captures_all (wildlife_species_id)
  WHERE wildlife_species_id IS NOT NULL;

-- A `SELECT *` view freezes its column list (see migrations 098, 130, 227, 236 and 240), so both
-- are created again after the column.
DROP VIEW library_captures;
DROP VIEW captures;
CREATE VIEW captures AS SELECT * FROM captures_all
  WHERE deleted_at IS NULL AND hidden_at IS NULL AND domain = 'wildlife';
CREATE VIEW library_captures AS SELECT * FROM captures_all WHERE deleted_at IS NULL AND hidden_at IS NULL;
