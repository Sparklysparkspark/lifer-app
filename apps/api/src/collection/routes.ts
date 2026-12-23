import { createHash, randomBytes } from "node:crypto";
import { taxonomicOrderBy } from "../lib/taxonomicOrder.js";
import { readFile } from "node:fs/promises";
import type { FastifyInstance, FastifyReply } from "fastify";
import { Type } from "typebox";
import type { PoolClient } from "pg";
import { pool } from "@lifer/core/db.js";
import { takenAtLocal } from "../captures/takenAtLocal.js";
import { IdParams, Nullable, Ok, Uuid, notFoundOnInvalidId, replies, withSchemas } from "../lib/schema.js";
import { requireAuth } from "../auth/session.js";
import { photoCountJoin, rawOnlySql, toCollectionItem } from "./collectionItem.js";
import { CollectionCount, CollectionItems, CollectionStats, NotModified } from "./responses.js";
import { markNameChanged } from "../species/speciesSplits.js";
import { syncCaptureXmpSidecarsLogged } from "../uploads/xmpSidecarSync.js";
import { detectDefaultCardCrop } from "../species/detectAndCrop.js";
import {
  obscureSpeciesSql,
  WIDELY_LISTED_COLUMN_SQL,
  ALREADY_OWNED_SQL,
  NOT_ARCHIVED_SQL,
  getObscurityPreferences,
} from "../species/obscurity.js";
import { isValidCrop } from "../lib/crop.js";
import { COVER_CLIP_MAX_SECONDS, COVER_CLIP_MIN_SECONDS, defaultCoverClip } from "@lifer/shared";
import { coverClipsLater } from "./coverClip.js";
import { COVER_CLIP_COLUMNS, coverClipJoin } from "./coverClipSql.js";

// Best-effort re-sync of the previous cover's capture so its "Lifer:Cover" keyword comes off.
export async function syncCoverCaptureXmp(userId: string, photoId: string | null): Promise<void> {
  if (!photoId) return;
  const res = await pool.query<{ capture_id: string }>(`SELECT capture_id FROM photos WHERE id = $1`, [photoId]);
  if (res.rows[0]) await syncCaptureXmpSidecarsLogged(userId, res.rows[0].capture_id);
}

/** Sets a species' featured photo (null un-features it), framing a fresh default crop. False when the
 *  photo isn't one of the user's photos of this species. Shared with the companion-app write route. */
export async function setSpeciesCover(userId: string, speciesId: string, photoId: string | null): Promise<boolean> {
  // Resolve the old cover before overwriting cover_photo_id, to re-sync its sidecar.
  const priorRes = await pool.query<{ cover_photo_id: string | null }>(
    `SELECT cover_photo_id FROM user_species WHERE user_id = $1 AND species_id = $2`,
    [userId, speciesId],
  );
  const priorCoverPhotoId = priorRes.rows[0]?.cover_photo_id ?? null;

  if (photoId === null) {
    await pool.query(
      `UPDATE user_species SET cover_photo_id = NULL, cover_chosen_photo_id = NULL,
         card_crop_x = NULL, card_crop_y = NULL, card_crop_size = NULL, cover_clip_start = NULL, cover_clip_end = NULL,
         cover_clip_sound = false
       WHERE user_id = $1 AND species_id = $2`,
      [userId, speciesId],
    );
    await syncCoverCaptureXmp(userId, priorCoverPhotoId);
    coverClipsLater(userId);
    return true;
  }
  // Confirm this photo belongs to a capture the user owns, for this species: its main one or
  // one it also features.
  const ownershipRes = await pool.query<{
    capture_id: string;
    display_path: string | null;
    x: string | null;
    y: string | null;
    size: string | null;
    kind: string;
    duration: number | null;
  }>(
    `SELECT c.id AS capture_id, p.display_path, p.card_crop_x AS x, p.card_crop_y AS y, p.card_crop_size AS size,
       p.kind, p.duration_seconds::float8 AS duration
     FROM photos p
     JOIN captures c ON c.id = p.capture_id
     WHERE p.id = $1 AND c.user_id = $2
       AND (c.species_id = $3
            OR EXISTS (SELECT 1 FROM capture_species cs WHERE cs.capture_id = c.id AND cs.species_id = $3))`,
    [photoId, userId, speciesId],
  );
  if (ownershipRes.rows.length === 0) return false;

  // The saved crop was framed for the old cover: use the photo's own crop, else try an automatic
  // crop centered on the subject. A detection miss leaves the plain center crop.
  const { display_path: displayPath, x, y, size, kind, duration } = ownershipRes.rows[0];
  const defaultCrop =
    x != null
      ? { x, y, size }
      : displayPath
        ? await readFile(displayPath)
            .then((buf) => detectDefaultCardCrop(buf, { priority: "interactive" }))
            .catch(() => null)
        : null;
  // A video cover starts looping a few seconds from its poster frame; the person can pick another stretch.
  const clip = kind === "video" ? defaultCoverClip(duration) : null;
  await pool.query(
    `UPDATE user_species SET cover_photo_id = $1, cover_chosen_photo_id = $1,
       card_crop_x = $2, card_crop_y = $3, card_crop_size = $4, cover_clip_start = $7, cover_clip_end = $8,
       cover_clip_sound = false
     WHERE user_id = $5 AND species_id = $6`,
    [
      photoId,
      defaultCrop?.x ?? null,
      defaultCrop?.y ?? null,
      defaultCrop?.size ?? null,
      userId,
      speciesId,
      clip?.start ?? null,
      clip?.end ?? null,
    ],
  );
  coverClipsLater(userId);
  await syncCoverCaptureXmp(userId, priorCoverPhotoId);
  await syncCaptureXmpSidecarsLogged(userId, ownershipRes.rows[0].capture_id);
  return true;
}

