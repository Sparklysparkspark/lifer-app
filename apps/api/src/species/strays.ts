// Check for strays: on demand from a species page, each of its photos is ranked from its stored
// vector (never the model again) and the ones that look like another species are listed there.
// Nothing is changed here; the page offers the change and Keep, which is remembered.
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { idleJobStatus } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { EMBEDDING_MODEL_VERSION } from "@lifer/core/config.js";
import { rankSpeciesBatch, suggestionVectorKind } from "@lifer/core/species/embeddings.js";
import { HUMAN_SCIENTIFIC_NAME } from "@lifer/core/species/neverListed.js";
import type { VectorSpace } from "@lifer/core/species/vectorSpaces.js";
import { requireAuth } from "../auth/session.js";
import { createJob, type JobContext } from "../lib/job.js";
import {
  IdParams,
  Nullable,
  Ok,
  Uuid,
  jobStatusFields,
  notFoundOnInvalidId,
  replies,
  withSchemas,
} from "../lib/schema.js";
import { appName } from "../lib/appBuild.js";

const BATCH = 200;

export interface Stray {
  captureId: string;
  photoId: string | null;
  species: { id: string; common_name: string | null; scientific_name: string };
  matchPercent: number | null;
}
export interface StrayCheck {
  speciesId: string;
  /** Photos compared; `skipped` had no stored vector or no animal found. */
  checked: number;
  skipped: number;
  strays: Stray[];
}

type Progress = Pick<JobContext<StrayCheck>, "update" | "throwIfCancelled">;

/** The species' photos whose filed species trails the top suggestion by the space's marginScale,
 *  the gap at which a suggestion list drops an alternative: the filed species wouldn't even be
 *  offered for the photo. Photos kept after an earlier check are left out. */
export async function findStrays(
  userId: string,
  speciesId: string,
  space: VectorSpace,
  progress?: Progress,
): Promise<StrayCheck> {
  const from = `FROM captures c
    LEFT JOIN ${space.captureTable} e ON e.capture_id = c.id AND e.model_version = $3
    LEFT JOIN capture_embeddings sc ON sc.capture_id = c.id AND sc.model_version = $4
    WHERE c.user_id = $1 AND c.species_id = $2
      -- A linked version follows its photo.
      AND NOT EXISTS (SELECT 1 FROM capture_versions v WHERE v.capture_id = c.id AND v.state = 'linked')
      AND NOT EXISTS (SELECT 1 FROM stray_dismissals d WHERE d.capture_id = c.id AND d.species_id = $2)`;
  const args = [userId, speciesId, space.modelVersion, EMBEDDING_MODEL_VERSION];
  const total = Number((await pool.query<{ n: string }>(`SELECT count(*) AS n ${from}`, args)).rows[0].n);
  progress?.update({ total, processed: 0 });
  const result: StrayCheck = { speciesId, checked: 0, skipped: 0, strays: [] };
  // Never ranked without a photo to show (custom species), catalog vectors in this space, or as
  // people: nothing to compare with.
  const rankable = (
    await pool.query(
      `SELECT 1 FROM species s
        WHERE s.id = $1 AND s.scientific_name <> $3
          AND (s.reference_display_path IS NOT NULL OR s.reference_photo IS NOT NULL)
          AND (EXISTS (SELECT 1 FROM ${space.referenceTable} r WHERE r.species_id = s.id AND r.model_version = $2)
            OR EXISTS (SELECT 1 FROM ${space.galleryTable} g WHERE g.species_id = s.id AND g.model_version = $2))`,
      [speciesId, space.modelVersion, HUMAN_SCIENTIFIC_NAME],
    )
  ).rowCount;
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    progress?.throwIfCancelled();
    const rows = (
      await pool.query<{
        id: string;
        photo_id: string | null;
        region_id: string | null;
        taken_at: Date | null;
        embedding: number[] | null;
        scene: number[] | null;
        subject_count: number | null;
      }>(
        `SELECT c.id, c.current_photo_id AS photo_id, c.region_id, c.taken_at, e.embedding, sc.embedding AS scene,
                c.subject_count
         ${from} AND c.id > $5 ORDER BY c.id LIMIT ${BATCH}`,
        [...args, after],
      )
    ).rows;
    if (rows.length === 0) break;
    after = rows[rows.length - 1].id;
    // No vector to rank from, or the detector found no animal to name.
    const usable = rows.filter((r) => r.embedding && r.subject_count !== 0);
    result.skipped += rows.length - usable.length;
    // Each photo ranks in its own region, as its suggestions do.
    const byRegion = new Map<string | null, typeof usable>();
    for (const r of usable) byRegion.set(r.region_id, [...(byRegion.get(r.region_id) ?? []), r]);
    for (const [regionId, group] of byRegion) {
      const ranked = await rankSpeciesBatch(
        pool,
        userId,
        group.map((r) => ({ embeddings: [r.embedding!], takenAt: r.taken_at, scene: r.scene })),
        regionId,
        5,
        space,
        null,
        { pinSpeciesId: speciesId, withoutYourPhotosOf: speciesId },
      );
      group.forEach((r, i) => {
        // The filed species comes first unless it isn't a candidate here (off this region's list):
        // then the photo is a stray if anything ranks at all.
        const pinned = ranked[i][0]?.id === speciesId;
        if (!pinned && !rankable) return void result.skipped++;
        result.checked++;
        const top = pinned ? ranked[i][1] : ranked[i][0];
        if (!top || (pinned && top.score - ranked[i][0].score < space.marginScale)) return;
        result.strays.push({
          captureId: r.id,
          photoId: r.photo_id,
          species: { id: top.id, common_name: top.common_name, scientific_name: top.scientific_name },
          matchPercent: top.matchPercent ?? null,
        });
      });
    }
    progress?.update({ processed: result.checked + result.skipped });
  }
  return result;
}

