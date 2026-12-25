// The Sports API for seasons and events (docs/plans/sports-implementation.md, SPT1-02). An event is
// a trip of kind 'event', so its name, dates, cover and photos stay the trips routes'; these add its
// Sports facts. Moving photos goes through trips/membership.ts, so filing and Undo match any trip.
// Every route is 404 unless the account has Sports on.
import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { Type } from "typebox";
import { pool, withTransaction } from "@lifer/core/db.js";
import { defaultEventName } from "@lifer/shared";
import { requireAuth } from "../auth/session.js";
import { userModes } from "../lib/modes.js";
import { IdParams, Nullable, Ok, Open, Uuid, notFoundOnInvalidId, replies, withSchemas } from "../lib/schema.js";
import { removeTripRecord } from "../lib/libraryRecords.js";
import { startTrip } from "../trips/routes.js";
import { addToTrip, followTripChange, FILES_MOVING } from "../trips/membership.js";
import { movingTripId } from "../trips/moveFiles.js";
import {
  EVENT_DATE,
  eventsQuery,
  ownsSeason,
  pickSeason,
  readEvent,
  setEventTeams,
  toEvent,
  toSeason,
  type EventFacts,
} from "./events.js";

const Text = Type.String({ minLength: 1, maxLength: 500 });
const Day = Type.String({ format: "date" });
const Side = Nullable(Type.Enum(["home", "away"]));
const TeamsBody = Type.Array(Type.Object({ teamId: Uuid(), side: Side }, { additionalProperties: false }), {
  maxItems: 100,
});
const CaptureIds = Type.Array(Uuid(), { minItems: 1, maxItems: 10000 });

// The event facts a create, a change or a merge's Undo carries.
const FactFields = {
  seasonId: Type.Optional(Nullable(Uuid())),
  startsAt: Type.Optional(Nullable(Type.String({ format: "date-time" }))),
  endsAt: Type.Optional(Nullable(Type.String({ format: "date-time" }))),
  venue: Type.Optional(Nullable(Text)),
  lat: Type.Optional(Nullable(Type.Number({ minimum: -90, maximum: 90 }))),
  lon: Type.Optional(Nullable(Type.Number({ minimum: -180, maximum: 180 }))),
  score: Type.Optional(Nullable(Text)),
  teams: Type.Optional(TeamsBody),
};

const CreateEvent = Type.Object(
  {
    tripId: Type.Optional(Uuid({ description: "An existing trip of kind event to give Sports facts" })),
    name: Type.Optional(Type.String({ minLength: 1 })),
    date: Day,
    sport: Text,
    ...FactFields,
    captureIds: Type.Optional(CaptureIds),
  },
  { additionalProperties: false },
);

const SeasonSchema = Open({
  id: Uuid(),
  sport: Type.String(),
  name: Type.String(),
  startsOn: Nullable(Type.String()),
  endsOn: Nullable(Type.String()),
});

const EventSchema = Open({
  tripId: Uuid(),
  name: Type.String(),
  date: Nullable(Type.String()),
  sport: Type.String(),
  seasonId: Nullable(Uuid()),
  startsAt: Nullable(Type.String()),
  endsAt: Nullable(Type.String()),
  venue: Nullable(Type.String()),
  lat: Nullable(Type.Number()),
  lon: Nullable(Type.Number()),
  score: Nullable(Type.String()),
  teams: Type.Array(Open({ teamId: Uuid(), side: Side, name: Type.String() })),
  photoCount: Type.Integer(),
  firstTakenAt: Nullable(Type.String()),
  lastTakenAt: Nullable(Type.String()),
  coverPhotoId: Nullable(Uuid()),
});

const Moved = {
  changed: Type.Integer(),
  movingFiles: Type.Boolean({ description: "Files are moving to their new folders; see /places/file-moves/status" }),
};

