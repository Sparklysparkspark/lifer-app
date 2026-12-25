// Facet tags for photos Lifer already has (imports.write). Never imports a photo.
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { requireScope } from "../auth/session.js";
import { Nullable, Open, Uuid, replies, withSchemas } from "../lib/schema.js";
import { SourceTags, TagResult, applySourceTags, sourceTagsProblem, tagSourceOf } from "../captures/tagSources.js";
import { matchPhoto, photoIndex } from "./identifyRoutes.js";

const MAX_PHOTOS = 500;
const WallClock = () =>
  Type.String({
    pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2})?",
    description: "Capture time on the camera's clock, YYYY-MM-DDTHH:MM:SS with no time zone",
  });
const Photo = Type.Union([
  Type.Object({ captureId: Uuid(), tags: SourceTags }, { additionalProperties: false }),
  Type.Object(
    {
      path: Type.String({ minLength: 1, maxLength: 4096, description: "The photo's file path" }),
      takenAt: Type.Optional(WallClock()),
      tags: SourceTags,
    },
    { additionalProperties: false },
  ),
]);
const Body = Type.Object(
  { photos: Type.Array(Photo, { minItems: 1, maxItems: MAX_PHOTOS }) },
  { additionalProperties: false },
);
const Reply = Open({
  results: Type.Array(
    Open({
      path: Nullable(Type.String({ description: "As sent, or null for a photo sent by captureId" })),
      captureId: Nullable(Uuid()),
      status: Type.Union([Type.Literal("applied"), Type.Literal("not_in_lifer")]),
      tags: Type.Array(TagResult),
    }),
  ),
});

type Candidate = { ref: string; id: string; content_hash: string; taken_at: Date | null };

/** The user's photos in any mode whose file names match these paths' names. */
async function photosNamed(userId: string, paths: string[]): Promise<Candidate[]> {
  if (paths.length === 0) return [];
  const names = [...new Set(paths.map((p) => path.posix.basename(p.replace(/\\/g, "/"))))];
  const res = await pool.query<Candidate>(
    `SELECT o.ref, c.id, o.content_hash, c.taken_at
       FROM originals o JOIN library_captures c ON c.id = o.capture_id
      WHERE o.user_id = $1 AND lower(regexp_replace(o.ref, '^.*[\\\\/]', ''))
            = ANY(SELECT lower(n) FROM unnest($2::text[]) n)
      ORDER BY c.created_at, c.id`,
    [userId, names],
  );
  return res.rows;
}

export async function tagsRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.post(
    "/imports/v1/tags",
    { preValidation: requireScope("imports.write"), schema: { body: Body, response: replies(Reply) } },
    async (request, reply) => {
      const keyId = request.apiKeyId;
      if (!keyId) return reply.code(400).send({ error: "Tags are sent with a connected app's API key." });
      const { photos } = request.body;
      for (const p of photos) {
        const problem = sourceTagsProblem(p.tags);
        if (problem) return reply.code(400).send({ error: problem });
      }
      const userId = request.user!.id;
      const source = await tagSourceOf(keyId);
      const byPath = photos.flatMap((p) => ("path" in p ? [p.path] : []));
      const candidates = photoIndex(await photosNamed(userId, byPath));
      const results = [];
      for (const p of photos) {
        const sentPath = "path" in p ? p.path : null;
        const captureId = "path" in p ? (matchPhoto(candidates, p.path, p.takenAt)?.id ?? null) : p.captureId;
        const tags = captureId ? await applySourceTags(userId, captureId, source, p.tags) : null;
        results.push(
          tags
            ? { path: sentPath, captureId, status: "applied" as const, tags }
            : { path: sentPath, captureId: null, status: "not_in_lifer" as const, tags: [] },
        );
      }
      return { results };
    },
  );
}
