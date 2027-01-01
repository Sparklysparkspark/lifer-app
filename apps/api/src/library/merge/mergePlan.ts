// Which tables a library merge copies and which it leaves out, and why. Every table in the database
// must be in one of the two lists: the merge refuses to start otherwise, so a table added later is
// never silently left behind.

/** How a copied table's rows are matched to rows already here. */
export interface CopiedTable {
  /** Natural keys, tried in order after the primary key: SQL over `$` (the row), compared after
   *  ids are mapped, the first with = (so it must be non-null, and an index on it is used) and
   *  the rest with IS NOT DISTINCT FROM. */
  match?: string[][];
  /** Column values forced on every copied row. */
  set?: Record<string, unknown>;
  /** SQL replacing a column on insert, over `r` (the row). */
  sql?: Record<string, string>;
  /** Only rows that copied rows point at (a catalog with the person's own entries in it). */
  referencedOnly?: boolean;
  /** Left out (and recorded) for a row of this table already here: work queued on the other
   *  library's copy, never done to this library's. */
  newOnly?: string;
  /** One per person: when this library has its own, the other's is left out and this app is
   *  listed to connect again. */
  onePerPerson?: string;
}

export const COPIED: Record<string, CopiedTable> = {
  storage_volumes: {
    match: [["coalesce($.platform_volume_id, 'root:' || $.root_path)", "$.user_id"]],
    // This library's default drive stays the default.
    set: { is_default: false },
  },
  species: {
    // Catalog species are found by name (ids differ between installs); a custom entry the person
    // named is copied with a key of its own.
    match: [["$.scientific_name", "$.kind", "$.owner_user_id"], ["CASE WHEN $.kind <> 'custom' THEN $.gbif_key END"]],
    sql: {
      gbif_key:
        "CASE WHEN r.kind = 'custom' THEN -(10000000000 + nextval('species_custom_key_seq')) ELSE r.gbif_key END",
    },
    referencedOnly: true,
  },
  vehicle_subjects: { match: [["$.kind", "$.parent_id", "lower($.name)", "$.owner_user_id"]] },
  seasons: { match: [["$.user_id", "$.sport", "lower($.name)"]] },
  saved_spots: { match: [["$.user_id", "lower($.name)"]] },
  // A photo in both keeps one original per kind; one of a kind it lacks is added.
  originals: { match: [["$.capture_id", "$.kind"]] },
  captures_all: {},
  photos: {},
  albums: {},
  album_captures: {},
  album_exclusions: {},
  trips: {},
  trip_folder_proposals: {},
  trip_species_covers: {},
  trip_suggestion_dismissals: {},
  user_species: {},
  user_archived_species: {},
  user_tier_overrides: {},
  user_inaturalist_accounts: { onePerPerson: "iNaturalist" },
  region_species_hidden: {},
  region_species_user_added: {},
  sea_zone_species_user_added: {},
  species_lists: {},
  species_list_members: {},
  species_split_kept: {},
  target_lists: {},
  target_list_species: {},
  capture_background_embeddings: {},
  capture_breeds: {},
  capture_ebird_checklists: {},
  capture_embeddings: {},
  capture_frames: {},
  capture_inaturalist_not_matches: {},
  capture_inaturalist_observations: {},
  capture_scenes: {},
  capture_smart_suggestions: {},
  capture_smart_tag_state: {},
  capture_species: {},
  capture_tag_sources: {},
  capture_vehicle_subjects: {},
  capture_version_labels: {},
  capture_versions: {},
  capture_written_metadata: {},
  id_model_capture_embeddings: {},
  original_copies: {},
  filing_queue: { newOnly: "originals" },
  copy_removals: {},
  deferred_source_trash: {},
  drive_substitutes: {},
  fingerprint_collisions: {},
  moved_photo_reviews: { newOnly: "originals" },
  ignored_library_files: {},
  ignored_library_folders: {},
  import_skipped_files: {},
  import_source_files: {},
  import_source_folders: {},
  import_source_folder_sets: {},
  in_place_imports: {},
  photo_places: {},
  set_aside_files: {},
  set_aside_import_batches: {},
  set_aside_import_batch_files: {},
  similar_dismissals: {},
  place_suggestion_dismissals: {},
  stray_dismissals: {},
  smart_tag_hidden_terms: {},
  cover_clip_renders: {},
  ebird_checklists: {},
  inaturalist_remote_observations: {},
  inaturalist_photo_embeddings: {},
  immich_links: { onePerPerson: "Immich" },
  immich_assets: {},
  apple_photos_keywords: {},
  lightroom_catalogs: {},
  lightroom_photos: {},
  lightroom_keyword_links: {},
  lightroom_in_both_batches: {},
  lightroom_in_both_choices: {},
  // It now covers this whole library (and this library's Immich account): checked again before it sends.
  publish_destinations: { set: { confirmed_at: null } },
  publish_ledger: {},
  portfolios: {},
  shared_links: {},
  sports_events: {},
  event_entries: {},
  event_teams: {},
  teams: {},
  players: {},
  roster: {},
  vehicle_scans: {},
  vehicle_scan_results: {},
};

