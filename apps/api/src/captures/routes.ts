// Capture edits: species tags, reassigning, date, location, rating and appearance. Removing a
// capture never touches its original file, only Lifer's records and generated derivatives.
import { APPEARANCE_TEXT_MAX, LIFE_STAGES, SEXES, appearanceText, dateOnlyToTakenAt } from "@lifer/shared";
import { takenAtLocal } from "./takenAtLocal.js";
import { fillSequence } from "./appearanceSequence.js";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { Type } from "typebox";
import { pool, withTransaction } from "@lifer/core/db.js";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { IdParams, Nullable, Ok, Uuid, notFoundOnInvalidId, replies, withSchemas } from "../lib/schema.js";
import { requireScope } from "../auth/session.js";
import { syncCaptureXmpSidecarsLogged } from "../uploads/xmpSidecarSync.js";
import { invalidateUserVectors } from "@lifer/core/species/embeddings.js";
import { ensureDefaultCardCropLater } from "../collection/defaultCardCrop.js";
import { moveManagedOriginalToSpeciesFolder } from "../uploads/routes.js";
import { moveToFolder } from "@lifer/core/lib/safeFs.js";
import { cleanupStaleUserSpecies, followFirstCollected, markCollected } from "../lib/userSpecies.js";
import { followPlaceChange } from "../uploads/reorganizeOriginals.js";
import { captureTagRoutes } from "./tags.js";
import { PLACE_NAME_MAX, capturePlaceRoutes } from "./places.js";
import { trashRoutes } from "./trash.js";
import { hiddenCaptureRoutes } from "./hidden.js";
import { captureVersionRoutes } from "./versions.js";
import { speciesSuggestRoutes } from "./suggest.js";
import { queueRecheck, recheckRoutes } from "./recheck.js";
import { takenAtShiftRoutes } from "./takenAtShift.js";
import { MoveModeError, moveToMode } from "./moveMode.js";
import { moveModeRoutes } from "./moveModeRoutes.js";
import { followCopies } from "../uploads/filingQueue.js";
import {
  PLACE_MAX,
  SYNC_PLACE_MAX,
  applyLocation,
  locationJobRunningFor,
  locationRoutes,
  startLocationJob,
} from "./locationHistory.js";

interface SpeciesRow {
  id: string;
  common_name: string | null;
  scientific_name: string;
  taxon_class: string | null;
  family: string | null;
  aba_code: string | null;
  ebird_code: string | null;
}

/** Corrects a capture's primary species: moves managed originals into the new species' folder,
 *  moves collected state, and rewrites the embedded species metadata. Shared by the reassign
 *  route and split re-filing (species/speciesSplits.ts). */
