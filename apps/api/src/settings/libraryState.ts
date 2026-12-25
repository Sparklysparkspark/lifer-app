// What the library holds, for the desktop shell's "is this library empty" check before a bring-over
// switches, and for Lifer's line about photos kept in other modes.
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { requireAuth } from "../auth/session.js";
import { userModes } from "../lib/modes.js";
import { replies, withSchemas } from "../lib/schema.js";

export async function libraryStateRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  // requireAuth also takes the shell's launch token, so the shell asks without a window.
  app.get(
    "/settings/library-state",
    {
      preValidation: requireAuth,
      schema: {
        response: replies(
          Type.Object({
            photos: Type.Integer(),
            albums: Type.Integer(),
            trips: Type.Integer(),
            otherModes: Type.Integer(),
          }),
        ),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      // photos: every row, trashed and in modes that are off, so any of them makes the library not empty.
      const res = await pool.query<{ photos: number; albums: number; trips: number; otherModes: number }>(
        `SELECT count(*)::int AS photos,
                count(*) FILTER (WHERE deleted_at IS NULL AND hidden_at IS NULL AND domain <> ALL($2::text[]))::int
                  AS "otherModes",
                (SELECT count(*) FROM albums WHERE user_id = $1)::int AS albums,
                (SELECT count(*) FROM trips WHERE user_id = $1)::int AS trips
           FROM captures_all WHERE user_id = $1`,
        [userId, await userModes(userId)],
      );
      return res.rows[0];
    },
  );
}