const eventNotFound = notFoundOnInvalidId("Event not found");
const seasonNotFound = notFoundOnInvalidId("Season not found");
const SEASON_TAKEN = "That sport already has a season with that name";

/** A refusal inside a transaction: rolls it back, then answers 4xx. */
class Refusal extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

/** Runs `fn` in a transaction; a Refusal rolls it back and is returned for the caller to answer. */
async function refusable<T>(fn: (client: PoolClient) => Promise<T>): Promise<T | Refusal> {
  try {
    return await withTransaction(fn);
  } catch (err) {
    if (err instanceof Refusal) return err;
    throw err;
  }
}

const isUniqueViolation = (err: unknown) => (err as { code?: string }).code === "23505";

/** Writes an event's Sports facts: the given fields replace the stored ones, null included. */
async function writeFacts(
  db: Parameters<typeof setEventTeams>[0],
  userId: string,
  tripId: string,
  facts: Partial<EventFacts>,
) {
  if (facts.seasonId && !(await ownsSeason(db, userId, facts.seasonId))) throw new Refusal(400, "Unknown season");
  const keys = ["sport", "seasonId", "startsAt", "endsAt", "venue", "lat", "lon", "score"] as const;
  const columns = ["sport", "season_id", "starts_at", "ends_at", "venue", "lat", "lon", "score"];
  const sets: string[] = [];
  const values: unknown[] = [tripId, userId];
  keys.forEach((k, i) => {
    if (!(k in facts)) return;
    values.push(facts[k] ?? null);
    sets.push(`${columns[i]} = $${values.length}`);
  });
  if (sets.length > 0) {
    try {
      await db.query(`UPDATE sports_events SET ${sets.join(", ")} WHERE trip_id = $1 AND user_id = $2`, values);
    } catch (err) {
      if ((err as { code?: string }).code === "23514") throw new Refusal(400, "The end can't be before the start");
      throw err;
    }
  }
  if (facts.teams) await setEventTeams(db, userId, tripId, facts.teams);
}

