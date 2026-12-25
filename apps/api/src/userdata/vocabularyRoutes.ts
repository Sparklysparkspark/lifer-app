// The user's modes and the names they tag photos with (events, tags), for apps like the Lightroom
// plugin that offer the same vocabulary. Reads only; userdata.read is enough.
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { MODES } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { requireScope } from "../auth/session.js";
import { Nullable, replies, Uuid, withSchemas } from "../lib/schema.js";
import { capturesFor, userModes } from "../lib/modes.js";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const Event = Type.Object({
  id: Uuid(),
  name: Type.String(),
  year: Nullable(Type.Integer({ description: "From the event's start date; null when it has none" })),
});
const Tag = Type.Object({
  facet: Nullable(Type.String({ description: "`Team` for the tag `Team|Lions`; null for a plain tag" })),
  value: Type.String(),
  number: Type.Optional(
    Type.String({ description: "A `Player` tag's shirt number, from the latest season's roster that has one" }),
  ),
});
const VocabularyPage = Type.Object({
  items: Type.Array(Type.Union([Event, Tag])),
  nextCursor: Nullable(Type.String()),
});

// Opaque to callers: the last row's sort key as a JSON array, base64url.
const encodeCursor = (key: string[]) => Buffer.from(JSON.stringify(key)).toString("base64url");
function decodeCursor(cursor: string, size: number): string[] | null {
  try {
    const key: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    return Array.isArray(key) && key.length === size && key.every((k) => typeof k === "string") ? key : null;
  } catch {
    return null;
  }
}

export async function vocabularyRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.get(
    "/userdata/v1/modes",
    {
      preValidation: requireScope("userdata.read"),
      schema: { response: replies(Type.Object({ modes: Type.Array(Type.Enum([...MODES])) })) },
    },
    async (request) => ({ modes: await userModes(request.user!.id) }),
  );

  app.get(
    "/userdata/v1/vocabulary",
    {
      preValidation: requireScope("userdata.read"),
      schema: {
        querystring: Type.Object({
          kind: Type.Enum(["event", "tag"], { description: "`event` for events, `tag` for photo tags" }),
          cursor: Type.Optional(Type.String({ description: "`nextCursor` from the previous page" })),
          limit: Type.Optional(Type.Integer({ minimum: 1, description: "Page size, 1-500 (default 100)" })),
        }),
        response: replies(VocabularyPage),
      },
    },
    async (request, reply) => {
      const { kind } = request.query;
      const limit = Math.min(request.query.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
      const cursor = request.query.cursor ? decodeCursor(request.query.cursor, kind === "event" ? 2 : 1) : null;
      if (request.query.cursor && (!cursor || (kind === "event" && !UUID_RE.test(cursor[1]))))
        return reply.code(400).send({ error: "Invalid cursor" });
      const userId = request.user!.id;
      const source = capturesFor(await userModes(userId));

      if (kind === "event") {
        // An event with no photos yet shows; one whose photos are all in modes that are off doesn't.
        const res = await pool.query<{ id: string; name: string; year: number | null }>(
          `SELECT t.id, t.name, EXTRACT(YEAR FROM t.start_date)::int AS year
           FROM trips t
           WHERE t.user_id = $1 AND t.kind = 'event'
             AND (NOT EXISTS (SELECT 1 FROM library_captures c WHERE c.trip_id = t.id)
                  OR EXISTS (SELECT 1 FROM ${source} c WHERE c.trip_id = t.id))
             AND ($2::text IS NULL OR (t.name, t.id) > ($2::text, $3::uuid))
           ORDER BY t.name, t.id
           LIMIT $4`,
          [userId, cursor?.[0] ?? null, cursor?.[1] ?? null, limit + 1],
        );
        const rows = res.rows.slice(0, limit);
        const last = rows[rows.length - 1];
        return { items: rows, nextCursor: res.rows.length > limit ? encodeCursor([last.name, last.id]) : null };
      }

      // Byte order, so paging is the same whatever the database's collation.
      const res = await pool.query<{ tag: string }>(
        `SELECT DISTINCT t.tag COLLATE "C" AS tag FROM ${source} c, unnest(c.tags) AS t(tag)
         WHERE c.user_id = $1 AND ($2::text IS NULL OR t.tag COLLATE "C" > $2)
         ORDER BY 1
         LIMIT $3`,
        [userId, cursor?.[0] ?? null, limit + 1],
      );
      const rows = res.rows.slice(0, limit);
      // A facet tag is `Facet|value`, split at the first bar.
      const items = rows.map(({ tag }) => {
        const bar = tag.indexOf("|");
        return bar > 0 ? { facet: tag.slice(0, bar), value: tag.slice(bar + 1) } : { facet: null, value: tag };
      });
      const players = items.flatMap((t) => (t.facet === "Player" ? [t.value.toLowerCase()] : []));
      if (players.length) {
        const numbers = new Map(
          (
            await pool.query<{ name: string; number: string }>(
              `SELECT DISTINCT ON (lower(p.name)) lower(p.name) AS name, r.number
               FROM players p JOIN roster r ON r.player_id = p.id LEFT JOIN seasons s ON s.id = r.season_id
               WHERE p.user_id = $1 AND r.number IS NOT NULL AND lower(p.name) = ANY($2::text[])
               ORDER BY lower(p.name), s.starts_on DESC NULLS LAST, r.updated_at DESC`,
              [userId, players],
            )
          ).rows.map((r) => [r.name, r.number]),
        );
        for (const t of items as { facet: string | null; value: string; number?: string }[]) {
          const number = t.facet === "Player" ? numbers.get(t.value.toLowerCase()) : undefined;
          if (number) t.number = number;
        }
      }
      return {
        items,
        nextCursor: res.rows.length > limit ? encodeCursor([rows[rows.length - 1].tag]) : null,
      };
    },
  );
}