const CATALOG = "the species and places catalog, the same in both apps";

export const SKIPPED: Record<string, string> = {
  users: "the one person on each side is the same person",
  api_keys: "this library's keys stay; an app paired only to the other reconnects",
  sessions: "sign-ins of the other app",
  install_settings: "this library's own settings and instance id",
  schema_migrations: "both libraries are on the same version",
  pipeline_runs: "catalog build bookkeeping",
  sync_tombstones: "the other library's sync bookkeeping",
  capture_migrations: "the other library's sync bookkeeping",
  library_merge_log: "this merge's own record",
  lightroom_sync_ledger: "a 30-day undo history of Lightroom sync, kept per library",
  change_batches: "undo history of the other library's assistant edits",
  smart_tag_batches: "short-lived undo of smart tag batches",
  relink_batches: "undo history of the other library's relinks",
  relink_changes: "undo history of the other library's relinks",
  import_jobs: "progress of the other app's import runs",
  import_job_files: "progress of the other app's import runs",
  seen_files: "a cache of the last folder walk, rebuilt by the next one",
  seen_folders: "a cache of the last folder walk, rebuilt by the next one",
  gbif_response_cache: "a download cache",
  inat_response_cache: "a download cache",
  inat_server_config: "this library's own iNaturalist settings",
  downloaded_packs: CATALOG,
  pack_species: CATALOG,
  regions: CATALOG,
  region_species: CATALOG,
  region_species_rollup: CATALOG,
  region_species_hotspots: CATALOG,
  region_species_manual_overrides: CATALOG,
  region_group_effort: CATALOG,
  region_unmatched_taxa: CATALOG,
  inat_region_taxon_data: CATALOG,
  sea_zones: CATALOG,
  sea_zone_species: CATALOG,
  gazetteer_places: CATALOG,
  species_traits: CATALOG,
  species_rarity: CATALOG,
  species_synonyms: CATALOG,
  species_search_names: CATALOG,
  species_merges: CATALOG,
  species_splits: CATALOG,
  species_forms: CATALOG,
  species_nonnative_countries: CATALOG,
  species_reference_photos: CATALOG,
  species_reference_embeddings: CATALOG,
  species_reference_gallery_embeddings: CATALOG,
  species_text_embeddings: CATALOG,
  reference_photo_blocklist: CATALOG,
  id_model_reference_embeddings: CATALOG,
  id_model_gallery_embeddings: CATALOG,
  id_model_text_embeddings: CATALOG,
};

/** Tables in neither list: the merge refuses to run while there are any. */
export function unplannedTables(tables: string[]): string[] {
  return tables.filter((t) => !(t in COPIED) && !(t in SKIPPED));
}
