import type { LifeStage, Sex } from "@lifer/shared";
/** One camera, lens or place with its photo count; the list is capped, so `count` of the matching
 *  total can exceed its length. */
export interface NamedCount {
  name: string;
  count: number;
}

// GET /api/species/:id/encounters: photos vs encounters vs locations summary.
export interface EncountersResponse {
  totalPhotos: number;
  videoCount: number;
  encounterCount: number;
  locationCount: number;
  cameraCount: number;
  lensCount: number;
  locations: NamedCount[];
  cameras: NamedCount[];
  lenses: NamedCount[];
  firstPhotographedAt: string | null;
  lastPhotographedAt: string | null;
}

// GET /api/species/:id/unmatched-raws: RAWs filed under this species with no capture.
export interface UnmatchedRaw {
  id: string;
  filename: string | null;
  fileSize: number;
  addedAt: string;
  previewUrl: string;
  downloadUrl: string;
}

// species.habitat_notes / identification_notes (migration 140) and summary_notes (migration 143).
export interface SpeciesNotes {
  sections: { heading: string; bullets: string[] }[];
  credit?: string | null;
  source_url: string | null;
  revision_id: number | null;
  // Set on text from a source other than Wikipedia (filler pass), shown in its credit line.
  licence?: string;
  licence_url?: string;
}

// GET /api/species/:id returns snake_case SQL rows.
export interface SpeciesDetail {
  species: {
    id: string;
    scientific_name: string;
    common_name: string | null;
    inat_taxon_id: number | null;
    ebird_code: string | null;
    taxon_class: string | null;
    mass_g: string | null;
    wingspan_mm: string | null;
    trophic_niche: string | null;
    primary_lifestyle: string | null;
    nocturnal: boolean | null;
    home_range_km2: string | null;
    depth_min_m: string | null;
    depth_max_m: string | null;
    domestic: boolean | null;
    // IUCN code (EX, EW, CR, EN, VU, LR/cd, NT, LC, DD, NE), from species_traits (migration 129).
    iucn_status: string | null;
    // A caveat to show with it, e.g. a split IUCN still assesses as part of its parent.
    iucn_note: string | null;
    tier: string | null;
    is_other_taxa: boolean;
    kind?: "species" | "hybrid" | "custom";
    // Other Taxa have no trait dataset, so family/order/genus fill their stats box instead.
    family: string | null;
    taxon_order: string | null;
    genus: string | null;
    reference_photo: string | null;
    // Prefers the cached local copy; always render this, not reference_photo.
    reference_photo_url: string | null;
    reference_credit: string | null;
    reference_focal_x: number | string | null;
    reference_focal_y: number | string | null;
    description: string | null;
    description_credit: string | null;
    description_source_url: string | null;
    habitat_description: string | null;
    // Short bullets summarised from the Wikipedia article (migration 140); shown instead of
    // description / habitat_description when present.
    identification_notes?: SpeciesNotes | null;
    habitat_notes?: SpeciesNotes | null;
    // One short paragraph, its sentences as the bullets of one section (migration 143); shown
    // instead of both of the above when present.
    summary_notes?: SpeciesNotes | null;
  };
  captures: SpeciesCapture[];
  userSpecies: {
    state: "collected" | "seen" | null;
    is_target: boolean;
    needs_better_photo?: boolean;
    cover_photo_id: string | null;
    card_crop_x: string | number | null;
    card_crop_y: string | number | null;
    card_crop_size: string | number | null;
    /** A video cover's loop, seconds into the video. */
    cover_clip_start?: string | number | null;
    cover_clip_end?: string | number | null;
    /** Keep sound: the loop has audio, played from the hero's speaker button only. */
    cover_clip_sound?: boolean;
    /** The rendered loop (/api/cover-clips/{key}/video), when it matches the cover. */
    cover_clip_key?: string | null;
    best_quality: number | null;
  } | null;
  referencePhotos: Array<{
    photo_url: string;
    credit: string;
    license: string;
    focal_x: number | string | null;
    focal_y: number | string | null;
    /** The species' own reference photo, shown first already. */
    is_main: boolean;
  }>;
  seasonality: number[] | null;
  weeklyFrequency: number[] | null;
  weeklyRegionName: string | null;
  localTier: string | null;
  isVagrant: boolean;
  isInvasive: boolean;
  endemicCountryName: string | null;
  isArchived: boolean;
  regionBoundaryGeoJson: unknown;
  hotspotRegionName: string | null;
  hotspotAlternatives: Array<{ id: string; name: string }>;
  hotspotDistribution: "widespread" | "clustered" | null;
  hotspots: Array<{
    centroidLat: number;
    centroidLon: number;
    pointCount: number;
    bboxDiagonalKm: number;
    lastSeenYear: number | null;
    distinctYears: number | null;
    recordShare: number;
    isReliable: boolean;
    isSensitive: boolean;
  }>;
}

export interface SpeciesCapture {
  id: string;
  photo_id: string | null;
  width: number | null;
  height: number | null;
  taken_at: string | null;
  /** taken_at is a true instant (see formatTakenAt). */
  taken_at_zoned?: boolean | null;
  camera_model: string | null;
  lens: string | null;
  focal_length_mm: string | null;
  aperture: string | null;
  shutter: string | null;
  iso: number | null;
  quality_rating: number | null;
  tags: string[];
  photo_kind: "image" | "video" | "audio" | null;
  duration_seconds: number | null;
  original_ref: string | null;
  inat_observation_id: string | null;
  original_managed: boolean | null;
  original_kind: string | null;
  original_available: boolean | null;
  // The disconnected external drive holding this original; null when the file is simply missing.
  original_volume_label: string | null;
  // Mount point of that share when Lifer can connect it (desktop), and whether it stopped answering.
  original_share_path: string | null;
  original_not_responding: boolean;
  has_raw_original: boolean;
  raw_ref: string | null;
  region_id: string | null;
  region_name: string | null;
  trip_id?: string | null;
  lat?: number | string | null;
  lon?: number | string | null;
  // Free-text place name nested under region_id ("Prince George" under British Columbia).
  location_label: string | null;
  // How the animal looks (migration 196).
  life_stage?: LifeStage | null;
  sex?: Sex | null;
  plumage?: string | null;
  morph?: string | null;
}

export type PhotoFilter = "all" | "edited" | "raw" | "video";

export function filterBucketFor(c: SpeciesCapture): Exclude<PhotoFilter, "all"> {
  if (c.photo_kind === "video") return "video";
  return c.original_kind === "raw" ? "raw" : "edited";
}

// Full-resolution JPEG original when it's reachable, otherwise the display WebP (browsers can't
// render RAW, and an unavailable original would 404). `renderRaw` (the viewer) shows a RAW at its
// full size too, from the server's render of its full-size embedded JPEG.
export function fullSizeUrl(
  capture: Pick<SpeciesCapture, "photo_id" | "original_ref" | "original_kind" | "original_available">,
  opts: { renderRaw?: boolean } = {},
) {
  if (!capture.photo_id) return null;
  if (capture.original_ref && capture.original_available !== false) {
    if (capture.original_kind === "jpeg") return `/api/photos/${capture.photo_id}/original`;
    if (capture.original_kind === "raw" && opts.renderRaw) return `/api/photos/${capture.photo_id}/full`;
  }
  return `/api/photos/${capture.photo_id}/display`;
}
