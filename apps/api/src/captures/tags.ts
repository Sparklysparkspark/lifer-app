import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { requireAuth, requireScope } from "../auth/session.js";
import { syncCaptureXmpSidecarsLogged } from "../uploads/xmpSidecarSync.js";
import { IdParams, Uuid, notFoundOnInvalidId, replies, withSchemas } from "../lib/schema.js";
import { createLimiter } from "@lifer/core/lib/concurrency.js";
import { capturesFor, viewModes } from "../lib/modes.js";
import { FACET_TAG_SQL_RE, USER_SOURCE } from "./tagSources.js";
import { linkSubjectsFromTags } from "../vehicles/subjectTags.js";

const Tags = Type.Array(Type.String());

/** SQL recording the user's facet tags (`t` from `from`, on capture `capture`) as theirs or rejected. */
const markFacetTags = (
  capture: string,
  from: string,
  state: "confirmed" | "rejected",
  user: string,
  source: string,
  facetRe: string,
  where = "true",
) =>
  `INSERT INTO capture_tag_sources (capture_id, user_id, tag, source, state)
   SELECT ${capture}, ${user}, t, ${source}, '${state}' FROM ${from} WHERE t ~ ${facetRe} AND ${where}
   ON CONFLICT (capture_id, source, tag) DO UPDATE SET state = EXCLUDED.state, updated_at = now()
   WHERE capture_tag_sources.state <> EXCLUDED.state`;
const TagList = Type.Object({ tags: Tags });
const Updated = Type.Object({ ok: Type.Boolean(), updated: Type.Optional(Type.Integer()) });

// Tags are written into each photo's managed files as keywords (uploads/exif.ts). A change to
// many photos at once is written in the background, a few at a time: the tags are already saved.
function syncFilesInBackground(
  userId: string,
  captureIds: string[],
  log: { error: (obj: object, msg: string) => void },
): void {
  const limit = createLimiter(4);
  void Promise.all(captureIds.map((id) => limit(() => syncCaptureXmpSidecarsLogged(userId, id)))).catch((err) =>
    log.error({ err }, "Writing changed tags to photo files failed"),
  );
}

