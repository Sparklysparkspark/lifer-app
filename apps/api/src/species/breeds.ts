// Breeds on the Domestic Dog and Domestic Cat pages, for people who collect every breed. Breeds are
// never species: they sit beside a photo (capture_breeds), and only the user's own choices are
// stored. Suggestions are CLIP zero-shot ("a photo of a Beagle, a type of dog.") on each photo's
// stored whole-photo vector, worked out when the page asks.
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { EMBEDDING_MODEL_VERSION } from "@lifer/core/config.js";
import { realArrayTypes } from "@lifer/core/lib/realArrays.js";
import { embedTextVectors, isTextModelDownloaded } from "@lifer/core/species/textEmbedding.js";
import { breedKindOf, breedsOf, isBreedOf, MIXED_BREED, type BreedKind } from "@lifer/shared";
import { requireAuth } from "../auth/session.js";
import { IdParams, Nullable, Ok, Uuid, replies, withSchemas } from "../lib/schema.js";

// CLIP's logit scale; a suggestion needs this share of the reading over every breed of its kind.
const LOGIT_SCALE = 100;
const SUGGEST_MIN_SHARE = 0.3;

const promptVectors = new Map<BreedKind, Promise<Float32Array[]>>();
function breedPrompts(kind: BreedKind): Promise<Float32Array[]> {
  let vectors = promptVectors.get(kind);
  if (!vectors) {
    vectors = embedTextVectors(breedsOf(kind).map((b) => `a photo of a ${b}, a type of ${kind}.`));
    // A failure is retried on the next request.
    vectors.catch(() => promptVectors.delete(kind));
    promptVectors.set(kind, vectors);
  }
  return vectors;
}

/** The breed a photo's CLIP vector reads as, when one clearly leads; else null. */
export function suggestBreed(
  photo: ArrayLike<number>,
  prompts: ArrayLike<number>[],
  names: readonly string[],
): string | null {
  const sims = prompts.map((p) => {
    let s = 0;
    for (let i = 0; i < p.length; i++) s += p[i] * photo[i];
    return s;
  });
  const max = Math.max(...sims);
  const weights = sims.map((s) => Math.exp(LOGIT_SCALE * (s - max)));
  const total = weights.reduce((a, b) => a + b, 0);
  const best = weights.indexOf(1);
  return weights[best] / total >= SUGGEST_MIN_SHARE ? names[best] : null;
}

// Each photo's guess, so a page load scores only photos new since: scoring every breed prompt
// against thousands of vectors blocks the server for seconds.
const GUESSES_MAX = 50_000;
const guesses = new Map<string, string | null>();
function remember(key: string, guess: string | null): void {
  if (guesses.size >= GUESSES_MAX) guesses.delete(guesses.keys().next().value!);
  guesses.set(key, guess);
}

async function speciesKind(speciesId: string): Promise<BreedKind | null> {
  const res = await pool.query<{ scientific_name: string }>(`SELECT scientific_name FROM species WHERE id = $1`, [
    speciesId,
  ]);
  return res.rows[0] ? breedKindOf(res.rows[0].scientific_name) : null;
}

const BreedPhoto = Type.Object({
  captureId: Uuid(),
  breed: Nullable(Type.String()),
  suggested: Type.Boolean({ description: "Lifer's guess from the picture, not yet set or confirmed by the user" }),
});

const BreedList = Type.Object({
  kind: Nullable(Type.Union([Type.Literal("dog"), Type.Literal("cat")], { description: "Null: no breeds" })),
  enabled: Type.Boolean(),
  /** Breeds the list counts. */
  total: Type.Integer(),
  /** Counted breeds with a photo the user set or confirmed. */
  photographed: Type.Integer(),
  photos: Type.Array(BreedPhoto, { description: "Every photo of the species; empty when breeds are off" }),
});

