// Custom entries: something no catalog or iNaturalist has (Mallard x domestic duck, Empidonax
// sp.), named by the person. It holds photos and counts like any species, can be renamed, merged
// into a real species once known, or deleted while empty. Only its owner sees it.
import type { FastifyInstance, FastifyReply } from "fastify";
import { Type } from "typebox";
import { pool, withTransaction } from "@lifer/core/db.js";
import { invalidateUserVectors } from "@lifer/core/species/embeddings.js";
import { copyUserMarks } from "@lifer/core/species/speciesMerges.js";
import { ALL_TAXON_CLASSES } from "@lifer/shared";
import { requireAuth } from "../auth/session.js";
import { IdParams, Ok, Uuid, notFoundOnInvalidId, replies, withSchemas } from "../lib/schema.js";
import { refileCaptures } from "../uploads/reorganizeOriginals.js";

export const CUSTOM_NAME_MAX = 120;
const Name = Type.String({ minLength: 1, maxLength: CUSTOM_NAME_MAX });
const speciesNotFound = notFoundOnInvalidId("Species not found");

const tidy = (name: string) => name.replace(/\s+/g, " ").trim();

/** A name already taken by a species this person can see, which would be confused with it (and
 *  sync matches species by name). */
async function nameTaken(userId: string, name: string, exceptId: string | null): Promise<boolean> {
  const res = await pool.query(
    `SELECT 1 FROM species
      WHERE lower(scientific_name) = lower($1) AND (owner_user_id IS NULL OR owner_user_id = $2)
        AND ($3::uuid IS NULL OR id <> $3) LIMIT 1`,
    [name, userId, exceptId],
  );
  return (res.rowCount ?? 0) > 0;
}

/** The custom entry, when it is this person's; otherwise replies 404 and returns false. */
async function ownCustom(id: string, userId: string, reply: FastifyReply): Promise<boolean> {
  const res = await pool.query(`SELECT 1 FROM species WHERE id = $1 AND kind = 'custom' AND owner_user_id = $2`, [
    id,
    userId,
  ]);
  if ((res.rowCount ?? 0) > 0) return true;
  reply.code(404).send({ error: "Custom entry not found" });
  return false;
}

