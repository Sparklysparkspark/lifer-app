// Events' entry lists: preview a file, save a list (the answer is what Undo sends back), export it,
// and apply a typed car number to photos. Every route is 404 unless the account has Vehicles on.
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool, withTransaction } from "@lifer/core/db.js";
import { FACET_VALUE_MAX, facetValueProblem } from "@lifer/shared";
import { requireAuth, requireScope } from "../auth/session.js";
import { userModes } from "../lib/modes.js";
import { contentDisposition } from "../lib/httpFile.js";
import { IdParams, Nullable, Uuid, notFoundOnInvalidId, replies, withSchemas } from "../lib/schema.js";
import { MOVE_MAX } from "../captures/moveMode.js";
import { syncFilesInBackground } from "../captures/tags.js";
import { MAX_ROSTER_BYTES, MAX_ROSTER_LINES } from "../sports/rosterFiles.js";
import { applyEntryCode, formatEntries, listEntries, ownsEvent, parseEntries, replaceEntries } from "./entryLists.js";

const NUMBER = "^[0-9A-Za-z-]{1,12}$";
const Value = Nullable(Type.String({ minLength: 1, maxLength: FACET_VALUE_MAX }));
const Entry = Type.Object(
  { number: Type.String({ pattern: NUMBER }), player: Value, team: Value, car: Value, class: Value },
  { additionalProperties: false },
);
const Entries = Type.Object({ entries: Type.Array(Entry) });
const Format = Type.Union([Type.Literal("lines"), Type.Literal("photomechanic"), Type.Literal("csv")]);
const notFound = { error: "Event not found" };

export async function vehicleEntryListRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  // After requireAuth: Vehicles off means the section isn't there.
  fastify.addHook("preHandler", async (request, reply) => {
    if (request.user && !(await userModes(request.user.id)).includes("vehicles"))
      return reply.code(404).send({ error: "Not found" });
  });
  const event = { config: notFoundOnInvalidId("Event not found") };

  app.get(
    "/vehicles/events/:id/entries",
    { preValidation: requireAuth, ...event, schema: { params: IdParams, response: replies(Entries) } },
    async (request, reply) => {
      if (!(await ownsEvent(pool, request.user!.id, request.params.id))) return reply.code(404).send(notFound);
      return { entries: await listEntries(pool, request.params.id) };
    },
  );

  // What a file holds, with its problems by line, before anything is saved.
  app.post(
    "/vehicles/events/:id/entries/preview",
    {
      preValidation: requireScope("photos.write"),
      ...event,
      schema: {
        params: IdParams,
        body: Type.Object(
          { format: Format, text: Type.String({ maxLength: MAX_ROSTER_BYTES }) },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            entries: Type.Array(
              Type.Object({
                number: Type.String(),
                player: Nullable(Type.String()),
                team: Nullable(Type.String()),
                car: Nullable(Type.String()),
                class: Nullable(Type.String()),
                line: Type.Optional(Type.Integer()),
              }),
            ),
            problems: Type.Array(
              Type.Object({ line: Type.Integer({ description: "0: the whole file" }), code: Type.String() }),
            ),
          }),
        ),
      },
    },
    async (request, reply) => {
      if (!(await ownsEvent(pool, request.user!.id, request.params.id))) return reply.code(404).send(notFound);
      return parseEntries(request.body.text, request.body.format);
    },
  );

  // Puts these entries in place of the list. The answer is the list before, for Undo.
  app.put(
    "/vehicles/events/:id/entries",
    {
      preValidation: requireScope("photos.write"),
      ...event,
      schema: {
        params: IdParams,
        body: Type.Object(
          { entries: Type.Array(Entry, { maxItems: MAX_ROSTER_LINES }) },
          { additionalProperties: false },
        ),
        response: replies(Entries),
      },
    },
    async (request, reply) => {
      const entries = request.body.entries.map((e) => ({
        number: e.number,
        player: e.player?.trim() || null,
        team: e.team?.trim() || null,
        car: e.car?.trim() || null,
        class: e.class?.trim() || null,
      }));
      const numbers = new Set(entries.map((e) => e.number.toLowerCase()));
      if (numbers.size < entries.length)
        return reply.code(400).send({ error: "A number is on the list twice", code: "duplicate_number" });
      if (entries.some((e) => [e.player, e.team, e.car, e.class].some((v) => v && facetValueProblem(v))))
        return reply.code(400).send({ error: "A value can't contain | or control characters", code: "bad_value" });
      const before = await withTransaction(async (db) => {
        if (!(await ownsEvent(db, request.user!.id, request.params.id))) return null;
        const was = await listEntries(db, request.params.id);
        await replaceEntries(db, request.params.id, entries);
        return was;
      });
      return before ? { entries: before } : reply.code(404).send(notFound);
    },
  );

  app.get(
    "/vehicles/events/:id/entries/export",
    {
      preValidation: requireAuth,
      ...event,
      schema: {
        params: IdParams,
        querystring: Type.Object({ format: Format }),
        response: replies(Type.String({ description: "The entry list file" })),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const trip = await pool.query<{ name: string }>(
        `SELECT name FROM trips WHERE id = $1 AND user_id = $2 AND kind = 'event'`,
        [request.params.id, userId],
      );
      if (!trip.rows[0]) return reply.code(404).send(notFound);
      const { format } = request.query;
      reply.header("Content-Type", `${format === "csv" ? "text/csv" : "text/plain"}; charset=utf-8`);
      reply.header(
        "Content-Disposition",
        contentDisposition(`${trip.rows[0].name}.${format === "csv" ? "csv" : "txt"}`),
      );
      // The route's JSON response schema doesn't apply to a string body sent raw.
      return reply.send(formatEntries(await listEntries(pool, request.params.id), format) as never);
    },
  );

  // A typed car number on photos: Car| plus the driver, team and class from each photo's event list.
  app.post(
    "/vehicles/photos/entry",
    {
      preValidation: requireScope("photos.write"),
      schema: {
        body: Type.Object(
          {
            captureIds: Type.Array(Uuid(), { minItems: 1, maxItems: MOVE_MAX }),
            number: Type.String({ pattern: NUMBER }),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            tagged: Type.Array(Uuid(), { description: "Photos it reached" }),
            skipped: Type.Integer({ description: "Photos left alone because they have another car number" }),
            added: Type.Array(Type.Object({ tag: Type.String(), captureIds: Type.Array(Uuid()) }), {
              description: "Each tag with the photos that lacked it: take it off those to undo",
            }),
            // The catalog entry the list's car names, to offer.
            subject: Nullable(Type.Object({ id: Uuid(), name: Type.String() })),
          }),
        ),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const out = await applyEntryCode(userId, request.body.captureIds, request.body.number);
      syncFilesInBackground(userId, [...new Set(out.added.flatMap((a) => a.captureIds))], request.log);
      return out;
    },
  );
}
