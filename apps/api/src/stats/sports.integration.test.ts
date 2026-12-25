// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Stats' Sports section: photos per event, season and player, over the page's keepers and dates.
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-0000000005b2";

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: USER, email: "stats-sports@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});

describe.skipIf(!url)("Sports in Stats", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  const trips: Record<string, string> = {};
  let season = "";

  const get = async (path: string) => {
    const res = await app.inject({ method: "GET", url: `/api${path}` });
    return { status: res.statusCode, body: res.json() };
  };
  const setModes = async (modes: string) => {
    await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [USER, modes]);
    (await import("../lib/modes.js")).forgetModes();
  };

  async function capture(
    name: string,
    domain: string,
    takenAt: string,
    tags: string[],
    trip: string | null,
    rating = 3,
  ) {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at, tags, trip_id, quality_rating)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [USER, domain, `stats-sports-${name}`, takenAt, tags, trip, rating],
    );
    await db.query(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size)
       VALUES ($1, 'jpeg', 'path', $2, false, $3, $2, 1)`,
      [c.rows[0].id, `/nowhere/stats-sports-${name}.jpg`, USER],
    );
  }

  async function event(name: string, seasonId: string | null) {
    const t = await db.query<{ id: string }>(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind) VALUES ($1, $2, '/nowhere', '/nowhere', 'event') RETURNING id`,
      [USER, name],
    );
    await db.query(`INSERT INTO sports_events (trip_id, user_id, sport, season_id) VALUES ($1, $2, 'soccer', $3)`, [
      t.rows[0].id,
      USER,
      seasonId,
    ]);
    trips[name] = t.rows[0].id;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = new pg.Pool({ connectionString: url });
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'stats-sports@test', 'x', '{general,sports}')`,
      [USER],
    );
    season = (
      await db.query<{ id: string }>(
        `INSERT INTO seasons (user_id, sport, name) VALUES ($1, 'soccer', '2026') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    await event("Riverside Lions v Tigers", season);
    await event("Cup final", null);
    const lions = trips["Riverside Lions v Tigers"];
    await capture("a", "sports", "2026-04-04T10:00:00Z", ["Player|Sam Lee", "Team|Riverside Lions"], lions);
    await capture("b", "sports", "2026-04-04T10:01:00Z", ["Player|Sam Lee", "Player|Alex Kim"], lions);
    await capture("c", "sports", "2026-05-09T10:00:00Z", ["Player|Alex Kim"], trips["Cup final"]);
    // A 1-star reject isn't a keeper; a General photo's Player tag isn't a Sports one.
    await capture("reject", "sports", "2026-04-04T10:02:00Z", ["Player|Sam Lee"], lions, 1);
    await capture("general", "general", "2026-04-04T10:00:00Z", ["Player|Sam Lee"], null);
    const { statsRoutes } = await import("./routes.js");
    (await import("../lib/modes.js")).forgetModes();
    app = Fastify();
    await app.register(statsRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await db?.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db?.end();
  });

  it("counts photos per event, season and player, most first", async () => {
    const { status, body } = await get("/stats/sports");
    expect(status).toBe(200);
    expect(body).toEqual({
      events: [
        { id: trips["Riverside Lions v Tigers"], name: "Riverside Lions v Tigers", count: 2 },
        { id: trips["Cup final"], name: "Cup final", count: 1 },
      ],
      seasons: [{ id: season, name: "2026", sport: "soccer", count: 2 }],
      players: [
        { name: "Alex Kim", count: 2 },
        { name: "Sam Lee", count: 2 },
      ],
    });
  });

  it("follows the page's dates and keeper filter", async () => {
    const may = (await get("/stats/sports?from=2026-05&to=2026-05")).body;
    expect(may.events).toEqual([{ id: trips["Cup final"], name: "Cup final", count: 1 }]);
    expect(may.players).toEqual([{ name: "Alex Kim", count: 1 }]);
    expect((await get("/stats/sports?filter=topRated")).body).toEqual({ events: [], seasons: [], players: [] });
  });

  it("is empty in a view without Sports", async () => {
    await setModes("{general}");
    try {
      expect((await get("/stats/sports")).body).toEqual({ events: [], seasons: [], players: [] });
    } finally {
      await setModes("{general,sports}");
    }
  });
});
