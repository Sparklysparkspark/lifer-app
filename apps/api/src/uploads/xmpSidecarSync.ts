// Runs writeCaptureMetadata (exif.ts) on every managed original of a capture whenever its
// species, rating, cover status, tags or place name change.
import { pool } from "@lifer/core/db.js";
import { log } from "@lifer/core/lib/log.js";
import { renderFields, renderTemplate, type MetadataFields, type MetadataTemplate } from "@lifer/shared";
import { type PhotoCredits, type SpeciesMetadata, type TemplatedWrites, type XmpSidecarData } from "./exif.js";
import { photoPlaceForRegion } from "../regions/photoPlace.js";
import { getMetadataFields, getMetadataTemplate } from "../settings/metadataSettings.js";
import { captureFacts, templateValues } from "./templateVars.js";
import { getFileWriteSettings } from "../settings/fileWriteSettings.js";
import { writeOriginalMetadata } from "./fileWriting.js";
import { resolveOriginalPaths } from "../storageVolumes/resolve.js";

export interface CaptureTemplates {
  template: MetadataTemplate;
  fields: MetadataFields;
}

/** The user's copyright, Title, Headline, Caption and keyword templates filled for this capture.
 *  `credits` is undefined when they set none, so a write leaves those fields alone. */
export async function captureTemplated(
  userId: string,
  captureId: string,
  saved?: CaptureTemplates,
): Promise<{ credits?: PhotoCredits; fields: TemplatedWrites } | null> {
  const t = saved?.template ?? (await getMetadataTemplate(userId));
  const f = saved?.fields ?? (await getMetadataFields(userId));
  const facts = await captureFacts(captureId);
  if (!facts) return null;
  const values = await templateValues(facts, { multiSpecies: f.multiSpecies });
  const r = renderFields(f, values);
  const credits =
    t.creator || t.copyright || t.credit || t.usageTerms
      ? {
          creator: renderTemplate(t.creator, values),
          copyright: renderTemplate(t.copyright, values),
          credit: renderTemplate(t.credit, values),
          usageTerms: renderTemplate(t.usageTerms, values),
          replaceExisting: t.replaceExisting,
        }
      : undefined;
  return {
    credits,
    fields: {
      title: { value: r.title, rule: f.title.rule },
      headline: { value: r.headline, rule: f.headline.rule },
      caption: { value: r.caption, rule: f.caption.rule },
      keywords: { values: r.keywords, rule: f.keywords.rule },
    },
  };
}

/** A photo's tags less the accepted smart tags (their marker, migration 208). */
const withoutSmartTags = (tags: string[], accepted: Record<string, string>) => {
  const smart = new Set(Object.values(accepted));
  return tags.filter((t) => !smart.has(t));
};

/** `replacePlace`: the capture's region was just changed in Lifer, so the files' location fields
 *  are rewritten to match instead of only filled where empty. `replaceLabel`: the place name was
 *  just changed or removed, so a file's Sublocation is cleared when the capture has none. */
export async function syncCaptureXmpSidecars(
  userId: string,
  captureId: string,
  opts: SyncOptions = {},
): Promise<{ skipped: number }> {
  const settings = await getFileWriteSettings(userId);
  const write = await captureWriteData(userId, captureId, {
    ...opts,
    linked: settings.linkedFolders,
    smartTags: settings.smartTags,
  });
  if (!write) return { skipped: 0 };
  // One file failing (read-only, removed meanwhile) mustn't stop the others being written.
  await Promise.all(
    write.originals.map((o) =>
      writeOriginalMetadata(o.ref, o.managed, { ...write.data, originalId: o.id }, settings).catch((err) =>
        log.warn(
          { captureId, ref: o.ref, err: err instanceof Error ? err.message : err },
          "Couldn't write this capture's metadata into a file",
        ),
      ),
    ),
  );
  return { skipped: write.skipped };
}

// `linked`: linked files are listed too (fileWriting.ts gives them sidecars only). `smartTags`: the
// user's "Write smart tags into photo files" switch; off leaves accepted smart tags out of the files.
type SyncOptions = {
  replacePlace?: boolean;
  replaceLabel?: boolean;
  replaceGps?: boolean;
  linked?: boolean;
  smartTags?: boolean;
};

/** Everything a write puts into a capture's managed files, and those files; null when it has none
 *  (a Lightroom photo in scope counts as none).
 *  `skipped`: files on a drive that isn't connected, so a job can count the photo as not done. */