export async function reassignCaptureSpecies(
  userId: string,
  captureId: string,
  speciesId: string,
  log: { error: (obj: object, msg: string) => void },
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const captureRes = await pool.query<{ species_id: string; current_photo_id: string | null; taken_at: string | null }>(
    `SELECT species_id, current_photo_id, ${takenAtLocal("c")} AS taken_at FROM captures c WHERE id = $1 AND user_id = $2`,
    [captureId, userId],
  );
  const capture = captureRes.rows[0];
  if (!capture) return { ok: false, status: 404, error: "Capture not found" };
  if (capture.species_id === speciesId) return { ok: false, status: 400, error: "That's already this photo's species" };

  const newSpeciesRes = await pool.query<SpeciesRow>(
    `SELECT id, common_name, scientific_name, taxon_class, family FROM species WHERE id = $1`,
    [speciesId],
  );
  const newSpecies = newSpeciesRes.rows[0];
  if (!newSpecies) return { ok: false, status: 400, error: "Unknown species" };

  // Versions linked under this photo are the same shot, so their species and files follow it.
  const versionIds = (
    await pool.query<{ capture_id: string }>(
      `SELECT capture_id FROM capture_versions WHERE group_capture_id = $1 AND user_id = $2 AND state = 'linked'`,
      [captureId, userId],
    )
  ).rows.map((r) => r.capture_id);
  const originalsRes = await pool.query<{ id: string }>(`SELECT id FROM originals WHERE capture_id = ANY($1::uuid[])`, [
    [captureId, ...versionIds],
  ]);
  // Files move first (each within the folder it was filed under: the library, its drive or its
  // trip's folder), then DB changes commit together; a failed transaction moves the files back
  // so no original is left where its row doesn't point.
  const moved: Array<{ id: string; from: string; to: string; volumeRelativePath: string | null }> = [];
  const undoMoves = async () => {
    for (const m of moved.reverse()) {
      await moveToFolder(m.to, path.dirname(m.from), path.basename(m.from)).catch((err) =>
        log.error({ err, from: m.to, to: m.from }, "Couldn't move an original back after a failed reassign"),
      );
    }
  };
  try {
    for (const original of originalsRes.rows) {
      const move = await moveManagedOriginalToSpeciesFolder(userId, original.id, newSpecies.id);
      if (move) moved.push({ id: original.id, ...move });
    }
  } catch (err) {
    await undoMoves();
    throw err;
  }

  const oldSpeciesId = capture.species_id;
  let coverMoved: boolean;
  try {
    coverMoved = await withTransaction(async (client) => {
      // One user's reassigns run in turn: a bulk move sends several at once, and their user_species
      // updates would otherwise deadlock each other.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('reassign:' || $1))`, [userId]);
      for (const m of moved) {
        // A file on a drive or library root keeps its volume; its path on it follows the move.
        await client.query(
          `UPDATE originals SET ref = $1, volume_relative_path = COALESCE($2, volume_relative_path) WHERE id = $3`,
          [m.to, m.volumeRelativePath, m.id],
        );
      }
      // Choosing a species is confirming it, whatever filed the photo before.
      await client.query(
        `UPDATE captures SET species_id = $1, identification_state = 'confirmed', suggestion_percent = NULL WHERE id = $2`,
        [speciesId, captureId],
      );
      await client.query(
        `UPDATE captures_all SET species_id = $1, identification_state = 'confirmed', suggestion_percent = NULL
          WHERE id = ANY($2::uuid[]) AND user_id = $3`,
        [speciesId, versionIds, userId],
      );
      await markCollected(client, userId, speciesId, capture.current_photo_id, capture.taken_at);
      // If the old species' cover becomes the new species' cover, its framing comes with it.
      await client.query(
        `UPDATE user_species ns SET card_crop_x = os.card_crop_x, card_crop_y = os.card_crop_y, card_crop_size = os.card_crop_size
         FROM user_species os
         WHERE ns.user_id = $1 AND ns.species_id = $2 AND ns.cover_photo_id = $4 AND ns.card_crop_x IS NULL
           AND os.user_id = $1 AND os.species_id = $3 AND os.cover_photo_id = $4 AND os.card_crop_x IS NOT NULL`,
        [userId, speciesId, oldSpeciesId, capture.current_photo_id],
      );
      // The old species may have had only this capture backing it.
      return cleanupStaleUserSpecies(client, userId, oldSpeciesId, capture.current_photo_id);
    });
  } catch (err) {
    await undoMoves();
    throw err;
  }
  invalidateUserVectors(userId);
  if (coverMoved) ensureDefaultCardCropLater(userId, oldSpeciesId);
  // A new cover with no framing to carry over is framed on the animal, like any first photo.
  ensureDefaultCardCropLater(userId, speciesId);

  for (const id of [captureId, ...versionIds]) await syncCaptureXmpSidecarsLogged(userId, id);
  // Copies on other drives follow their files, with the sidecars just written.
  await followCopies(
    pool,
    moved.map((m) => m.id),
  );
  return { ok: true };
}

/** Giving a photo of another mode a species is Move to Wildlife with it (moveMode.ts). Callers
 *  wanting Undo use POST /captures/move-mode, which returns the token. */
async function moveIntoWildlife(
  userId: string,
  captureId: string,
  speciesId: string,
  reply: FastifyReply,
  status: 200 | 201,
) {
  try {
    await moveToMode(userId, [captureId], "wildlife", speciesId);
  } catch (err) {
    if (err instanceof MoveModeError) return reply.code(400).send({ error: err.message, code: err.code });
    throw err;
  }
  return reply.code(status).send({ ok: true });
}

