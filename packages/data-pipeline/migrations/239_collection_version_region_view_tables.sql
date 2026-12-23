-- GET /regions/:id/species and its count share GET /collection's ETag version (migration 111), so
-- every other table they or GET /collection read bumps it too: second species on a photo, linked
-- versions (RAW-only marks), rendered cover clips, and iNaturalist data for additions from above.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['capture_species', 'capture_versions', 'cover_clip_renders', 'inat_region_taxon_data'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_collection_version', t);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON %I
         FOR EACH STATEMENT EXECUTE FUNCTION bump_collection_data_version()',
      t || '_collection_version', t);
  END LOOP;
END
$$;