// Species a downloaded pack covers, computed once per request instead of SPECIES_UNLOCKED_SQL's
// two EXISTS subqueries per catalog row, then the candidates COLLECTION_WHERE filters ($1 is the
// user). Same logic as obscurity.ts's SPECIES_UNLOCKED_SQL, except for hand-imported species,
// which COLLECTION_WHERE counts per user through their additions.
export const UNLOCKED_SPECIES_CTE = `pack_named AS MATERIALIZED (
  SELECT r.id, dp.region, dp.taxon FROM downloaded_packs dp JOIN regions r ON r.name = dp.region
),
pack_regions AS MATERIALIZED (
  -- The handful of regions a downloaded pack covers, resolved first so region_species is read
  -- through its (region_id, species_id) key instead of scanned in full. Walks down from each
  -- pack's named region rather than resolving every region up to its country.
  SELECT r2.id AS region_id, c.taxon
  FROM (
    SELECT id, region, taxon FROM pack_named
    UNION SELECT k.id, n.region, n.taxon FROM pack_named n JOIN regions k ON k.parent_id = n.id
    UNION SELECT g.id, n.region, n.taxon FROM pack_named n JOIN regions k ON k.parent_id = n.id JOIN regions g ON g.parent_id = k.id
  ) c
  JOIN regions r2 ON r2.id = c.id
  LEFT JOIN regions parent2 ON parent2.id = r2.parent_id
  LEFT JOIN regions grand2 ON grand2.id = parent2.parent_id
  -- The country: the region, its parent, or for a grouped province its grandparent.
  WHERE c.region = (
    CASE WHEN COALESCE(array_length(parent2.external_codes, 1), 0) = 0 THEN r2.name
         WHEN COALESCE(array_length(grand2.external_codes, 1), 0) = 0 THEN parent2.name
         ELSE grand2.name END
  )
),
unlocked AS (
  SELECT rs2.species_id
  FROM region_species rs2
  JOIN pack_regions pr ON pr.region_id = rs2.region_id
  -- The ANY(ARRAY(...)) is what makes the planner use the region_id index here.
  WHERE rs2.region_id = ANY (ARRAY(SELECT region_id FROM pack_regions))
    -- Only a one-taxon pack looks the species up; most packs cover every taxon.
    AND (pr.taxon IS NULL OR EXISTS (SELECT 1 FROM species s2 WHERE s2.id = rs2.species_id AND s2.taxon_class = pr.taxon))
  UNION
  SELECT szs.species_id
  FROM sea_zone_species szs
  JOIN sea_zones sz ON sz.id = szs.sea_zone_id
  JOIN downloaded_packs dp2 ON dp2.region = sz.name
),
-- Every species COLLECTION_WHERE could keep, so the catalog is read by key, not scanned.
candidates AS (
  SELECT species_id FROM unlocked
  UNION SELECT species_id FROM user_species WHERE user_id = $1
  UNION SELECT species_id FROM region_species_user_added WHERE user_id = $1
  UNION SELECT species_id FROM sea_zone_species_user_added WHERE user_id = $1
)`;