const SpeciesBody = Type.Object({ speciesId: Uuid() }, { additionalProperties: false });
const captureNotFound = notFoundOnInvalidId("Capture not found");

const MAX_LOCATION_BATCH = 5000;

/** Sets the region and/or location label of this user's captures; a field left undefined stays
 *  as it is. Trashed captures are skipped by the `captures` view. Returns how many changed. */
async function setCaptureLocation(
  userId: string,
  captureIds: string[],
  regionId: string | null | undefined,
  locationLabel: string | null | undefined,
): Promise<number> {
  const res = await pool.query<{ id: string }>(
    `UPDATE captures SET
       region_id = CASE WHEN $4::boolean THEN $1 ELSE region_id END,
       location_label = CASE WHEN $5::boolean THEN $2 ELSE location_label END
     WHERE id = ANY($3::uuid[]) AND user_id = $6
     RETURNING id`,
    [
      regionId ?? null,
      locationLabel?.trim() || null,
      captureIds,
      regionId !== undefined,
      locationLabel !== undefined,
      userId,
    ],
  );
  // The files' province, country and place name follow the change, and with place folders
  // in the folder layout so do their folders. In the background: exiftool is slow.
  if (regionId !== undefined || locationLabel !== undefined) {
    await followPlaceChange(
      userId,
      res.rows.map((r) => r.id),
      { replacePlace: !!regionId, replaceLabel: locationLabel !== undefined },
    );
  }
  // A new region changes which species suit the photos still waiting as suggestions.
  if (regionId)
    queueRecheck(
      userId,
      res.rows.map((r) => r.id),
    );
  return res.rows.length;
}

