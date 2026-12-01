// The hub's own ranking for vectors a phone computed with the hub's model, so a photo matched on
// the phone gets the hub's answer (its region's checklist, your photos) once it can reach it.
// Takes the "sync" scope or a device key ("companion").
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { rankSpeciesByEmbeddings, suggestionVectorKind } from "@lifer/core/species/embeddings.js";
import { requireScope } from "../auth/session.js";
import { Nullable, Open, replies, withSchemas } from "../lib/schema.js";
import { regionAt } from "../regions/regionAt.js";
import { SpeciesSuggestion } from "../uploads/responses.js";
import { decodeVector } from "./searchModel.js";

const scope = requireScope("sync", ["companion"]);

const Reply = Open({
  modelVersion: Type.String(),
  regionId: Nullable(Type.String()),
  suggestions: Type.Array(SpeciesSuggestion),
});

export async function phoneSuggestRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.post(
    "/companion/v1/suggest",
    {
      preValidation: scope,
      schema: {
        body: Type.Object(
          {
            vectors: Type.Array(Type.String({ maxLength: 4096, description: "Base64 of 768 float16 numbers" }), {
              minItems: 1,
              maxItems: 4,
            }),
            modelVersion: Type.String({ maxLength: 100 }),
            takenAt: Type.Optional(Nullable(Type.String({ format: "date-time" }))),
            lat: Type.Optional(Nullable(Type.Number({ minimum: -90, maximum: 90 }))),
            lon: Type.Optional(Nullable(Type.Number({ minimum: -180, maximum: 180 }))),
          },
          { additionalProperties: false },
        ),
        response: replies(Reply),
      },
    },
    async (request, reply) => {
      const { vectors, modelVersion, takenAt, lat, lon } = request.body;
      const active = await suggestionVectorKind(pool);
      if (!active) return reply.code(503).send({ error: "Species matching isn't set up on this computer yet" });
      if (modelVersion !== active.space.modelVersion)
        return reply.code(409).send({ error: "This computer now matches with a different model" });
      const decoded = vectors.map((v) => decodeVector(v));
      if (decoded.some((v) => !v)) return reply.code(400).send({ error: "Each vector must be 768 float16 numbers" });
      const regionId = lat != null && lon != null ? ((await regionAt(lat, lon))?.id ?? null) : null;
      const suggestions = await rankSpeciesByEmbeddings(
        pool,
        request.user!.id,
        decoded as Float32Array[],
        regionId,
        5,
        takenAt ? new Date(takenAt) : null,
        active.space,
      );
      return { modelVersion, regionId, suggestions };
    },
  );
}