export async function captureTagRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  // Free-text tags ("flight shot"). Replaces the whole list, as the tag editor sends it.
  app.patch(
    "/captures/:id/tags",
    {
      preValidation: requireScope("photos.write"),
      config: notFoundOnInvalidId("Capture not found"),
      schema: {
        params: IdParams,
        body: Type.Object({ tags: Tags }, { additionalProperties: false }),
        response: replies(TagList),
      },
    },
    async (request, reply) => {
      const { id: captureId } = request.params;
      const userId = request.user!.id;
      const rawTags = request.body.tags;
      const tags = [...new Set(rawTags.map((t) => t.trim()).filter(Boolean))];

      // The user wins over a connected app: facet tags they add become theirs, and tags they remove
      // are rejected, so an app's re-send doesn't bring them back. Tags left as they were keep their owner.
      const res = await pool.query<{ tags: string[] }>(
        `WITH old AS (SELECT id, tags FROM library_captures WHERE id = $2 AND user_id = $3 FOR UPDATE),
              upd AS (UPDATE captures_all c SET tags = $1 FROM old WHERE c.id = old.id RETURNING c.id, c.tags),
              took AS (DELETE FROM capture_tag_sources s USING old
                        WHERE s.capture_id = old.id AND s.tag = ANY($1) AND NOT s.tag = ANY(old.tags)
                          AND s.source <> $4),
              mine AS (${markFacetTags("old.id", "old, unnest($1::text[]) t", "confirmed", "$3", "$4", "$5", "NOT t = ANY(old.tags)")}),
              gone AS (UPDATE capture_tag_sources s SET state = 'rejected', updated_at = now() FROM old
                        WHERE s.capture_id = old.id AND s.tag = ANY(old.tags) AND NOT s.tag = ANY($1)
                          AND s.source <> $4),
              nope AS (${markFacetTags("old.id", "old, unnest(old.tags) t", "rejected", "$3", "$4", "$5", "NOT t = ANY($1)")})
         SELECT tags FROM upd`,
        [tags, captureId, userId, USER_SOURCE, FACET_TAG_SQL_RE],
      );
      const capture = res.rows[0];
      if (!capture) return reply.code(404).send({ error: "Capture not found" });

      await syncCaptureXmpSidecarsLogged(userId, captureId);
      await linkSubjectsFromTags(userId, [captureId]);
      return { tags: capture.tags };
    },
  );

  // Every distinct tag this user has used, for autocomplete, so tags get reused verbatim.
  app.get("/captures/tags", { preValidation: requireAuth, schema: { response: replies(TagList) } }, async (request) => {
    const res = await pool.query<{ tag: string }>(
      `SELECT DISTINCT unnest(tags) AS tag FROM ${capturesFor(await viewModes(request))} c WHERE user_id = $1 ORDER BY tag`,
      [request.user!.id],
    );
    return { tags: res.rows.map((r) => r.tag) };
  });

  // Bulk tagging only adds: each selected photo keeps the tags it already has.
  app.patch(
    "/captures/tags",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          { captureIds: Type.Array(Uuid(), { minItems: 1 }), tags: Tags },
          { additionalProperties: false },
        ),
        response: replies(Updated),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const { captureIds, tags: rawTags } = request.body;
      const tags = [...new Set(rawTags.map((t) => t.trim()).filter(Boolean))];
      if (tags.length === 0) return { ok: true };

      const res = await pool.query<{ id: string }>(
        `WITH upd AS (UPDATE library_captures SET tags = (
           SELECT array_agg(DISTINCT t ORDER BY t) FROM unnest(tags || $1::text[]) AS t
         ) WHERE id = ANY($2) AND user_id = $3
         RETURNING id),
         took AS (DELETE FROM capture_tag_sources s USING upd
                   WHERE s.capture_id = upd.id AND s.tag = ANY($1) AND s.source <> $4),
         mine AS (${markFacetTags("upd.id", "upd, unnest($1::text[]) t", "confirmed", "$3", "$4", "$5")})
         SELECT id FROM upd`,
        [tags, captureIds, userId, USER_SOURCE, FACET_TAG_SQL_RE],
      );
      // Sidecar sync can be slow for a large selection; tags are already saved, so sync in the
      // background, only for rows this user owns.
      syncFilesInBackground(
        userId,
        res.rows.map((r) => r.id),
        request.log,
      );
      await linkSubjectsFromTags(
        userId,
        res.rows.map((r) => r.id),
      );
      return { ok: true, updated: res.rowCount ?? 0 };
    },
  );

  // Tags with photo counts for the management page, most used first so typos sink.
  app.get(
    "/captures/tags/manage",
    {
      preValidation: requireAuth,
      schema: {
        response: replies(
          Type.Object({ tags: Type.Array(Type.Object({ tag: Type.String(), count: Type.Integer() })) }),
        ),
      },
    },
    async (request) => {
      const res = await pool.query<{ tag: string; count: string }>(
        `SELECT unnest(tags) AS tag, count(*) AS count FROM ${capturesFor(await viewModes(request))} c WHERE user_id = $1 GROUP BY tag ORDER BY count DESC, tag ASC`,
        [request.user!.id],
      );
      return { tags: res.rows.map((r) => ({ tag: r.tag, count: Number(r.count) })) };
    },
  );

  // Renames a tag everywhere (typos, casing). The DISTINCT re-aggregate merges it into the
  // target tag on photos that already had both. Hidden photos too (only the list leaves them
  // out); trashed ones keep theirs.
  app.patch(
    "/captures/tags/rename",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object({ from: Type.String(), to: Type.String() }, { additionalProperties: false }),
        response: replies(Updated),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      // Blank after trimming is refused here, since the schema can't trim.
      const from = request.body.from.trim();
      const to = request.body.to.trim();
      if (!from || !to) return reply.code(400).send({ error: "from and to are both required" });
      if (from === to) return { ok: true, updated: 0 };

      // Lightroom keyword links follow in the same statement, so they never point at the old name.
      const res = await pool.query<{ id: string }>(
        `WITH links AS (
           UPDATE lightroom_keyword_links SET tag = $2, updated_at = now() WHERE user_id = $3 AND kind = 'tag' AND tag = $1
         )
         UPDATE captures_all SET tags = (
         SELECT array_agg(DISTINCT t ORDER BY t) FROM unnest(array_replace(tags, $1, $2)) AS t
       ) WHERE user_id = $3 AND $1 = ANY(tags) AND deleted_at IS NULL
       RETURNING id`,
        [from, to, userId],
      );
      // Both names are the user's now.
      const renamed = res.rows.map((r) => r.id);
      await pool.query(`DELETE FROM capture_tag_sources WHERE capture_id = ANY($1) AND tag IN ($2, $3)`, [
        renamed,
        from,
        to,
      ]);
      await pool.query(
        markFacetTags("c", "unnest($1::uuid[]) c, (SELECT $2::text AS t) n", "confirmed", "$3", "$4", "$5"),
        [renamed, to, userId, USER_SOURCE, FACET_TAG_SQL_RE],
      );
      syncFilesInBackground(
        userId,
        res.rows.map((r) => r.id),
        request.log,
      );
      return { ok: true, updated: res.rowCount ?? 0 };
    },
  );

  // Deletes a tag everywhere it's used, hidden photos included, like a rename.
  app.delete(
    "/captures/tags",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object({ tag: Type.String() }, { additionalProperties: false }),
        response: replies(Updated),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const tag = request.body.tag.trim();
      if (!tag) return reply.code(400).send({ error: "tag is required" });

      const res = await pool.query<{ id: string }>(
        `WITH links AS (DELETE FROM lightroom_keyword_links WHERE user_id = $2 AND kind = 'tag' AND tag = $1)
         UPDATE captures_all SET tags = array_remove(tags, $1)
          WHERE user_id = $2 AND $1 = ANY(tags) AND deleted_at IS NULL RETURNING id`,
        [tag, userId],
      );
      // An app's re-send doesn't bring it back.
      const removed = res.rows.map((r) => r.id);
      await pool.query(
        `UPDATE capture_tag_sources SET state = 'rejected', updated_at = now() WHERE capture_id = ANY($1) AND tag = $2`,
        [removed, tag],
      );
      await pool.query(
        markFacetTags("c", "unnest($1::uuid[]) c, (SELECT $2::text AS t) n", "rejected", "$3", "$4", "$5"),
        [removed, tag, userId, USER_SOURCE, FACET_TAG_SQL_RE],
      );
      syncFilesInBackground(
        userId,
        res.rows.map((r) => r.id),
        request.log,
      );
      return { ok: true, updated: res.rowCount ?? 0 };
    },
  );
}