export const COLLECTION_WHERE = (maxDepthM: number) => `
  WHERE (($2::text[] IS NULL) OR ($2 @> ARRAY['other-taxa']::text[] AND s.is_other_taxa = true) OR s.taxon_class = ANY($2)) AND COALESCE(t.fully_extinct, false) = false
    AND ($3 = false OR ${ALREADY_OWNED_SQL} OR NOT ${obscureSpeciesSql(maxDepthM)})
    AND ${NOT_ARCHIVED_SQL}
    AND (${ALREADY_OWNED_SQL} OR s.id IN (SELECT species_id FROM unlocked)
      -- One you added to a checklist yourself counts even without its pack (regions/checklistAdditions.ts).
      -- Hand-imported species are additions too, so another user's imports stay out of your list.
      OR s.id IN (SELECT species_id FROM region_species_user_added WHERE user_id = $1)
      OR s.id IN (SELECT species_id FROM sea_zone_species_user_added WHERE user_id = $1))`;

// state: collected (user_species row with state='collected'), seen (state='seen'), else unseen.
// ?taxon= filters by species.taxon_class.
export function collectionQuerySql(maxDepthM: number): string {
  return `WITH
    -- Every distinct calendar year this user has ANY real capture of each species (not just the
    -- first-ever one), for "big year" style filters. From captures, not captures_all: a trashed
    -- photo shouldn't count as "found this year" any more than it counts as a cover photo.
    years AS (
      SELECT cy.species_id, array_agg(DISTINCT EXTRACT(YEAR FROM ${takenAtLocal("cy")})::int) AS captured_years
      FROM captures cy
      WHERE cy.user_id = $1 AND cy.species_id IS NOT NULL AND cy.taken_at IS NOT NULL
      GROUP BY cy.species_id
    ),
    ${UNLOCKED_SPECIES_CTE}
    SELECT
      s.id AS species_id,
      s.scientific_name,
      s.common_name,
      s.aba_code,
      s.ebird_code,
      s.taxon_class,
      s.family,
      s.taxon_order,
      s.reference_photo,
      s.reference_credit,
      s.reference_thumb_path IS NOT NULL AS has_reference_thumb,
      s.reference_focal_x,
      s.reference_focal_y,
      s.is_other_taxa,
      s.kind,
      s.inat_iconic_taxon,
      r.tier,
      r.tier_reason,
      uto.tier AS override_tier,
      t.endemic_country_iso3,
      t.endemic_region_label,
      t.occurrence_count,
      ${WIDELY_LISTED_COLUMN_SQL} AS widely_listed,
      t.last_occurrence_year,
      t.depth_min_m,
      us.state,
      us.is_target,
      us.needs_better_photo,
      us.was_ghost_when_collected,
      us.was_lost_when_collected,
      us.cover_photo_id,
      us.card_crop_x,
      us.card_crop_y,
      us.card_crop_size,
      -- A trashed capture doesn't clear cover_photo_id (only purging it does): gating on cc.id
      -- (the trash-excluding captures view) stops a card keeping a soft-deleted cover photo.
      (p.thumb_path IS NOT NULL AND cc.id IS NOT NULL) AS has_cover_photo,
      sv.label AS cover_volume_label,
      ${COVER_CLIP_COLUMNS},
      (us.state = 'seen' AND EXISTS (SELECT 1 FROM captures ch JOIN photos hp ON hp.id = ch.current_photo_id
         WHERE ch.user_id = $1 AND ch.species_id = s.id AND hp.kind = 'audio')) AS heard,
      -- COALESCE so a species you don't own (state NULL) skips the lookup.
      (COALESCE(us.state = 'collected', false) AND COALESCE((SELECT bool_and(sc.identification_state = 'suggested') FROM captures sc
         WHERE sc.user_id = $1 AND sc.species_id = s.id), false)) AS suggested,
      ${rawOnlySql("$1")} AS raw_only,
      y.captured_years,
      pc.photo_count
    FROM candidates cand
    JOIN species s ON s.id = cand.species_id
    LEFT JOIN species_rarity r ON r.species_id = s.id
    LEFT JOIN user_tier_overrides uto ON uto.user_id = $1 AND uto.species_id = s.id AND uto.region_id IS NULL
    LEFT JOIN species_traits t ON t.species_id = s.id
    LEFT JOIN user_species us ON us.user_id = $1 AND us.species_id = s.id
    LEFT JOIN photos p ON p.id = us.cover_photo_id
    LEFT JOIN captures cc ON cc.id = p.capture_id
    LEFT JOIN originals o ON o.capture_id = p.capture_id AND o.kind = 'jpeg'
    LEFT JOIN storage_volumes sv ON sv.id = o.volume_id
    ${coverClipJoin("$1")}
    LEFT JOIN user_archived_species uas ON uas.user_id = $1 AND uas.species_id = s.id
    LEFT JOIN years y ON y.species_id = s.id
    ${photoCountJoin("$1")}
    ${COLLECTION_WHERE(maxDepthM)}
    ORDER BY ${taxonomicOrderBy()}`;
}