export async function customSpeciesRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.post(
    "/species/custom",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            name: Name,
            taxonClass: Type.Optional(Type.String({ description: "The group it's filed under, e.g. aves" })),
            nearSpeciesId: Type.Optional(Uuid({ description: "Filed beside this species, in its group and family" })),
          },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ speciesId: Uuid() })),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const name = tidy(request.body.name);
      const { taxonClass, nearSpeciesId } = request.body;
      if (!name) return reply.code(400).send({ error: "Name it first" });
      if (taxonClass && !(ALL_TAXON_CLASSES as string[]).includes(taxonClass))
        return reply.code(400).send({ error: "Unknown group" });
      if (await nameTaken(userId, name, null))
        return reply.code(409).send({ error: "That name is already in your list. Pick it there instead." });

      // Beside a species: its group, family, order and field-guide place. Else the group picked,
      // else Other. Marked as looked up already, so nothing is fetched for a name of its own.
      const res = await pool.query<{ id: string }>(
        `INSERT INTO species (gbif_key, scientific_name, common_name, taxon_class, is_other_taxa, inat_iconic_taxon,
                              family, taxon_order, sort_order, kind, owner_user_id,
                              enriched_at, gallery_backfilled_at, description_checked_at)
         SELECT -(10000000000 + nextval('species_custom_key_seq')), $1, $1,
                COALESCE(n.taxon_class, $2, 'other'), COALESCE(n.is_other_taxa, $2 IS NULL), n.inat_iconic_taxon,
                n.family, n.taxon_order, n.sort_order, 'custom', $3, now(), now(), now()
           FROM (SELECT 1) one
           LEFT JOIN species n ON n.id = $4 AND (n.owner_user_id IS NULL OR n.owner_user_id = $3)
         RETURNING id`,
        [name, taxonClass ?? null, userId, nearSpeciesId ?? null],
      );
      return { speciesId: res.rows[0].id };
    },
  );

  app.patch(
    "/species/:id/custom",
    {
      preValidation: requireAuth,
      config: speciesNotFound,
      schema: {
        params: IdParams,
        body: Type.Object({ name: Name }, { additionalProperties: false }),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { id } = request.params;
      const name = tidy(request.body.name);
      if (!(await ownCustom(id, userId, reply))) return;
      if (!name) return reply.code(400).send({ error: "Name it first" });
      if (await nameTaken(userId, name, id))
        return reply.code(409).send({ error: "That name is already in your list." });
      // Phones and mirrors know species by name: the old name's mark goes, and the photos and mark
      // are sent again under the new one.
      const captures = await withTransaction(async (client) => {
        await client.query(
          `INSERT INTO sync_tombstones (user_id, kind, ref)
           SELECT us.user_id, 'user_species', s.scientific_name FROM user_species us JOIN species s ON s.id = us.species_id
            WHERE us.species_id = $1`,
          [id],
        );
        await client.query(`UPDATE species SET scientific_name = $2, common_name = $2 WHERE id = $1`, [id, name]);
        await client.query(`UPDATE user_species SET updated_at = now() WHERE species_id = $1`, [id]);
        return (
          await client.query<{ id: string }>(
            `UPDATE captures_all SET updated_at = now() WHERE user_id = $1 AND species_id = $2 RETURNING id`,
            [userId, id],
          )
        ).rows;
      });
      // Species folders and the files' own species tags follow the new name, in the background.
      refileCaptures(userId, { captureIds: captures.map((r) => r.id) });
      return { ok: true };
    },
  );

  // Moves every photo of a custom entry to a real species (or another entry) and removes it: its
  // seen, target and cover marks combine with the species' own, and the files refile under it.
  app.post(
    "/species/:id/merge",
    {
      preValidation: requireAuth,
      config: speciesNotFound,
      schema: {
        params: IdParams,
        body: Type.Object({ speciesId: Uuid() }, { additionalProperties: false }),
        response: replies(Type.Object({ ok: Type.Boolean(), moved: Type.Integer() })),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { id } = request.params;
      const into = request.body.speciesId;
      if (!(await ownCustom(id, userId, reply))) return;
      if (into === id) return reply.code(400).send({ error: "Pick another species" });
      const target = await pool.query(
        `SELECT 1 FROM species WHERE id = $1 AND (owner_user_id IS NULL OR owner_user_id = $2)`,
        [into, userId],
      );
      if ((target.rowCount ?? 0) === 0) return reply.code(400).send({ error: "Unknown species" });

      const moved = await withTransaction(async (client) => {
        const captures = await client.query<{ id: string; deleted_at: Date | null }>(
          `UPDATE captures_all SET species_id = $3, identification_state = 'confirmed', suggestion_percent = NULL
            WHERE user_id = $1 AND species_id = $2 RETURNING id, deleted_at`,
          [userId, id, into],
        );
        // A second tag of the entry becomes one of the species, unless that's the photo's own species.
        await client.query(
          `INSERT INTO capture_species (capture_id, species_id)
           SELECT cs.capture_id, $2 FROM capture_species cs JOIN captures_all c ON c.id = cs.capture_id
            WHERE cs.species_id = $1 AND c.species_id <> $2
           ON CONFLICT DO NOTHING`,
          [id, into],
        );
        await client.query(`UPDATE originals SET species_id = $2 WHERE species_id = $1`, [id, into]);
        // The entry's marks fold into the species': photographed beats seen, the earliest first
        // photo and best rating win, the species keeps its own cover (and framing) when it has one.
        await client.query(
          `INSERT INTO user_species AS us (user_id, species_id, state, cover_photo_id, first_collected, best_quality,
                                           card_crop_x, card_crop_y, card_crop_size, is_target)
           SELECT user_id, $3, state, cover_photo_id, first_collected, best_quality,
                  card_crop_x, card_crop_y, card_crop_size, is_target
             FROM user_species WHERE user_id = $1 AND species_id = $2
           ON CONFLICT (user_id, species_id) DO UPDATE SET
             state = CASE WHEN 'collected' IN (us.state, EXCLUDED.state) THEN 'collected' ELSE COALESCE(us.state, EXCLUDED.state) END,
             first_collected = LEAST(us.first_collected, EXCLUDED.first_collected),
             best_quality = GREATEST(us.best_quality, EXCLUDED.best_quality),
             cover_photo_id = COALESCE(us.cover_photo_id, EXCLUDED.cover_photo_id),
             card_crop_x = CASE WHEN us.cover_photo_id IS NULL THEN EXCLUDED.card_crop_x ELSE us.card_crop_x END,
             card_crop_y = CASE WHEN us.cover_photo_id IS NULL THEN EXCLUDED.card_crop_y ELSE us.card_crop_y END,
             card_crop_size = CASE WHEN us.cover_photo_id IS NULL THEN EXCLUDED.card_crop_size ELSE us.card_crop_size END,
             is_target = us.is_target OR EXCLUDED.is_target`,
          [userId, id, into],
        );
        await copyUserMarks(client, id, into);
        await client.query(`DELETE FROM user_species WHERE species_id = $1`, [id]);
        await client.query(`DELETE FROM species WHERE id = $1`, [id]);
        return captures.rows;
      });
      invalidateUserVectors(userId);
      // Files move to the species' folders and their species tags are rewritten, in the background.
      refileCaptures(userId, {
        captureIds: moved.filter((c) => !c.deleted_at).map((c) => c.id),
      });
      return { ok: true, moved: moved.length };
    },
  );

  // Only while empty: photos (trashed ones too) need a home first, through merge.
  app.delete(
    "/species/:id/custom",
    { preValidation: requireAuth, config: speciesNotFound, schema: { params: IdParams, response: replies(Ok) } },
    async (request, reply) => {
      const userId = request.user!.id;
      const { id } = request.params;
      if (!(await ownCustom(id, userId, reply))) return;
      const used = await pool.query(
        `SELECT 1 FROM captures_all WHERE species_id = $1
         UNION ALL SELECT 1 FROM capture_species WHERE species_id = $1 LIMIT 1`,
        [id],
      );
      if ((used.rowCount ?? 0) > 0)
        return reply.code(409).send({ error: "It still has photos. Move them to a species first." });
      await withTransaction(async (client) => {
        await client.query(`DELETE FROM user_species WHERE species_id = $1`, [id]);
        await client.query(`DELETE FROM species WHERE id = $1`, [id]);
      });
      return { ok: true };
    },
  );
}
