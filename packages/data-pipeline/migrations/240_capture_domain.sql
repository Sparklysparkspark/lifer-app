-- Modes (docs/plans/modular-photo-apps.md): every capture belongs to one mode. Only wildlife
-- photos carry a species. `captures` stays wildlife only, so the life list, rarity, regions and
-- iNaturalist never see another mode; shared features read `library_captures` (every mode).
ALTER TABLE captures_all ADD COLUMN domain text NOT NULL DEFAULT 'wildlife'
  CHECK (domain IN ('wildlife', 'vehicles', 'general', 'sports'));
ALTER TABLE captures_all ALTER COLUMN species_id DROP NOT NULL;
ALTER TABLE captures_all ADD CONSTRAINT captures_all_species_by_domain
  CHECK ((domain = 'wildlife') = (species_id IS NOT NULL)) NOT VALID;
ALTER TABLE captures_all VALIDATE CONSTRAINT captures_all_species_by_domain;

-- A `SELECT *` view freezes its column list (see migrations 098, 130, 227 and 236), so both are
-- created after the column.
DROP VIEW captures;
CREATE VIEW captures AS SELECT * FROM captures_all
  WHERE deleted_at IS NULL AND hidden_at IS NULL AND domain = 'wildlife';
CREATE VIEW library_captures AS SELECT * FROM captures_all WHERE deleted_at IS NULL AND hidden_at IS NULL;