export function collectionCountSql(maxDepthM: number): string {
  return `WITH ${UNLOCKED_SPECIES_CTE}
    SELECT
      count(*) AS total,
      count(*) FILTER (WHERE us.state = 'collected') AS collected,
      count(*) FILTER (WHERE us.state = 'seen') AS seen,
      -- Collected only through photos Lifer filed itself: counted, and marked until confirmed.
      count(*) FILTER (WHERE COALESCE(us.state = 'collected', false) AND (SELECT bool_and(sc.identification_state = 'suggested')
        FROM captures sc WHERE sc.user_id = $1 AND sc.species_id = s.id)) AS suggested
    FROM candidates cand
    JOIN species s ON s.id = cand.species_id
    LEFT JOIN species_traits t ON t.species_id = s.id
    LEFT JOIN user_species us ON us.user_id = $1 AND us.species_id = s.id
    LEFT JOIN user_archived_species uas ON uas.user_id = $1 AND uas.species_id = s.id
    ${COLLECTION_WHERE(maxDepthM)}`;
}

// New per process, so a restart (new code, new config) never answers 304 for an old body.
const BOOT_ID = randomBytes(6).toString("hex");

interface CollectionVersion {
  notModified: boolean;
  client: PoolClient;
  release: () => void;
  etag: string | null;
  /** Writes were in flight, so this tag is unlikely to be asked for again. */
  writing: boolean;
}

// Weak ETag for the collection views. collection_data_version (migration 111) is bumped by a
// statement trigger on every table these queries read. It's read before the snapshot is taken,
// and the snapshot's in-progress transactions go into the tag too, so a write that bumped the
// version but hadn't committed yet can't leave an old body cached under the final tag. The
// returned client holds that REPEATABLE READ snapshot for the data query that follows. Without a
// reply it only computes the tag (a background warm-up).
export async function collectionVersion(
  reply: FastifyReply | null,
  ifNoneMatch: string | undefined,
  params: unknown[],
): Promise<CollectionVersion> {
  const seq = await pool
    .query<{ v: string }>(
      `SELECT CASE WHEN is_called THEN last_value ELSE 0 END::text AS v FROM collection_data_version`,
    )
    .catch(() => null);
  const client = await pool.connect();
  const release = () => {
    client
      .query("COMMIT")
      .catch(() => {})
      .finally(() => client.release());
  };
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const snap = await client.query<{ xip: string | null }>(
      `SELECT string_agg(x::text, '.' ORDER BY x::text) AS xip FROM pg_snapshot_xip(pg_current_snapshot()) x`,
    );
    const writing = !!snap.rows[0].xip;
    if (!seq) return { notModified: false, client, release, etag: null, writing };
    const tag = createHash("sha256")
      .update(JSON.stringify([BOOT_ID, seq.rows[0].v, snap.rows[0].xip, ...params]))
      .digest("base64url")
      .slice(0, 22);
    const etag = `W/"c-${tag}"`;
    reply?.header("ETag", etag);
    reply?.header("Cache-Control", "private, no-cache");
    const matches = !!ifNoneMatch && ifNoneMatch.split(",").some((t) => t.trim() === etag);
    if (matches) {
      release();
      return { notModified: true, client, release: () => {}, etag, writing };
    }
    return { notModified: false, client, release, etag, writing };
  } catch (err) {
    release();
    throw err;
  }
}