export async function captureWriteData(
  userId: string,
  asked: string,
  opts: SyncOptions = {},
  saved?: CaptureTemplates,
): Promise<{
  originals: { id: string; ref: string; managed: boolean }[];
  data: XmpSidecarData;
  skipped: number;
} | null> {
  // A RAW-only linked version is a file of its photo, not a version, so it carries the photo's metadata.
  const head = await pool.query<{ id: string }>(
    `SELECT group_capture_id AS id FROM capture_versions WHERE capture_id = $1 AND state = 'linked'
       AND NOT EXISTS (SELECT 1 FROM originals o WHERE o.capture_id = $1 AND o.kind <> 'raw')`,
    [asked],
  );
  const captureId = head.rows[0]?.id ?? asked;
  const originalsRes = await pool.query<{
    id: string;
    ref: string;
    managed: boolean;
    volume_id: string | null;
    volume_relative_path: string | null;
  }>(
    `SELECT id, ref, managed, volume_id, volume_relative_path FROM originals
      WHERE (capture_id = $1 OR capture_id IN (
          SELECT cv.capture_id FROM capture_versions cv WHERE cv.group_capture_id = $1 AND cv.state = 'linked'
            AND NOT EXISTS (SELECT 1 FROM originals vo WHERE vo.capture_id = cv.capture_id AND vo.kind <> 'raw')))
        AND (managed = true OR $2::boolean)
        -- A Lightroom photo kept in step gets its changes through the plugin, never into its files.
        AND NOT EXISTS (SELECT 1 FROM lightroom_photos lp
          JOIN lightroom_catalogs lc USING (user_id, catalog_uuid)
          WHERE lp.capture_id IN ($1, originals.capture_id) AND lc.keep_in_step)`,
    [captureId, opts.linked === true],
  );
  // Where each file is now (a drive can come back under another letter or name); a file on a drive
  // that isn't connected is skipped.
  const resolved = await resolveOriginalPaths(originalsRes.rows);
  const originals = originalsRes.rows.flatMap((o, i) => {
    const ref = resolved[i].path;
    return ref ? [{ id: o.id, ref, managed: o.managed }] : [];
  });
  if (originalsRes.rows.length === 0) return null;

  const captureRes = await pool.query<{
    quality_rating: number | null;
    cull_verdict: string | null;
    taken_at: Date | null;
    lat: number | null;
    lon: number | null;
    camera_model: string | null;
    lens: string | null;
    focal_length_mm: string | null;
    aperture: string | null;
    shutter: string | null;
    iso: number | null;
    species_id: string | null;
    cover_photo_id: string | null;
    tags: string[];
    smart_tags_accepted: Record<string, string>;
    region_id: string | null;
    location_label: string | null;
  }>(
    `SELECT c.quality_rating, c.cull_verdict, c.taken_at, c.lat, c.lon, c.camera_model, c.lens, c.focal_length_mm, c.aperture, c.shutter, c.iso,
            c.species_id, us.cover_photo_id, c.tags, c.smart_tags_accepted, c.region_id, c.location_label
     FROM captures_all c
     LEFT JOIN user_species us ON us.user_id = c.user_id AND us.species_id = c.species_id
     -- Hidden photos included: their files carry Lifer's tags like any other.
     WHERE c.id = $1 AND c.deleted_at IS NULL`,
    [captureId],
  );
  const capture = captureRes.rows[0];
  if (!capture) return null;
  const templated = await captureTemplated(userId, captureId, saved);

  const isCover =
    capture.cover_photo_id != null &&
    (await pool.query(`SELECT 1 FROM photos WHERE id = $1 AND capture_id = $2`, [capture.cover_photo_id, captureId]))
      .rowCount! > 0;

  const speciesRes = await pool.query<SpeciesMetadata>(
    `SELECT s.id, s.common_name AS "commonName", s.scientific_name AS "scientificName", s.taxon_class AS "taxonClass",
            s.taxon_order AS "taxonOrder", s.family, s.aba_code AS "abaCode", s.ebird_code AS "ebirdCode"
     FROM species s WHERE s.id = $1
     UNION ALL
     SELECT s.id, s.common_name AS "commonName", s.scientific_name AS "scientificName", s.taxon_class AS "taxonClass",
            s.taxon_order AS "taxonOrder", s.family, s.aba_code AS "abaCode", s.ebird_code AS "ebirdCode"
     FROM species s JOIN capture_species cs ON cs.species_id = s.id
     -- A photo of another mode keeps its tags for a move back, but its files name no species.
     WHERE cs.capture_id = $2 AND $1::uuid IS NOT NULL`,
    [capture.species_id, captureId],
  );
  const namingStyleRes = await pool.query<{ species_naming_styles: string[] }>(
    `SELECT species_naming_styles FROM users WHERE id = $1`,
    [userId],
  );

  const data: XmpSidecarData = {
    species: speciesRes.rows,
    namingStyles: namingStyleRes.rows[0]?.species_naming_styles ?? [],
    // Unrated in Lifer but rejected in a culling app: the file's own rating stays, so a
    // "Rating -1" reject isn't erased from Lifer's copy.
    rating: capture.quality_rating ?? (capture.cull_verdict === "reject" ? undefined : null),
    isCover,
    takenAt: capture.taken_at,
    // numeric arrives as a string.
    lat: capture.lat != null ? Number(capture.lat) : null,
    lon: capture.lon != null ? Number(capture.lon) : null,
    cameraModel: capture.camera_model,
    lens: capture.lens,
    focalLengthMm: capture.focal_length_mm != null ? Number(capture.focal_length_mm) : null,
    aperture: capture.aperture != null ? Number(capture.aperture) : null,
    shutter: capture.shutter,
    iso: capture.iso,
    // Free-form photo tags, as plain keywords other tools show (exif.ts keeps them apart from
    // the keywords those tools added).
    tags: opts.smartTags ? capture.tags : withoutSmartTags(capture.tags, capture.smart_tags_accepted),
    place: await photoPlaceForRegion(pool, capture.region_id),
    replacePlace: opts.replacePlace,
    replaceGps: opts.replaceGps,
    // Without a name of its own in Lifer, a file's Sublocation (typed in Lightroom) stays.
    locationLabel: capture.location_label ?? (opts.replaceLabel ? null : undefined),
    // Title and caption follow species and place changes, since every change comes through here.
    credits: templated?.credits,
    fields: templated?.fields,
  };
  return { originals, data, skipped: originalsRes.rows.length - originals.length };
}

// Best-effort variant for callers that shouldn't fail on a sidecar write, but where a failure
// should still show up in the logs instead of letting sidecars drift silently.
export async function syncCaptureXmpSidecarsLogged(
  userId: string,
  captureId: string,
  opts: SyncOptions = {},
): Promise<void> {
  try {
    await syncCaptureXmpSidecars(userId, captureId, opts);
  } catch (err) {
    log.warn({ captureId, err: err instanceof Error ? err.message : err }, "Couldn't sync the XMP sidecar");
  }
}