export async function sportsRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  // After requireAuth: Sports off means the section isn't there.
  fastify.addHook("preHandler", async (request, reply) => {
    if (request.user && !(await userModes(request.user.id)).includes("sports"))
      return reply.code(404).send({ error: "Not found" });
  });

  // ---- Seasons ----

  app.get(
    "/sports/seasons",
    {
      preValidation: requireAuth,
      schema: {
        querystring: Type.Object({ sport: Type.Optional(Text) }, { additionalProperties: false }),
        response: replies(Open({ items: Type.Array(SeasonSchema) })),
      },
    },
    async (request) => {
      const res = await pool.query(
        `SELECT id, sport, name, starts_on::text, ends_on::text FROM seasons
          WHERE user_id = $1 AND ($2::text IS NULL OR sport = $2)
          ORDER BY starts_on DESC NULLS LAST, lower(name), id`,
        [request.user!.id, request.query.sport ?? null],
      );
      return { items: res.rows.map(toSeason) };
    },
  );

  app.post(
    "/sports/seasons",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          { sport: Text, name: Text, startsOn: Type.Optional(Nullable(Day)), endsOn: Type.Optional(Nullable(Day)) },
          { additionalProperties: false },
        ),
        response: replies(SeasonSchema, 201),
      },
    },
    async (request, reply) => {
      const { sport, startsOn, endsOn } = request.body;
      const name = request.body.name.trim();
      if (!name) return reply.code(400).send({ error: "name can't be empty" });
      if (startsOn && endsOn && endsOn < startsOn)
        return reply.code(400).send({ error: "The end date can't be before the start date" });
      try {
        const res = await pool.query(
          `INSERT INTO seasons (user_id, sport, name, starts_on, ends_on) VALUES ($1, $2, $3, $4, $5)
           RETURNING id, sport, name, starts_on::text, ends_on::text`,
          [request.user!.id, sport, name, startsOn ?? null, endsOn ?? null],
        );
        return reply.code(201).send(toSeason(res.rows[0]));
      } catch (err) {
        if (isUniqueViolation(err)) return reply.code(409).send({ error: SEASON_TAKEN });
        throw err;
      }
    },
  );

  // A sent field replaces the stored one, null included.
  app.patch(
    "/sports/seasons/:id",
    {
      preValidation: requireAuth,
      config: seasonNotFound,
      schema: {
        params: IdParams,
        body: Type.Object(
          { name: Type.Optional(Text), startsOn: Type.Optional(Nullable(Day)), endsOn: Type.Optional(Nullable(Day)) },
          { additionalProperties: false, minProperties: 1 },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const { name } = request.body;
      if (name !== undefined && !name.trim()) return reply.code(400).send({ error: "name can't be empty" });
      const given = (k: "startsOn" | "endsOn") => k in request.body;
      const done = await refusable(async (client) => {
        const res = await client
          .query(
            `UPDATE seasons SET name = COALESCE($3, name),
                  starts_on = CASE WHEN $4::boolean THEN $5::date ELSE starts_on END,
                  ends_on = CASE WHEN $6::boolean THEN $7::date ELSE ends_on END
            WHERE id = $1 AND user_id = $2
            RETURNING (starts_on <= ends_on) IS NOT FALSE AS ordered`,
            [
              request.params.id,
              request.user!.id,
              name?.trim() ?? null,
              given("startsOn"),
              request.body.startsOn ?? null,
              given("endsOn"),
              request.body.endsOn ?? null,
            ],
          )
          .catch((err: unknown) => {
            throw isUniqueViolation(err) ? new Refusal(409, SEASON_TAKEN) : err;
          });
        if (!res.rows[0]) throw new Refusal(404, "Season not found");
        // The table has no date check, so an inverted pair is rolled back.
        if (!res.rows[0].ordered) throw new Refusal(400, "The end date can't be before the start date");
      });
      if (done instanceof Refusal) return reply.code(done.status).send({ error: done.message });
      return { ok: true };
    },
  );

  // Its events stay, with no season.
  app.delete(
    "/sports/seasons/:id",
    {
      preValidation: requireAuth,
      config: seasonNotFound,
      schema: { params: IdParams, response: replies(Ok) },
    },
    async (request, reply) => {
      const res = await pool.query(`DELETE FROM seasons WHERE id = $1 AND user_id = $2`, [
        request.params.id,
        request.user!.id,
      ]);
      if (!res.rowCount) return reply.code(404).send({ error: "Season not found" });
      return { ok: true };
    },
  );

  // ---- Events ----

  // Newest first, by the event's day; `total` counts every match for the pager.
  app.get(
    "/sports/events",
    {
      preValidation: requireAuth,
      schema: {
        querystring: Type.Object(
          {
            seasonId: Type.Optional(Uuid()),
            sport: Type.Optional(Text),
            from: Type.Optional(Day),
            to: Type.Optional(Day),
            limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500, default: 100 })),
            offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
          },
          { additionalProperties: false },
        ),
        response: replies(Open({ items: Type.Array(EventSchema), total: Type.Integer() })),
      },
    },
    async (request) => {
      const q = request.query;
      const res = await pool.query(
        eventsQuery(
          `($2::uuid IS NULL OR se.season_id = $2) AND ($3::text IS NULL OR se.sport = $3)
           AND ($4::date IS NULL OR ${EVENT_DATE} >= $4) AND ($5::date IS NULL OR ${EVENT_DATE} <= $5)`,
          `ORDER BY ${EVENT_DATE} DESC NULLS LAST, se.starts_at DESC NULLS LAST, se.trip_id LIMIT $6 OFFSET $7`,
        ),
        [
          request.user!.id,
          q.seasonId ?? null,
          q.sport ?? null,
          q.from ?? null,
          q.to ?? null,
          q.limit ?? 100,
          q.offset ?? 0,
        ],
      );
      return { items: res.rows.map(toEvent), total: Number(res.rows[0]?.total ?? 0) };
    },
  );

  app.get(
    "/sports/events/:id",
    {
      preValidation: requireAuth,
      config: eventNotFound,
      schema: { params: IdParams, response: replies(EventSchema) },
    },
    async (request, reply) => {
      const event = await readEvent(pool, request.user!.id, request.params.id);
      if (!event) return reply.code(404).send({ error: "Event not found" });
      return event;
    },
  );

  // Makes a trip of kind event (or takes an existing one, `tripId`) and its Sports row in one
  // transaction; `captureIds` move into it, which is also how an event is split. Undo: DELETE it.
  app.post(
    "/sports/events",
    {
      preValidation: requireAuth,
      schema: {
        body: CreateEvent,
        response: replies(Open({ tripId: Uuid(), seasonId: Nullable(Uuid()), ...Moved }), 201),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { tripId: givenTrip, date, sport, captureIds, ...rest } = request.body;
      const made = await refusable(async (client) => {
        let tripId = givenTrip;
        if (tripId) {
          const trip = await client.query<{ kind: string; taken: boolean }>(
            `SELECT kind, EXISTS (SELECT 1 FROM sports_events WHERE trip_id = t.id) AS taken
               FROM trips t WHERE id = $1 AND user_id = $2 FOR UPDATE`,
            [tripId, userId],
          );
          if (!trip.rows[0]) throw new Refusal(404, "Trip not found");
          if (trip.rows[0].kind !== "event") throw new Refusal(400, "That trip isn't an event");
          if (trip.rows[0].taken) throw new Refusal(409, "That event already has Sports details");
        } else {
          const started = await startTrip(client, userId, {
            name: request.body.name ?? defaultEventName({ date, venue: rest.venue }),
            startDate: date,
            endDate: date,
            kind: "event",
          });
          if ("error" in started) throw new Refusal(400, started.error);
          tripId = started.id;
        }
        const seasonId = rest.seasonId === undefined ? await pickSeason(client, userId, sport, date) : rest.seasonId;
        await client.query(`INSERT INTO sports_events (trip_id, user_id, sport) VALUES ($1, $2, $3)`, [
          tripId,
          userId,
          sport,
        ]);
        await writeFacts(client, userId, tripId, { ...rest, seasonId });
        const moved = captureIds ? await addToTrip(client, userId, tripId, captureIds) : { moved: [], versions: [] };
        return { tripId, seasonId, ...moved };
      });
      if (made instanceof Refusal) return reply.code(made.status).send({ error: made.message });
      return reply.code(201).send({
        tripId: made.tripId,
        seasonId: made.seasonId,
        ...followTripChange(userId, made.moved, made.versions),
      });
    },
  );

  // An event's Sports facts; its name and dates are PATCH /trips/:id's. Undo: PATCH the old values.
  app.patch(
    "/sports/events/:id",
    {
      preValidation: requireAuth,
      config: eventNotFound,
      schema: {
        params: IdParams,
        body: Type.Object(
          { sport: Type.Optional(Text), ...FactFields },
          { additionalProperties: false, minProperties: 1 },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const result = await refusable(async (client) => {
        const own = await client.query(`SELECT 1 FROM sports_events WHERE trip_id = $1 AND user_id = $2 FOR UPDATE`, [
          request.params.id,
          userId,
        ]);
        if (!own.rowCount) throw new Refusal(404, "Event not found");
        await writeFacts(client, userId, request.params.id, request.body);
      });
      if (result instanceof Refusal) return reply.code(result.status).send({ error: result.message });
      return { ok: true };
    },
  );

  // Deletes the event and its trip; its photos stay, in no trip.
  app.delete(
    "/sports/events/:id",
    {
      preValidation: requireAuth,
      config: eventNotFound,
      schema: { params: IdParams, response: replies(Ok) },
    },
    async (request, reply) => {
      if (movingTripId() === request.params.id) return reply.code(409).send({ error: FILES_MOVING });
      const res = await pool.query<{ source_folder: string; destination_folder: string | null }>(
        `DELETE FROM trips t USING sports_events se
          WHERE t.id = $1 AND t.user_id = $2 AND se.trip_id = t.id
          RETURNING t.source_folder, t.destination_folder`,
        [request.params.id, request.user!.id],
      );
      const gone = res.rows[0];
      if (!gone) return reply.code(404).send({ error: "Event not found" });
      removeTripRecord(request.params.id, gone.source_folder, gone.destination_folder);
      return { ok: true };
    },
  );

  // Moves every photo of `eventId` into this event and deletes `eventId`, in one transaction.
  // `merged` is the gone event as a POST /sports/events body, which is the Undo.
  app.post(
    "/sports/events/:id/merge",
    {
      preValidation: requireAuth,
      config: eventNotFound,
      schema: {
        params: IdParams,
        body: Type.Object({ eventId: Uuid() }, { additionalProperties: false }),
        response: replies(
          Open({
            ...Moved,
            merged: Open({
              name: Type.String(),
              date: Type.String(),
              sport: Type.String(),
              seasonId: Nullable(Uuid()),
              startsAt: Nullable(Type.String()),
              endsAt: Nullable(Type.String()),
              venue: Nullable(Type.String()),
              lat: Nullable(Type.Number()),
              lon: Nullable(Type.Number()),
              score: Nullable(Type.String()),
              teams: Type.Array(Open({ teamId: Uuid(), side: Side })),
              captureIds: Type.Array(Uuid()),
            }),
          }),
        ),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const into = request.params.id;
      const from = request.body.eventId;
      if (from === into) return reply.code(400).send({ error: "An event can't merge with itself" });
      if ([into, from].includes(movingTripId() ?? "")) return reply.code(409).send({ error: FILES_MOVING });
      const done = await refusable(async (client) => {
        const own = await client.query(
          `SELECT trip_id FROM sports_events WHERE trip_id = ANY($1::uuid[]) AND user_id = $2 FOR UPDATE`,
          [[into, from], userId],
        );
        if (own.rowCount !== 2) throw new Refusal(404, "Event not found");
        const gone = (await readEvent(client, userId, from))!;
        const photos = await client.query<{ id: string }>(
          `SELECT id FROM library_captures WHERE trip_id = $1 AND user_id = $2 ORDER BY taken_at, id`,
          [from, userId],
        );
        const captureIds = photos.rows.map((r) => r.id);
        const moved = captureIds.length
          ? await addToTrip(client, userId, into, captureIds)
          : { moved: [], versions: [] };
        const trip = await client.query<{ source_folder: string; destination_folder: string | null }>(
          `DELETE FROM trips WHERE id = $1 AND user_id = $2 RETURNING source_folder, destination_folder`,
          [from, userId],
        );
        return { gone, captureIds, moved, trip: trip.rows[0] };
      });
      if (done instanceof Refusal) return reply.code(done.status).send({ error: done.message });
      removeTripRecord(from, done.trip.source_folder, done.trip.destination_folder);
      const { gone } = done;
      return {
        ...followTripChange(userId, done.moved.moved, done.moved.versions),
        merged: {
          name: gone.name,
          date: gone.date ?? new Date().toISOString().slice(0, 10),
          sport: gone.sport,
          seasonId: gone.seasonId,
          startsAt: gone.startsAt,
          endsAt: gone.endsAt,
          venue: gone.venue,
          lat: gone.lat,
          lon: gone.lon,
          score: gone.score,
          teams: gone.teams.map(({ teamId, side }) => ({ teamId, side })),
          captureIds: done.captureIds,
        },
      };
    },
  );
}