export async function breedRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  const speciesNotFound = { invalidInput: { params: { status: 404, error: "Species not found" } } };

  app.get(
    "/species/:id/breeds",
    { preValidation: requireAuth, config: speciesNotFound, schema: { params: IdParams, response: replies(BreedList) } },
    async (request) => {
      const userId = request.user!.id;
      const kind = await speciesKind(request.params.id);
      const off = { kind, enabled: false, total: 0, photographed: 0, photos: [] };
      if (!kind) return off;
      const user = await pool.query<{ enabled: boolean }>(
        `SELECT $2 = ANY(breed_lists) AS enabled FROM users WHERE id = $1`,
        [userId, kind],
      );
      if (!user.rows[0]?.enabled) return off;
      // The same photos as the species' grid, secondary tags included.
      const rows = await pool.query<{ id: string; breed: string | null }>(
        `SELECT c.id, cb.breed
           FROM captures c
           LEFT JOIN capture_breeds cb ON cb.capture_id = c.id AND cb.kind = $3
          WHERE c.user_id = $1
            AND c.id IN (SELECT x.id FROM captures x WHERE x.user_id = $1 AND x.species_id = $2
                         UNION SELECT cs.capture_id FROM capture_species cs WHERE cs.species_id = $2)`,
        [userId, request.params.id, kind],
      );
      const names = breedsOf(kind);
      // A breed no longer on the list counts as unset.
      const known = new Set<string>([...names, MIXED_BREED]);
      const breedOf = (b: string | null) => (b && known.has(b) ? b : null);
      const keyOf = (id: string) => `${id}:${kind}:${EMBEDDING_MODEL_VERSION}`;
      const unguessed = rows.rows.filter((r) => !breedOf(r.breed) && !guesses.has(keyOf(r.id))).map((r) => r.id);
      // Without the text model there are no suggestions; the user can still set every breed.
      const prompts =
        unguessed.length > 0 && isTextModelDownloaded() ? await breedPrompts(kind).catch(() => null) : null;
      if (prompts) {
        const vectors = await pool.query<{ id: string; embedding: Float32Array }>({
          text: `SELECT capture_id AS id, array_send(embedding) AS embedding FROM capture_embeddings
                  WHERE capture_id = ANY($1::uuid[]) AND model_version = $2`,
          values: [unguessed, EMBEDDING_MODEL_VERSION],
          types: realArrayTypes,
        });
        // In chunks, so a cold load of thousands of photos never blocks the server.
        for (const [i, v] of vectors.rows.entries()) {
          if (i > 0 && i % 250 === 0) await new Promise(setImmediate);
          remember(keyOf(v.id), suggestBreed(v.embedding, prompts, names));
        }
      }
      const photos = rows.rows.map((r) => {
        const breed = breedOf(r.breed);
        if (breed) return { captureId: r.id, breed, suggested: false };
        const guess = guesses.get(keyOf(r.id)) ?? null;
        return { captureId: r.id, breed: guess, suggested: guess !== null };
      });
      const photographed = new Set(
        photos.filter((p) => !p.suggested && p.breed && p.breed !== MIXED_BREED).map((p) => p.breed),
      ).size;
      return { kind, enabled: true, total: names.length, photographed, photos };
    },
  );

  app.put(
    "/species/:id/breeds",
    {
      preValidation: requireAuth,
      config: speciesNotFound,
      schema: {
        params: IdParams,
        body: Type.Object({ enabled: Type.Boolean() }, { additionalProperties: false }),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const kind = await speciesKind(request.params.id);
      if (!kind) return reply.code(404).send({ error: "This species has no breeds" });
      await pool.query(
        `UPDATE users SET breed_lists = CASE WHEN $3 THEN array(SELECT DISTINCT unnest(breed_lists || $2::text))
                                             ELSE array_remove(breed_lists, $2) END
          WHERE id = $1`,
        [request.user!.id, kind, request.body.enabled],
      );
      return { ok: true };
    },
  );

  // Sets (or confirms) one breed on photos of one species; null clears it back to Lifer's guess.
  app.put(
    "/species/:id/breeds/photos",
    {
      preValidation: requireAuth,
      config: speciesNotFound,
      schema: {
        params: IdParams,
        body: Type.Object(
          {
            captureIds: Type.Array(Uuid(), { minItems: 1, maxItems: 5000 }),
            breed: Nullable(Type.String({ maxLength: 100 })),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { captureIds, breed } = request.body;
      const kind = await speciesKind(request.params.id);
      if (!kind) return reply.code(404).send({ error: "This species has no breeds" });
      if (breed !== null && !isBreedOf(kind, breed))
        return reply.code(400).send({ error: "Pick a breed from the list" });
      // Only the user's own photos of this species, so an id from elsewhere changes nothing.
      const mine = `SELECT c.id FROM captures c WHERE c.user_id = $1 AND c.id = ANY($2::uuid[])
                      AND (c.species_id = $3 OR EXISTS (SELECT 1 FROM capture_species cs WHERE cs.capture_id = c.id AND cs.species_id = $3))`;
      if (breed === null) {
        await pool.query(`DELETE FROM capture_breeds WHERE kind = $4 AND capture_id IN (${mine})`, [
          userId,
          captureIds,
          request.params.id,
          kind,
        ]);
      } else {
        await pool.query(
          `INSERT INTO capture_breeds (capture_id, kind, breed) SELECT id, $5, $4 FROM (${mine}) m
           ON CONFLICT (capture_id, kind) DO UPDATE SET breed = EXCLUDED.breed, updated_at = now()`,
          [userId, captureIds, request.params.id, breed, kind],
        );
      }
      return { ok: true };
    },
  );
}