export async function captureRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  // Tags a second species in a photo (a hawk catching a fish). It counts as collected too.
  // A connected app's imports.write key may add (never remove) species on photos it imported itself.
  app.post(
    "/captures/:id/species",
    {
      preValidation: requireScope("photos.write", ["imports.write"], { missingScope403: true }),
      config: captureNotFound,
      schema: { params: IdParams, body: SpeciesBody, response: replies(Ok, 201) },
    },
    async (request, reply) => {
      const { id: captureId } = request.params;
      const { speciesId } = request.body;
      const userId = request.user!.id;

      const captureRes = await pool.query<{
        species_id: string | null;
        current_photo_id: string | null;
        taken_at: string | null;
        imported_by_key_id: string | null;
      }>(
        `SELECT species_id, current_photo_id, ${takenAtLocal("c")} AS taken_at, imported_by_key_id FROM captures_all c
          WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL AND hidden_at IS NULL`,
        [captureId, userId],
      );
      const capture = captureRes.rows[0];
      if (!capture) return reply.code(404).send({ error: "Capture not found" });
      // On the desktop the gate lets any app key through to here, so every key is held to its own imports.
      const keyLimited =
        request.apiKeyId !== undefined && (SINGLE_USER_MODE || !request.apiKeyScopes?.includes("photos.write"));
      if (keyLimited && capture.imported_by_key_id !== request.apiKeyId) {
        return reply.code(403).send({ error: "This key can only tag photos it imported", code: "not_imported_by_key" });
      }
      if (capture.species_id === speciesId) {
        return reply.code(400).send({ error: "That's already this photo's primary species", code: "primary_species" });
      }
      // A photo of another mode has no species yet: this one makes it a Wildlife photo of it.
      if (capture.species_id === null) return moveIntoWildlife(userId, captureId, speciesId, reply, 201);

      const speciesRes = await pool.query(`SELECT id FROM species WHERE id = $1`, [speciesId]);
      if (speciesRes.rows.length === 0)
        return reply.code(400).send({ error: "Unknown species", code: "unknown_species" });

      await pool.query(`INSERT INTO capture_species (capture_id, species_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [
        captureId,
        speciesId,
      ]);

      await markCollected(pool, userId, speciesId, capture.current_photo_id, capture.taken_at);

      await syncCaptureXmpSidecarsLogged(userId, captureId);
      return reply.code(201).send({ ok: true });
    },
  );

  app.delete(
    "/captures/:id/species/:speciesId",
    {
      preValidation: requireScope("photos.write"),
      config: notFoundOnInvalidId("Tag not found"),
      schema: { params: Type.Object({ id: Uuid(), speciesId: Uuid() }), response: replies(Ok) },
    },
    async (request, reply) => {
      const { id: captureId, speciesId } = request.params;
      const userId = request.user!.id;

      const res = await pool.query(
        `DELETE FROM capture_species WHERE capture_id = $1 AND species_id = $2
         AND EXISTS (SELECT 1 FROM captures WHERE id = $1 AND user_id = $3)`,
        [captureId, speciesId, userId],
      );
      if (res.rowCount === 0) return reply.code(404).send({ error: "Tag not found" });

      // Collected state is left alone: untagging doesn't decide whether you've seen the species.
      await syncCaptureXmpSidecarsLogged(userId, captureId);
      return { ok: true };
    },
  );

  // Corrects a misidentified capture's primary species.
  app.patch(
    "/captures/:id/reassign",
    {
      preValidation: requireScope("photos.write"),
      config: captureNotFound,
      schema: { params: IdParams, body: SpeciesBody, response: replies(Ok) },
    },
    async (request, reply) => {
      const { id: captureId } = request.params;
      const { speciesId } = request.body;
      const userId = request.user!.id;
      const other = await pool.query(
        `SELECT 1 FROM library_captures WHERE id = $1 AND user_id = $2 AND domain <> 'wildlife'`,
        [captureId, userId],
      );
      // Identifying a photo of another mode moves it to Wildlife as that species.
      if (other.rowCount) return moveIntoWildlife(userId, captureId, speciesId, reply, 200);
      const result = await reassignCaptureSpecies(userId, captureId, speciesId, request.log);
      if (!result.ok) return reply.code(result.status).send({ error: result.error });
      return { ok: true };
    },
  );

  // Sets or clears taken_at, e.g. for a scan with no EXIF date (Stats > Missing date).
  app.patch(
    "/captures/:id/taken-at",
    {
      preValidation: requireScope("photos.write"),
      config: captureNotFound,
      schema: {
        params: IdParams,
        // Not format date-time: that needs a UTC offset, and scripts may send a local time. The
        // handler checks the string parses as a date.
        body: Type.Object({ takenAt: Nullable(Type.String({ minLength: 1 })) }, { additionalProperties: false }),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const { id: captureId } = request.params;
      const userId = request.user!.id;

      if (request.body.takenAt !== null && Number.isNaN(new Date(request.body.takenAt).getTime())) {
        return reply.code(400).send({ error: "takenAt must be a valid date, or null to clear" });
      }
      // A bare day ("2026-06-04") is stored as noon UTC so it reads as that day in every time zone.
      const takenAt = dateOnlyToTakenAt(request.body.takenAt) ?? request.body.takenAt;

      const updated = await withTransaction(async (client) => {
        const daysSql = `SELECT e.species_id, ${takenAtLocal("c")}::date::text AS day FROM captures c
          CROSS JOIN LATERAL (SELECT c.species_id UNION SELECT cs.species_id FROM capture_species cs WHERE cs.capture_id = c.id) e
          WHERE c.id = $1 AND c.taken_at IS NOT NULL`;
        const old = await client.query<{ species_id: string; day: string }>(daysSql, [captureId]);
        const res = await client.query(
          `UPDATE captures SET taken_at = $1 WHERE id = $2 AND user_id = $3 RETURNING id`,
          [takenAt, captureId, userId],
        );
        if (res.rows.length === 0) return false;
        // An undated photo's species got its import day as first seen; old and new days both count.
        const days = [
          ...old.rows,
          ...(await client.query<{ species_id: string; day: string }>(daysSql, [captureId])).rows,
        ];
        await followFirstCollected(
          client,
          userId,
          days.map((d) => d.species_id),
          days.map((d) => d.day),
        );
        return true;
      });
      if (!updated) return reply.code(404).send({ error: "Capture not found" });
      // Into the file too, when it has no date of its own, so a reimport brings it back.
      if (takenAt !== null) void syncCaptureXmpSidecarsLogged(userId, captureId);

      return { ok: true };
    },
  );

  /** Corrects a capture's region (catalog country/province) and free-text location label.
   * Each field is optional; one left out stays as it is. */
  app.patch(
    "/captures/:id/region",
    {
      preValidation: requireScope("photos.write"),
      config: captureNotFound,
      schema: {
        params: IdParams,
        body: Type.Object(
          {
            regionId: Type.Optional(Nullable(Uuid())),
            locationLabel: Type.Optional(Nullable(Type.String({ maxLength: PLACE_NAME_MAX }))),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const { regionId, locationLabel } = request.body;
      const updated = await setCaptureLocation(request.user!.id, [request.params.id], regionId, locationLabel);
      if (updated === 0) return reply.code(404).send({ error: "Capture not found" });
      return { ok: true };
    },
  );

  // The same correction for many photos at once, e.g. Stats > Missing a region.
  app.post(
    "/captures/location",
    {
      preValidation: requireScope("photos.write"),
      schema: {
        body: Type.Object(
          {
            captureIds: Type.Array(Uuid(), { minItems: 1, maxItems: MAX_LOCATION_BATCH }),
            regionId: Nullable(Uuid()),
            locationLabel: Type.Optional(Nullable(Type.String({ maxLength: PLACE_NAME_MAX }))),
          },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ updated: Type.Integer() })),
      },
    },
    async (request) => {
      const { captureIds, regionId, locationLabel } = request.body;
      return { updated: await setCaptureLocation(request.user!.id, captureIds, regionId, locationLabel) };
    },
  );

  // Coordinates typed, pasted or placed on the map. Over SYNC_PLACE_MAX photos it runs in the
  // background (GET /captures/location/status); either way POST /captures/location/undo reverts it.
  app.post(
    "/captures/coordinates",
    {
      preValidation: requireScope("photos.write"),
      schema: {
        body: Type.Object(
          {
            captureIds: Type.Array(Uuid(), { minItems: 1, maxItems: PLACE_MAX }),
            lat: Nullable(Type.Number({ minimum: -90, maximum: 90 })),
            lon: Nullable(Type.Number({ minimum: -180, maximum: 180 })),
            locationLabel: Type.Optional(
              Nullable(
                Type.String({ maxLength: PLACE_NAME_MAX, description: "Also sets the place name; null clears it" }),
              ),
            ),
            regionId: Type.Optional(Uuid({ description: "Also sets the region" })),
            keepPoint: Type.Optional(
              Type.Boolean({ description: "Leave every point as it is: only the place name and region change" }),
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            updated: Type.Integer({ description: "0 when it runs in the background" }),
            background: Type.Boolean({ description: "More than 5,000 photos: follow GET /captures/location/status" }),
          }),
        ),
      },
    },
    async (request, reply) => {
      const { captureIds, lat, lon, locationLabel, regionId, keepPoint } = request.body;
      const userId = request.user!.id;
      // One undo step for the point, the place name and the region together.
      const edit = {
        lat,
        lon,
        source: "map" as const,
        ...(locationLabel !== undefined ? { label: locationLabel?.trim() || null } : {}),
        ...(regionId ? { regionId } : {}),
        ...(keepPoint ? { keep: "all" as const } : {}),
      };
      if ((lat === null) !== (lon === null)) {
        return reply.code(400).send({ error: "Send both lat and lon, or both null to clear" });
      }
      if (locationJobRunningFor(userId)) return reply.code(409).send({ error: "Wait for the placement to finish" });
      if (captureIds.length > SYNC_PLACE_MAX) {
        if (!startLocationJob(userId, captureIds, edit, null))
          return reply.code(409).send({ error: "Photos are already being placed" });
        return { updated: 0, background: true };
      }
      return { updated: await applyLocation(userId, captureIds, edit), background: false };
    },
  );

  // Per-photo quality rating. user_species.best_quality is recomputed server-side as the max.
  app.patch(
    "/captures/:id/rating",
    {
      preValidation: requireScope("photos.write"),
      config: captureNotFound,
      schema: {
        params: IdParams,
        body: Type.Object(
          { rating: Nullable(Type.Integer({ minimum: 1, maximum: 5, description: "1-5, or null to clear" })) },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const { id: captureId } = request.params;
      const { rating } = request.body;
      const userId = request.user!.id;

      const captureRes = await pool.query<{ species_id: string }>(
        `UPDATE captures SET quality_rating = $1 WHERE id = $2 AND user_id = $3 RETURNING species_id`,
        [rating, captureId, userId],
      );
      const capture = captureRes.rows[0];
      if (!capture) return reply.code(404).send({ error: "Capture not found" });

      await pool.query(
        `UPDATE user_species SET best_quality = (
           SELECT MAX(quality_rating) FROM captures WHERE user_id = $1 AND species_id = $2
         ) WHERE user_id = $1 AND species_id = $2`,
        [userId, capture.species_id],
      );

      await syncCaptureXmpSidecarsLogged(userId, captureId);
      return { ok: true };
    },
  );

  // How the animal looks, for one photo or a selection. A field left out stays as it is; null clears it.
  app.post(
    "/captures/appearance",
    {
      preValidation: requireScope("photos.write"),
      schema: {
        body: Type.Object(
          {
            captureIds: Type.Array(Uuid(), { minItems: 1, maxItems: MAX_LOCATION_BATCH }),
            lifeStage: Type.Optional(Nullable(Type.Enum([...LIFE_STAGES]))),
            sex: Type.Optional(Nullable(Type.Enum([...SEXES]))),
            plumage: Type.Optional(Nullable(Type.String({ maxLength: APPEARANCE_TEXT_MAX }))),
            morph: Type.Optional(Nullable(Type.String({ maxLength: APPEARANCE_TEXT_MAX }))),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            updated: Type.Integer(),
            alsoSet: Type.Optional(
              Type.Record(Type.String(), Type.Array(Uuid()), {
                description:
                  "One photo edited: per field, the other photos of the same sequence it was filled in on (they had none)",
              }),
            ),
          }),
        ),
      },
    },
    async (request) => {
      const { captureIds, lifeStage, sex, plumage, morph } = request.body;
      const sets: string[] = [];
      const params: unknown[] = [request.user!.id, captureIds];
      const set = (column: string, value: string | null | undefined) => {
        if (value === undefined) return;
        params.push(value);
        sets.push(`${column} = $${params.length}`);
      };
      set("life_stage", lifeStage);
      set("sex", sex);
      set("plumage", plumage === undefined ? undefined : appearanceText(plumage));
      set("morph", morph === undefined ? undefined : appearanceText(morph));
      if (sets.length === 0) return { updated: 0 };
      const res = await pool.query(
        `UPDATE captures SET ${sets.join(", ")} WHERE user_id = $1 AND id = ANY($2::uuid[])`,
        params,
      );
      // One photo set: the rest of its sequence takes what it has no value for yet.
      const filled = {
        lifeStage,
        sex,
        plumage: plumage == null ? plumage : appearanceText(plumage),
        morph: morph == null ? morph : appearanceText(morph),
      };
      const alsoSet =
        captureIds.length === 1 ? await fillSequence(request.user!.id, captureIds[0]!, filled) : undefined;
      return { updated: res.rowCount ?? 0, ...(alsoSet && { alsoSet }) };
    },
  );

  await app.register(captureTagRoutes);
  await app.register(capturePlaceRoutes);
  await app.register(trashRoutes);
  await app.register(hiddenCaptureRoutes);
  await app.register(captureVersionRoutes);
  await app.register(speciesSuggestRoutes);
  await app.register(recheckRoutes);
  await app.register(takenAtShiftRoutes);
  await app.register(locationRoutes);
  await app.register(moveModeRoutes);
}