const TaxonQuery = Type.Object({
  taxon: Type.Optional(Type.String({ description: "Comma-separated taxon classes, e.g. aves,mammalia" })),
});
const speciesNotFound = notFoundOnInvalidId("Species not found");
// Percent of the photo, the same bounds as lib/crop.ts isValidCrop.
const Percent = Type.Number({ minimum: 0, maximum: 100 });

export async function collectionRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.get(
    "/collection",
    {
      preValidation: requireAuth,
      schema: { querystring: TaxonQuery, response: { ...replies(CollectionItems), 304: NotModified } },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const taxa = request.query.taxon ? request.query.taxon.split(",").filter(Boolean) : null;
      const { hideObscure, maxDepthM } = await getObscurityPreferences(userId);

      const version = await collectionVersion(reply, request.headers["if-none-match"], [
        "list",
        userId,
        taxa,
        hideObscure,
        maxDepthM,
      ]);
      if (version.notModified) return reply.code(304).send();

      const res = await version.client
        .query(collectionQuerySql(maxDepthM), [userId, taxa, hideObscure])
        .finally(() => version.release());

      const items = await markNameChanged(
        userId,
        res.rows.map((row) => toCollectionItem(row, maxDepthM)),
      );

      return { items };
    },
  );

  // GET /collection's counts only, so the header can show a total before the list loads.
  app.get(
    "/collection/count",
    {
      preValidation: requireAuth,
      schema: { querystring: TaxonQuery, response: { ...replies(CollectionCount), 304: NotModified } },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const taxa = request.query.taxon ? request.query.taxon.split(",").filter(Boolean) : null;
      const { hideObscure, maxDepthM } = await getObscurityPreferences(userId);

      const version = await collectionVersion(reply, request.headers["if-none-match"], [
        "count",
        userId,
        taxa,
        hideObscure,
        maxDepthM,
      ]);
      if (version.notModified) return reply.code(304).send();

      const res = await version.client
        .query<{ total: string; collected: string; seen: string; suggested: string }>(collectionCountSql(maxDepthM), [
          userId,
          taxa,
          hideObscure,
        ])
        .finally(() => version.release());
      const row = res.rows[0];
      return {
        total: Number(row.total),
        collected: Number(row.collected),
        seen: Number(row.seen),
        suggestedCount: Number(row.suggested),
      };
    },
  );

  // Totals collected by tier, by family and by year. With ?regionId=, the tiers are each species'
  // local tier there, counting only species you've photographed in that region: a bird common
  // overall can be a rare find locally.
  app.get(
    "/collection/stats",
    {
      preValidation: requireAuth,
      schema: {
        querystring: Type.Object({ regionId: Type.Optional(Uuid({ description: "Count local tiers here" })) }),
        response: replies(CollectionStats),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const regionId = request.query.regionId ?? null;

      const totalRes = await pool.query(
        `SELECT COUNT(*)::int AS total FROM user_species WHERE user_id = $1 AND state = 'collected'`,
        [userId],
      );

      const byTierRes = regionId
        ? await pool.query<{ tier: string; count: number }>(
            `WITH RECURSIVE region_tree AS (
               SELECT id FROM regions WHERE id = $2
               UNION ALL
               SELECT r.id FROM regions r JOIN region_tree rt ON r.parent_id = rt.id
             )
             -- The user's own tier first, as on the region's checklist.
             SELECT COALESCE(
                      (SELECT o.tier FROM user_tier_overrides o
                        WHERE o.user_id = $1 AND o.species_id = us.species_id AND (o.region_id = $2 OR o.region_id IS NULL)
                        ORDER BY o.region_id NULLS LAST LIMIT 1),
                      rs.local_tier, 'unrated') AS tier, COUNT(*)::int AS count
               FROM user_species us
               LEFT JOIN region_species rs ON rs.species_id = us.species_id AND rs.region_id = $2
              WHERE us.user_id = $1 AND us.state = 'collected'
                AND EXISTS (SELECT 1 FROM captures c WHERE c.user_id = $1 AND c.species_id = us.species_id
                              AND c.region_id IN (SELECT id FROM region_tree))
              GROUP BY 1`,
            [userId, regionId],
          )
        : await pool.query<{ tier: string; count: number }>(
            `SELECT COALESCE(uto.tier, r.tier, 'unrated') AS tier, COUNT(*)::int AS count
             FROM user_species us
             LEFT JOIN species_rarity r ON r.species_id = us.species_id
             LEFT JOIN user_tier_overrides uto ON uto.user_id = $1 AND uto.species_id = us.species_id AND uto.region_id IS NULL
             WHERE us.user_id = $1 AND us.state = 'collected'
             GROUP BY 1`,
            [userId],
          );

      // The regions you've photographed in (and the ones they're in) that have local tiers.
      const tierRegionsRes = await pool.query<{ id: string; name: string }>(
        `WITH RECURSIVE up AS (
           SELECT DISTINCT region_id AS id FROM captures WHERE user_id = $1 AND region_id IS NOT NULL
           UNION
           SELECT r.parent_id FROM regions r JOIN up ON r.id = up.id WHERE r.parent_id IS NOT NULL
         )
         SELECT r.id, r.name FROM regions r
          WHERE r.id IN (SELECT id FROM up)
            AND EXISTS (SELECT 1 FROM region_species rs WHERE rs.region_id = r.id AND rs.local_tier IS NOT NULL)
          ORDER BY r.name`,
        [userId],
      );

      const byFamilyRes = await pool.query<{ family: string | null; count: number }>(
        `SELECT s.family, COUNT(*)::int AS count
       FROM user_species us
       JOIN species s ON s.id = us.species_id
       WHERE us.user_id = $1 AND us.state = 'collected'
       GROUP BY s.family
       ORDER BY count DESC, s.family ASC`,
        [userId],
      );

      const byYearRes = await pool.query<{ year: number; count: number }>(
        `SELECT EXTRACT(YEAR FROM us.first_collected)::int AS year, COUNT(*)::int AS count
       FROM user_species us
       WHERE us.user_id = $1 AND us.state = 'collected' AND us.first_collected IS NOT NULL
       GROUP BY year
       ORDER BY year ASC`,
        [userId],
      );

      const byTier = {
        common: 0,
        occasional: 0,
        uncommon: 0,
        rare: 0,
        epic: 0,
        legendary: 0,
        unrated: 0,
      };
      for (const row of byTierRes.rows) byTier[row.tier as keyof typeof byTier] = row.count;

      return {
        totalCollected: totalRes.rows[0].total,
        byTier,
        byFamily: byFamilyRes.rows.map((r) => ({ family: r.family ?? "Unknown", count: r.count })),
        byYear: byYearRes.rows.map((r) => ({ year: r.year, count: r.count })),
        tierRegions: tierRegionsRes.rows,
      };
    },
  );

  app.patch(
    "/species/:id/cover",
    {
      preValidation: requireAuth,
      config: speciesNotFound,
      schema: {
        params: IdParams,
        // null un-features the species (the Gallery's featured toggle).
        body: Type.Object({ photoId: Nullable(Uuid()) }, { additionalProperties: false }),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const ok = await setSpeciesCover(request.user!.id, request.params.id, request.body.photoId);
      if (!ok) return reply.code(403).send({ error: "That photo doesn't belong to you for this species" });
      return { ok: true };
    },
  );

  app.patch(
    "/species/:id/card-crop",
    {
      preValidation: requireAuth,
      config: speciesNotFound,
      schema: {
        params: IdParams,
        // Either `reset: true`, or all of x, y and size (checked below, since reset makes them optional).
        // `photoId`: a photo other than the featured one, as on a trip or album card, keeps its own crop.
        body: Type.Object(
          {
            x: Type.Optional(Percent),
            y: Type.Optional(Percent),
            size: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 100 })),
            reset: Type.Optional(Type.Boolean()),
            photoId: Type.Optional(Uuid()),
            // A video cover's loop, seconds into the video; sent with the crop, both or neither.
            clipStart: Type.Optional(Type.Number({ minimum: 0 })),
            clipEnd: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
            // Keep the video's sound in the loop, for the species page's speaker button. Cards stay silent.
            clipSound: Type.Optional(Type.Boolean()),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const { id: speciesId } = request.params;
      const { x, y, size, reset, photoId, clipStart, clipEnd, clipSound } = request.body;
      const userId = request.user!.id;

      if (!reset && !isValidCrop(x, y, size)) {
        return reply.code(400).send({ error: "x, y, size must be numbers; x/y in [0,100], size in (0,100]" });
      }
      const clip = clipStart != null || clipEnd != null;
      if (
        clip &&
        (clipStart == null ||
          clipEnd == null ||
          clipEnd - clipStart > COVER_CLIP_MAX_SECONDS + 0.01 ||
          clipEnd - clipStart < Math.min(COVER_CLIP_MIN_SECONDS, clipEnd) - 0.01)
      ) {
        return reply.code(400).send({
          error: `clipStart and clipEnd go together, ${COVER_CLIP_MIN_SECONDS} to ${COVER_CLIP_MAX_SECONDS} s apart`,
        });
      }
      const crop = reset ? [null, null, null] : [x, y, size];

      const coverRes = await pool.query<{ cover_photo_id: string | null }>(
        `SELECT cover_photo_id FROM user_species WHERE user_id = $1 AND species_id = $2`,
        [userId, speciesId],
      );
      const coverPhotoId = coverRes.rows[0]?.cover_photo_id ?? null;

      if (photoId && photoId !== coverPhotoId) {
        const res = await pool.query(
          `UPDATE photos p SET card_crop_x = $1, card_crop_y = $2, card_crop_size = $3
           FROM captures c
           WHERE p.id = $4 AND c.id = p.capture_id AND c.user_id = $5
             AND (c.species_id = $6
                  OR EXISTS (SELECT 1 FROM capture_species cs WHERE cs.capture_id = c.id AND cs.species_id = $6))`,
          [...crop, photoId, userId, speciesId],
        );
        if (res.rowCount === 0)
          return reply.code(403).send({ error: "That photo doesn't belong to you for this species" });
        return { ok: true };
      }

      // The featured photo's crop lives on user_species alone, so a stale per-photo one goes. A loop
      // is kept only for a video cover, and within the video.
      const res = await pool.query(
        `UPDATE user_species us SET card_crop_x = $1, card_crop_y = $2, card_crop_size = $3,
           cover_clip_start = CASE WHEN $7::numeric IS NULL THEN us.cover_clip_start ELSE $7 END,
           cover_clip_end = CASE WHEN $7::numeric IS NULL THEN us.cover_clip_end ELSE $8 END,
           cover_clip_sound = COALESCE($9::boolean, us.cover_clip_sound)
         WHERE us.user_id = $4 AND us.species_id = $5 AND (us.cover_photo_id IS NOT NULL OR $6)
           AND ($7::numeric IS NULL OR EXISTS (SELECT 1 FROM photos p WHERE p.id = us.cover_photo_id AND p.kind = 'video'
             AND (p.duration_seconds IS NULL OR $7 < p.duration_seconds)))`,
        [
          ...crop,
          userId,
          speciesId,
          !!reset,
          clip ? clipStart : null,
          clip ? clipEnd : null,
          clip ? (clipSound ?? null) : null,
        ],
      );
      if (res.rowCount === 0) {
        if (clip) return reply.code(400).send({ error: "The cover isn't a video, or the loop starts past its end" });
        return reply.code(404).send({ error: "No cover photo set for this species yet" });
      }
      coverClipsLater(userId);
      await pool.query(
        `UPDATE photos SET card_crop_x = NULL, card_crop_y = NULL, card_crop_size = NULL
         WHERE id = $1 AND card_crop_x IS NOT NULL`,
        [coverPhotoId],
      );
      return { ok: true };
    },
  );
}
