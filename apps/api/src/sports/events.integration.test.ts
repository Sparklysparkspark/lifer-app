// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database:
//   TEST_DATABASE_URL=postgres://lifer:lifer@localhost:5432/lifer_test npx vitest run sports/events
// Seasons and events: each action and its Undo, the season picked for an event, one account's
// events hidden from another, and a page of 500 events.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  return { user: "5b0e75a0-0000-4000-8000-000000000a01" };
});
const url = process.env.TEST_DATABASE_URL;
const USER = "5b0e75a0-0000-4000-8000-000000000a01";
const OTHER = "5b0e75a0-0000-4000-8000-000000000a02";

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: auth.user, email: "sports-events@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});
// Files follow in the background; nothing here has a file.
vi.mock("../uploads/managedFolders.js", async (original) => ({
  ...(await original<typeof import("../uploads/managedFolders.js")>()),
  refileCapture: vi.fn(async () => 0),
}));

interface Event {
  tripId: string;
  name: string;
  date: string;
  sport: string;
  seasonId: string | null;
  venue: string | null;
  score: string | null;
  teams: Array<{ teamId: string; side: string | null; name: string }>;
  photoCount: number;
}

describe.skipIf(!url)("sports events and seasons", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let n = 0;

  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", route: string, payload?: object) =>
    app.inject({ method, url: `/api${route}`, payload });
  const json = async <T>(method: "GET" | "POST" | "PATCH" | "DELETE", route: string, payload?: object) =>
    (await call(method, route, payload)).json() as T;
  const event = (id: string) => json<Event>("GET", `/sports/events/${id}`);
  const tripOf = async (captureId: string) =>
    (await db.query<{ trip_id: string | null }>(`SELECT trip_id FROM captures_all WHERE id = $1`, [captureId])).rows[0]
      .trip_id;

  async function photos(count: number, takenAt = "2026-03-14T15:00:00Z") {
    const res = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at)
       SELECT $1, 'sports', 'sports-ev-' || $2 || '-' || i, $3::timestamptz + i * interval '1 second'
         FROM generate_series(1, $4::int) i RETURNING id`,
      [USER, n++, takenAt, count],
    );
    return res.rows.map((r) => r.id);
  }

  async function wipe() {
    await db.query(`DELETE FROM captures_all WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM trips WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM seasons WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM teams WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM players WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM sync_tombstones WHERE user_id = ANY($1)`, [[USER, OTHER]]);
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-sports-events-"));
    process.env.DATA_DIR = dir;
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    await wipe();
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [[USER, OTHER]]);
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES
         ($1, 'sports-events@test', 'x', '{general,sports}'), ($2, 'sports-events-other@test', 'x', '{sports}')`,
      [USER, OTHER],
    );
    const { sportsRoutes } = await import("./routes.js");
    const { tripMembershipRoutes } = await import("../trips/membership.js");
    app = Fastify();
    await app.register(sportsRoutes, { prefix: "/api" });
    await app.register(tripMembershipRoutes, { prefix: "/api" });
    await app.ready();
  });

  beforeEach(async () => {
    auth.user = USER;
    await wipe();
  });

  afterAll(async () => {
    await app?.close();
    await wipe();
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [[USER, OTHER]]);
    await db.end();
    const { refileJob } = await import("../uploads/reorganizeOriginals.js");
    await refileJob.settled();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("makes, changes and deletes a season; a taken name and an inverted span are refused", async () => {
    const made = await call("POST", "/sports/seasons", {
      sport: "soccer",
      name: "2026 Spring",
      startsOn: "2026-03-01",
    });
    expect(made.statusCode).toBe(201);
    const { id } = made.json() as { id: string };
    expect((await call("POST", "/sports/seasons", { sport: "soccer", name: "2026 spring" })).statusCode).toBe(409);
    expect((await call("PATCH", `/sports/seasons/${id}`, { endsOn: "2026-02-01" })).statusCode).toBe(400);
    expect((await call("PATCH", `/sports/seasons/${id}`, { name: "Spring", endsOn: "2026-06-30" })).statusCode).toBe(
      200,
    );
    // Undo of the change: the old values back.
    await call("PATCH", `/sports/seasons/${id}`, { name: "2026 Spring", endsOn: null });
    const { items } = await json<{ items: Array<{ name: string; endsOn: string | null }> }>("GET", "/sports/seasons");
    expect(items).toEqual([expect.objectContaining({ name: "2026 Spring", startsOn: "2026-03-01", endsOn: null })]);
    expect((await call("DELETE", `/sports/seasons/${id}`)).statusCode).toBe(200);
    expect((await json<{ items: unknown[] }>("GET", "/sports/seasons")).items).toEqual([]);
  });

  it("undoes a season delete: the season comes back with its events and roster places; an unknown sport is refused", async () => {
    expect((await call("POST", "/sports/seasons", { sport: "quidditch", name: "2026" })).statusCode).toBe(400);
    const season = await json<{ id: string }>("POST", "/sports/seasons", {
      sport: "soccer",
      name: "2026 Spring",
      startsOn: "2026-03-01",
    });
    const ev = await json<{ tripId: string }>("POST", "/sports/events", {
      date: "2026-03-14",
      sport: "soccer",
      seasonId: season.id,
    });
    const team = (
      await db.query<{ id: string }>(
        `INSERT INTO teams (user_id, sport, name) VALUES ($1, 'soccer', 'Riverside Lions') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    const player = (
      await db.query<{ id: string }>(`INSERT INTO players (user_id, name) VALUES ($1, 'Sam Lee') RETURNING id`, [USER])
    ).rows[0].id;
    await db.query(
      `INSERT INTO roster (user_id, team_id, player_id, season_id, number, position) VALUES ($1, $2, $3, $4, '7', 'Keeper')`,
      [USER, team, player, season.id],
    );

    const { removed } = await json<{ removed: Record<string, unknown> }>("DELETE", `/sports/seasons/${season.id}`);
    expect(removed).toEqual({
      sport: "soccer",
      name: "2026 Spring",
      startsOn: "2026-03-01",
      endsOn: null,
      eventIds: [ev.tripId],
      roster: [{ teamId: team, playerId: player, number: "7", position: "Keeper" }],
    });
    expect((await event(ev.tripId)).seasonId).toBeNull();
    expect((await db.query(`SELECT 1 FROM roster WHERE player_id = $1`, [player])).rowCount).toBe(0);

    const back = await call("POST", "/sports/seasons", removed);
    expect(back.statusCode).toBe(201);
    const id = (back.json() as { id: string }).id;
    expect((await event(ev.tripId)).seasonId).toBe(id);
    expect(
      (await db.query(`SELECT number, position FROM roster WHERE player_id = $1 AND season_id = $2`, [player, id]))
        .rows,
    ).toEqual([{ number: "7", position: "Keeper" }]);
  });

  it("makes an event as a trip of kind event, in the season its date falls in or a year season; Undo deletes it", async () => {
    const spring = (
      await json<{ id: string }>("POST", "/sports/seasons", {
        sport: "soccer",
        name: "2026 Spring",
        startsOn: "2026-03-01",
        endsOn: "2026-05-31",
      })
    ).id;
    const ids = await photos(3);
    const made = await call("POST", "/sports/events", {
      date: "2026-03-14",
      sport: "soccer",
      venue: "Riverside Park",
      captureIds: ids,
    });
    expect(made.statusCode).toBe(201);
    const { tripId, seasonId, changed } = made.json() as { tripId: string; seasonId: string; changed: number };
    expect(seasonId).toBe(spring);
    expect(changed).toBe(3);
    const trip = (await db.query(`SELECT name, kind, start_date::text FROM trips WHERE id = $1`, [tripId])).rows[0];
    expect(trip).toEqual({ name: "2026-03-14 Riverside Park", kind: "event", start_date: "2026-03-14" });
    expect(await event(tripId)).toMatchObject({ sport: "soccer", venue: "Riverside Park", photoCount: 3 });

    // Outside every season: the year's season, made once and then reused.
    const a = await json<{ seasonId: string }>("POST", "/sports/events", { date: "2026-09-05", sport: "soccer" });
    const b = await json<{ seasonId: string }>("POST", "/sports/events", { date: "2026-10-10", sport: "soccer" });
    expect(a.seasonId).toBe(b.seasonId);
    const year = (await db.query(`SELECT name FROM seasons WHERE id = $1`, [a.seasonId])).rows[0];
    expect(year.name).toBe("2026");
    // A second sport's year season names its sport, so the two don't share a Sports/2026 folder.
    const hoops = await json<{ seasonId: string }>("POST", "/sports/events", {
      date: "2026-09-12",
      sport: "basketball",
    });
    expect((await db.query(`SELECT name FROM seasons WHERE id = $1`, [hoops.seasonId])).rows[0].name).toBe(
      "2026 Basketball",
    );

    // Undo of the create: the event and its trip go, its photos stay in no trip.
    expect((await call("DELETE", `/sports/events/${tripId}`)).statusCode).toBe(200);
    expect((await call("GET", `/sports/events/${tripId}`)).statusCode).toBe(404);
    expect((await db.query(`SELECT 1 FROM trips WHERE id = $1`, [tripId])).rowCount).toBe(0);
    expect(await tripOf(ids[0])).toBeNull();
    expect((await db.query(`SELECT count(*)::int AS n FROM captures_all WHERE id = ANY($1)`, [ids])).rows[0].n).toBe(3);
  });

  it("shows an evening game on its local day, not the UTC day its start falls on", async () => {
    // 7 pm in Los Angeles is 02:00 UTC the next day.
    const { tripId } = await json<{ tripId: string }>("POST", "/sports/events", {
      date: "2026-03-14",
      sport: "soccer",
      startsAt: "2026-03-15T02:00:00Z",
    });
    expect((await event(tripId)).date).toBe("2026-03-14");
    const day = await json<{ items: Event[] }>("GET", "/sports/events?from=2026-03-14&to=2026-03-14");
    expect(day.items.map((e) => e.tripId)).toEqual([tripId]);
  });

  it("offers import photos to the event they fit and splits the rest into new events, guessing from the venue", async () => {
    await db.query(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder, start_date, end_date)
       VALUES ($1, 'Spring break', '/nowhere', '/nowhere', '2026-03-10', '2026-03-20')`,
      [USER],
    );
    const lions = (
      await db.query<{ id: string }>(
        `INSERT INTO teams (user_id, sport, name) VALUES ($1, 'soccer', 'Riverside Lions') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    const park = { lat: 40.0, lon: -75.0 };
    const game = await json<{ tripId: string }>("POST", "/sports/events", {
      name: "Lions v Tigers",
      date: "2026-03-14",
      sport: "soccer",
      startsAt: "2026-03-14T10:00:00Z",
      endsAt: "2026-03-14T12:00:00Z",
      venue: "Riverside Park",
      ...park,
      teams: [{ teamId: lions, side: "home" }],
    });
    const shot = (start: string, n: number, prefix: string) =>
      Array.from({ length: n }, (_, i) => ({
        key: `${prefix}${i}`,
        takenAt: new Date(new Date(start).getTime() + i * 60_000).toISOString(),
        ...park,
      }));
    const photos = [...shot("2026-03-14T10:05:00Z", 20, "a"), ...shot("2026-03-14T15:00:00Z", 30, "b")];
    const groups = [{ key: "day", times: photos.map((p) => p.takenAt), points: photos.map(() => park), regionIds: [] }];

    // Wildlife and General answers are the trips answer as it always was.
    const plain = (await call("POST", "/trips/import-suggestions", { groups })).body;
    expect(JSON.parse(plain)).toEqual({
      groups: [{ key: "day", trips: [expect.objectContaining({ name: "Spring break" })] }],
    });
    for (const mode of ["wildlife", "general"])
      expect((await call("POST", "/trips/import-suggestions", { groups, mode, photos })).body).toBe(plain);
    expect((await call("POST", "/trips/import-suggestions", { groups, mode: "boats" })).statusCode).toBe(400);

    const sports = await json<{
      groups: unknown[];
      events: Array<{ id: string; name: string; photoKeys: string[] }>;
      newEvents: Array<Record<string, unknown>>;
    }>("POST", "/trips/import-suggestions", { groups, mode: "sports", photos });
    expect(sports.groups).toEqual(JSON.parse(plain).groups);
    expect(sports.events).toEqual([
      { id: game.tripId, name: "Lions v Tigers", photoKeys: photos.slice(0, 20).map((p) => p.key) },
    ]);
    expect(sports.newEvents).toEqual([
      {
        from: "2026-03-14T15:00:00.000Z",
        to: "2026-03-14T15:29:00.000Z",
        count: 30,
        photoKeys: photos.slice(20).map((p) => p.key),
        venue: "Riverside Park",
        ...park,
        sport: "soccer",
        teams: [{ teamId: lions, side: "home", name: "Riverside Lions" }],
      },
    ]);

    // A camera two hours slow: with the fix, its photos fit the game.
    const slow = shot("2026-03-14T08:30:00Z", 15, "c");
    const fixed = await json<{ events: Array<{ photoKeys: string[] }>; newEvents: unknown[] }>(
      "POST",
      "/trips/import-suggestions",
      { groups: [], mode: "sports", photos: slow, clockOffsetMinutes: 120 },
    );
    expect(fixed.events[0].photoKeys).toHaveLength(15);
    expect(fixed.newEvents).toEqual([]);
  });

  it("gives Sports details to an existing event trip, but not to a plain trip", async () => {
    const trip = async (kind: string) =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind) VALUES ($1, 'Lions v Tigers', '/nowhere', '/nowhere', $2) RETURNING id`,
          [USER, kind],
        )
      ).rows[0].id;
    const ev = await trip("event");
    const made = await call("POST", "/sports/events", { tripId: ev, date: "2026-03-14", sport: "soccer" });
    expect(made.statusCode).toBe(201);
    expect((await event(ev)).name).toBe("Lions v Tigers");
    expect((await call("POST", "/sports/events", { tripId: ev, date: "2026-03-14", sport: "soccer" })).statusCode).toBe(
      409,
    );
    expect(
      (await call("POST", "/sports/events", { tripId: await trip("trip"), date: "2026-03-14", sport: "soccer" }))
        .statusCode,
    ).toBe(400);
  });

  it("changes an event's facts and teams; Undo puts the old ones back", async () => {
    const lions = (
      await db.query<{ id: string }>(
        `INSERT INTO teams (user_id, sport, name) VALUES ($1, 'soccer', 'Riverside Lions'), ($1, 'soccer', 'Hill Tigers') RETURNING id`,
        [USER],
      )
    ).rows.map((r) => r.id);
    const { tripId } = await json<{ tripId: string }>("POST", "/sports/events", {
      date: "2026-03-14",
      sport: "soccer",
      venue: "Riverside Park",
    });
    const before = await event(tripId);
    const patched = await call("PATCH", `/sports/events/${tripId}`, {
      score: "2-1",
      venue: null,
      teams: [
        { teamId: lions[0], side: "home" },
        { teamId: lions[1], side: "away" },
      ],
    });
    expect(patched.statusCode).toBe(200);
    const after = await event(tripId);
    expect(after).toMatchObject({ score: "2-1", venue: null });
    expect(after.teams.map((t) => [t.name, t.side])).toEqual([
      ["Riverside Lions", "home"],
      ["Hill Tigers", "away"],
    ]);
    await call("PATCH", `/sports/events/${tripId}`, { score: before.score, venue: before.venue, teams: [] });
    expect(await event(tripId)).toMatchObject({ score: null, venue: "Riverside Park", teams: [] });

    const unknown = "5b0e75a0-0000-4000-8000-0000000000ff";
    expect((await call("PATCH", `/sports/events/${tripId}`, { seasonId: unknown })).statusCode).toBe(400);
  });

  it("assigns photos through the trip routes, with Undo", async () => {
    const { tripId } = await json<{ tripId: string }>("POST", "/sports/events", {
      date: "2026-03-14",
      sport: "soccer",
    });
    const ids = await photos(2);
    expect((await call("POST", `/trips/${tripId}/captures`, { captureIds: ids })).statusCode).toBe(200);
    expect((await event(tripId)).photoCount).toBe(2);
    await call("POST", `/trips/${tripId}/captures/remove`, { captureIds: ids });
    expect((await event(tripId)).photoCount).toBe(0);
  });

  it("splits by making an event from some photos, and merges back as the Undo; a merge's Undo splits again", async () => {
    const ids = await photos(4);
    const first = await json<{ tripId: string }>("POST", "/sports/events", {
      date: "2026-03-14",
      sport: "soccer",
      captureIds: ids,
    });
    // Split: the last two photos become an event of their own.
    const split = await json<{ tripId: string; changed: number }>("POST", "/sports/events", {
      name: "Game 2",
      date: "2026-03-14",
      sport: "soccer",
      score: "0-0",
      captureIds: ids.slice(2),
    });
    expect(split.changed).toBe(2);
    expect((await event(first.tripId)).photoCount).toBe(2);
    expect(await tripOf(ids[3])).toBe(split.tripId);

    // Merge (also the split's Undo): every photo back, the other event gone.
    const merged = await call("POST", `/sports/events/${first.tripId}/merge`, { eventId: split.tripId });
    expect(merged.statusCode).toBe(200);
    const body = merged.json() as { changed: number; merged: Record<string, unknown> & { captureIds: string[] } };
    expect(body.changed).toBe(2);
    expect(body.merged).toMatchObject({ name: "Game 2", score: "0-0", captureIds: ids.slice(2) });
    expect((await event(first.tripId)).photoCount).toBe(4);
    expect((await call("GET", `/sports/events/${split.tripId}`)).statusCode).toBe(404);

    // The merge's Undo: its answer posted back as a new event.
    const back = await json<{ tripId: string }>("POST", "/sports/events", body.merged);
    expect(await event(back.tripId)).toMatchObject({ name: "Game 2", score: "0-0", photoCount: 2 });
    expect((await event(first.tripId)).photoCount).toBe(2);

    expect((await call("POST", `/sports/events/${first.tripId}/merge`, { eventId: first.tripId })).statusCode).toBe(
      400,
    );
  });

  it("shows a second account none of the first's events or seasons", async () => {
    const { tripId, seasonId } = await json<{ tripId: string; seasonId: string }>("POST", "/sports/events", {
      date: "2026-03-14",
      sport: "soccer",
    });
    auth.user = OTHER;
    const mine = await json<{ tripId: string }>("POST", "/sports/events", { date: "2026-03-15", sport: "soccer" });
    expect((await json<{ items: Event[] }>("GET", "/sports/events")).items.map((e) => e.tripId)).toEqual([mine.tripId]);
    expect(
      (await json<{ items: Array<{ id: string }> }>("GET", "/sports/seasons")).items.map((s) => s.id),
    ).not.toContain(seasonId);
    expect((await call("GET", `/sports/events/${tripId}`)).statusCode).toBe(404);
    expect((await call("PATCH", `/sports/events/${tripId}`, { score: "9-9" })).statusCode).toBe(404);
    expect((await call("PATCH", `/sports/events/${mine.tripId}`, { seasonId })).statusCode).toBe(400);
    expect((await call("POST", `/sports/events/${mine.tripId}/merge`, { eventId: tripId })).statusCode).toBe(404);
    expect((await call("DELETE", `/sports/events/${tripId}`)).statusCode).toBe(404);
    expect((await call("DELETE", `/sports/seasons/${seasonId}`)).statusCode).toBe(404);
  });

  it("is not there without Sports", async () => {
    await db.query(`UPDATE users SET modes = '{wildlife}' WHERE id = $1`, [USER]);
    (await import("../lib/modes.js")).forgetModes();
    try {
      expect((await call("GET", "/sports/events")).statusCode).toBe(404);
    } finally {
      await db.query(`UPDATE users SET modes = '{general,sports}' WHERE id = $1`, [USER]);
      (await import("../lib/modes.js")).forgetModes();
    }
  });

  it("pages 500 events by season and date in under 200 ms", async () => {
    const season = (await json<{ id: string }>("POST", "/sports/seasons", { sport: "soccer", name: "Long" })).id;
    const trips = await db.query<{ id: string }>(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind, start_date)
       SELECT $1, 'Game ' || i, '/nowhere', '/nowhere', 'event', DATE '2026-01-01' + i FROM generate_series(1, 500) i RETURNING id`,
      [USER],
    );
    await db.query(
      `INSERT INTO sports_events (trip_id, user_id, sport, season_id) SELECT unnest($2::uuid[]), $1, 'soccer', $3`,
      [USER, trips.rows.map((r) => r.id), season],
    );
    await db.query(
      `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at, trip_id)
       SELECT $1, 'sports', 'sports-ev-page-' || t || '-' || i, now(), (array_agg)[t]
         FROM (SELECT array_agg(id) FROM trips WHERE user_id = $1) a(array_agg),
              generate_series(1, 500) t, generate_series(1, 4) i`,
      [USER],
    );
    await db.query(`ANALYZE captures_all`);
    await call("GET", `/sports/events?seasonId=${season}`);
    const started = performance.now();
    const page = await json<{ items: Event[]; total: number }>(
      "GET",
      `/sports/events?seasonId=${season}&from=2026-02-01&limit=100&offset=100`,
    );
    const ms = performance.now() - started;
    expect(page.total).toBe(500 - 30);
    expect(page.items).toHaveLength(100);
    expect(page.items[0].date > page.items[99].date).toBe(true);
    expect(page.items[0].photoCount).toBe(4);
    expect(ms).toBeLessThan(200);
  });
});