/** The most common suggestion when most checked photos disagree with their species: the whole set
 *  is probably filed under the wrong one. */
export function wholeSetSuggestion(check: Pick<StrayCheck, "checked" | "strays">): Stray["species"] | null {
  if (check.checked < 2 || check.strays.length * 2 <= check.checked) return null;
  const counts = new Map<string, { species: Stray["species"]; n: number }>();
  for (const s of check.strays) {
    const entry = counts.get(s.species.id) ?? { species: s.species, n: 0 };
    entry.n++;
    counts.set(s.species.id, entry);
  }
  const best = [...counts.values()].sort((a, b) => b.n - a.n)[0];
  // Split between several others: no single answer for the set.
  return best.n * 2 > check.checked ? best.species : null;
}

const straysJob = createJob<StrayCheck>("stray-check");
// The job is process-wide: only the user who started it sees its results or can cancel it.
let jobOwner: string | null = null;
// Which species the running check is of, before it has a result to say so.
let runningSpeciesId: string | null = null;

export async function strayRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  const speciesNotFound = notFoundOnInvalidId("Species not found");
  const StraySpecies = Type.Object({
    id: Uuid(),
    common_name: Nullable(Type.String()),
    scientific_name: Type.String(),
  });
  const StrayStatus = Type.Object(
    jobStatusFields(
      Type.Object({
        speciesId: Uuid(),
        checked: Type.Integer(),
        skipped: Type.Integer({ description: "Photos with no stored vector or no animal found" }),
        strays: Type.Array(
          Type.Object({
            captureId: Uuid(),
            photoId: Nullable(Uuid()),
            species: StraySpecies,
            matchPercent: Nullable(Type.Integer()),
          }),
        ),
        // Most photos look like this species instead.
        wholeSet: Nullable(StraySpecies),
      }),
    ),
  );

  // The check of this species; another species' or another user's run shows as idle. Photos
  // changed or kept since it ran drop out of the list.
  app.get(
    "/species/:id/strays",
    {
      preValidation: requireAuth,
      config: speciesNotFound,
      schema: { params: IdParams, response: replies(StrayStatus) },
    },
    async (request) => {
      const userId = request.user!.id;
      const status = straysJob.status;
      const mine = jobOwner === userId && (status.result?.speciesId ?? runningSpeciesId) === request.params.id;
      if (!mine) return idleJobStatus();
      if (!status.result) return { ...status, result: null };
      const still = new Set(
        (
          await pool.query<{ id: string }>(
            `SELECT c.id FROM captures c WHERE c.id = ANY($1::uuid[]) AND c.user_id = $2 AND c.species_id = $3
               AND NOT EXISTS (SELECT 1 FROM stray_dismissals d WHERE d.capture_id = c.id AND d.species_id = $3)`,
            [status.result.strays.map((s) => s.captureId), userId, request.params.id],
          )
        ).rows.map((r) => r.id),
      );
      const strays = status.result.strays.filter((s) => still.has(s.captureId));
      const result = { ...status.result, strays };
      return { ...status, result: { ...result, wholeSet: wholeSetSuggestion(result) } };
    },
  );

  app.post(
    "/species/:id/strays",
    {
      preValidation: requireAuth,
      config: speciesNotFound,
      schema: { params: IdParams, response: replies(Type.Object({ started: Type.Boolean() }), 202) },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const speciesId = request.params.id;
      const started = straysJob.start(async (ctx) => {
        const enabled = await pool.query<{ species_suggest_enabled: boolean }>(
          `SELECT species_suggest_enabled FROM users WHERE id = $1`,
          [userId],
        );
        const model = enabled.rows[0]?.species_suggest_enabled === false ? null : await suggestionVectorKind(pool);
        if (!model) throw new Error("Turn on species suggestions in Settings to check for strays.");
        return findStrays(userId, speciesId, model.space, ctx);
      });
      if (!started) return reply.code(409).send({ error: `${appName()} is already checking for strays.` });
      jobOwner = userId;
      runningSpeciesId = speciesId;
      return reply.code(202).send({ started: true });
    },
  );

  app.post(
    "/species/strays/cancel",
    { preValidation: requireAuth, schema: { response: replies(Type.Object({ cancelled: Type.Boolean() })) } },
    async (request) => ({ cancelled: jobOwner === request.user!.id && straysJob.cancel() }),
  );

  // Keep: these photos stay under this species and later checks leave them out. kept false undoes it.
  app.put(
    "/species/:id/strays/kept",
    {
      preValidation: requireAuth,
      config: speciesNotFound,
      schema: {
        params: IdParams,
        body: Type.Object(
          { captureIds: Type.Array(Uuid(), { minItems: 1, maxItems: 5000 }), kept: Type.Boolean() },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { captureIds, kept } = request.body;
      if ((await pool.query(`SELECT 1 FROM species WHERE id = $1`, [request.params.id])).rowCount === 0)
        return reply.code(404).send({ error: "Species not found" });
      if (kept)
        await pool.query(
          `INSERT INTO stray_dismissals (user_id, capture_id, species_id)
           SELECT $1, c.id, $3 FROM captures_all c WHERE c.id = ANY($2::uuid[]) AND c.user_id = $1
           ON CONFLICT DO NOTHING`,
          [userId, captureIds, request.params.id],
        );
      else
        await pool.query(
          `DELETE FROM stray_dismissals WHERE user_id = $1 AND capture_id = ANY($2::uuid[]) AND species_id = $3`,
          [userId, captureIds, request.params.id],
        );
      return { ok: true };
    },
  );
}
