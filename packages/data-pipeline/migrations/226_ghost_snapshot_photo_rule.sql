-- The Ghost snapshot's photo clause now matches collectionItem.ts's isGhostSpecies: a species with
-- no catalog photo is Ghost only when it has no reference thumbnail either and fewer than 1000
-- records (obscurity.ts WELL_DOCUMENTED_MIN_OCCURRENCES).
CREATE OR REPLACE FUNCTION lifer_snapshot_ghost_lost() RETURNS trigger AS $$
DECLARE
  max_depth_m integer;
  v_taxon_class text;
  v_occurrence_count integer;
  v_last_occurrence_year integer;
  v_depth_min_m numeric;
  v_reference_photo text;
  v_reference_thumb_path text;
  depth_disqualified boolean;
BEGIN
  IF NEW.state = 'collected' AND NEW.first_collected IS NOT NULL AND NEW.was_ghost_when_collected IS NULL THEN
    SELECT COALESCE((SELECT CASE WHEN u.technical_diving THEN 120 ELSE 60 END FROM users u WHERE u.id = NEW.user_id), 60)
      INTO max_depth_m;
    SELECT s.taxon_class, t.occurrence_count, t.last_occurrence_year, t.depth_min_m, s.reference_photo, s.reference_thumb_path
      INTO v_taxon_class, v_occurrence_count, v_last_occurrence_year, v_depth_min_m, v_reference_photo, v_reference_thumb_path
      FROM species s LEFT JOIN species_traits t ON t.species_id = s.id
      WHERE s.id = NEW.species_id;

    depth_disqualified := (v_taxon_class = 'actinopterygii' AND v_depth_min_m IS NOT NULL AND v_depth_min_m >= max_depth_m);

    NEW.was_ghost_when_collected := (
      v_occurrence_count IS NOT NULL
      AND v_occurrence_count > 0
      AND NOT depth_disqualified
      AND (v_last_occurrence_year IS NULL OR v_last_occurrence_year >= 1950)
      AND (v_occurrence_count < 20
           OR (v_reference_photo IS NULL AND v_reference_thumb_path IS NULL AND v_occurrence_count < 1000))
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

-- Snapshots the old photo clause alone made Ghost, which the app would show as Rediscovered.
UPDATE user_species us SET was_ghost_when_collected = false
FROM species s JOIN species_traits t ON t.species_id = s.id
WHERE us.was_ghost_when_collected AND s.id = us.species_id
  AND t.occurrence_count >= 20 AND s.reference_photo IS NULL
  AND (s.reference_thumb_path IS NOT NULL OR t.occurrence_count >= 1000);
