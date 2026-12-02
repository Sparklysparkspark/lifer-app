-- The Ghost snapshot (migration 069) now follows collectionItem.ts's isGhostSpecies: an
-- occurrence_count of 0 means GBIF had no data (usually a stale GBIF key), and a species on 10 or
-- more country checklists is never Ghost by count (obscurity.ts WIDELY_LISTED_SQL).
CREATE OR REPLACE FUNCTION lifer_species_widely_listed(p_species_id uuid) RETURNS boolean AS $$
  SELECT count(*) >= 10 FROM (
    SELECT 1 FROM region_species wl
    JOIN regions wr ON wr.id = wl.region_id
    JOIN regions wp ON wp.id = wr.parent_id
    WHERE wl.species_id = p_species_id AND NOT wl.is_vagrant
      AND cardinality(wr.external_codes) > 0 AND cardinality(wp.external_codes) = 0
    LIMIT 10) x;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION lifer_snapshot_ghost_lost() RETURNS trigger AS $$
DECLARE
  max_depth_m integer;
  v_taxon_class text;
  v_occurrence_count integer;
  v_last_occurrence_year integer;
  v_depth_min_m numeric;
  v_reference_photo text;
  depth_disqualified boolean;
BEGIN
  IF NEW.state = 'collected' AND NEW.first_collected IS NOT NULL AND NEW.was_ghost_when_collected IS NULL THEN
    SELECT COALESCE((SELECT CASE WHEN u.technical_diving THEN 120 ELSE 60 END FROM users u WHERE u.id = NEW.user_id), 60)
      INTO max_depth_m;
    SELECT s.taxon_class, t.occurrence_count, t.last_occurrence_year, t.depth_min_m, s.reference_photo
      INTO v_taxon_class, v_occurrence_count, v_last_occurrence_year, v_depth_min_m, v_reference_photo
      FROM species s LEFT JOIN species_traits t ON t.species_id = s.id
      WHERE s.id = NEW.species_id;

    depth_disqualified := (v_taxon_class = 'actinopterygii' AND v_depth_min_m IS NOT NULL AND v_depth_min_m >= max_depth_m);

    NEW.was_ghost_when_collected := (
      v_occurrence_count IS NOT NULL
      AND v_occurrence_count > 0
      AND NOT depth_disqualified
      AND (v_last_occurrence_year IS NULL OR v_last_occurrence_year >= 1950)
      AND (v_occurrence_count < 20 OR v_reference_photo IS NULL)
      AND NOT lifer_species_widely_listed(NEW.species_id)
    );
    NEW.was_lost_when_collected := (
      v_last_occurrence_year IS NOT NULL
      AND v_last_occurrence_year < EXTRACT(YEAR FROM now())::int - 25
      AND v_last_occurrence_year >= 1950
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Snapshots taken from a 0 count or for a widely listed species were never real Ghosts; left
-- set, they would show as Rediscovered once the catalog's GBIF counts are fixed.
UPDATE user_species us SET was_ghost_when_collected = false
FROM species_traits t
WHERE us.was_ghost_when_collected AND t.species_id = us.species_id
  AND (t.occurrence_count = 0 OR lifer_species_widely_listed(us.species_id));
