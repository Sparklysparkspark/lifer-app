// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The modes and vocabulary routes over HTTP with a real key: paging, other users' data, modes that are off.
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "cccccccc-0000-4000-8000-000000000701";
const OTHER = "cccccccc-0000-4000-8000-000000000702";
const SP = "cccccccc-0000-4000-8000-000000000770";
const TOKEN = "lifer_test_vocabulary_token_701";
const OTHER_TOKEN = "lifer_test_vocabulary_token_702";
const NARROW = "lifer_test_vocabulary_token_703";

describe.skipIf(!url)("modes and vocabulary endpoints (API key)", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let forgetModes: () => void;

  const get = (p: string, token = TOKEN) => app.inject({ method: "GET", url: p, headers: { "x-api-key": token } });
  async function all(kind: string, token = TOKEN): Promise<unknown[]> {
    const items: unknown[] = [];
    let cursor: string | null = null;
    do {
      const res = await get(
        `/api/userdata/v1/vocabulary?kind=${kind}&limit=1${cursor ? `&cursor=${cursor}` : ""}`,
        token,
      );
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as { items: unknown[]; nextCursor: string | null };
      items.push(...body.items);
      cursor = body.nextCursor;
    } while (cursor);
    return items;
  }
  const setModes = async (modes: string) => {
    await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [USER, modes]);
    forgetModes();
  };

  async function trip(user: string, name: string, kind: string, start: string | null = null): Promise<string> {
    const res = await db.query<{ id: string }>(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind, start_date) VALUES ($1, $2, '/x', '/x', $3, $4) RETURNING id`,
      [user, name, kind, start],
    );
    return res.rows[0].id;
  }
  async function capture(user: string, domain: string, tags: string[], tripId: string | null = null) {
    await db.query(
      `INSERT INTO captures_all (user_id, species_id, domain, fingerprint, tags, trip_id)
       VALUES ($1, $2, $3, gen_random_uuid()::text, $4, $5)`,
      [user, domain === "wildlife" ? SP : null, domain, tags, tripId],
    );
  }

  async function cleanup() {
    for (const u of [USER, OTHER]) {
      await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [u]);
      await db.query(`DELETE FROM trips WHERE user_id = $1`, [u]);
      await db.query(`DELETE FROM api_keys WHERE user_id = $1`, [u]);
      await db.query(`DELETE FROM users WHERE id = $1`, [u]);
    }
    await db.query(`DELETE FROM species WHERE id = $1`, [SP]);
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashApiKey } = await import("../auth/apiKeys.js");
    const { installSchemas } = await import("../lib/schema.js");
    const { apiRoutes } = await import("../apiRoutes.js");
    ({ forgetModes } = await import("../lib/modes.js"));
    await cleanup();

    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'vocab@test', 'x', '{wildlife,general}'),
       ($2, 'vocab-other@test', 'x', '{wildlife,general,sports}')`,
      [USER, OTHER],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, 970701, 'Vocabus a', 'V', 'aves')`,
      [SP],
    );
    const christmas = await trip(USER, "Christmas 2012", "event", "2012-12-25");
    await trip(USER, "Empty Event", "event");
    const sportsDay = await trip(USER, "Sports Day", "event", "2024-05-01");
    const holiday = await trip(USER, "Holiday", "trip", "2023-01-01");
    await trip(OTHER, "Not Yours", "event");

    await capture(USER, "wildlife", ["flight", "Team|Lions"], holiday);
    await capture(USER, "general", ["Player|Sam Lee", "birthday", "flight"], christmas);
    await capture(USER, "sports", ["Team|Hidden"], sportsDay);
    await capture(OTHER, "general", ["other-only"]);

    const key = `INSERT INTO api_keys (user_id, name, key_hash, permissions) VALUES ($1, 'k', $2, $3)`;
    await db.query(key, [USER, hashApiKey(TOKEN), ["userdata.read"]]);
    await db.query(key, [OTHER, hashApiKey(OTHER_TOKEN), ["userdata.read"]]);
    await db.query(key, [USER, hashApiKey(NARROW), ["photos.read"]]);

    app = Fastify();
    installSchemas(app);
    await app.register(cookie);
    await app.register(apiRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await cleanup();
      await db.end();
    }
    forgetModes?.();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  it("answers the user's modes", async () => {
    const res = await get("/api/userdata/v1/modes");
    expect([res.statusCode, res.json()]).toEqual([200, { modes: ["wildlife", "general"] }]);
    expect((await get("/api/userdata/v1/modes", NARROW)).statusCode).toBe(401);
  });

  it("pages through the user's events, leaving out trips and events only in modes that are off", async () => {
    expect(await all("event")).toEqual([
      { id: expect.any(String), name: "Christmas 2012", year: 2012 },
      { id: expect.any(String), name: "Empty Event", year: null },
    ]);
    expect(await all("event", OTHER_TOKEN)).toEqual([{ id: expect.any(String), name: "Not Yours", year: null }]);
  });

  it("pages through distinct tags of photos in modes that are on, splitting facets", async () => {
    expect(await all("tag")).toEqual([
      { facet: "Player", value: "Sam Lee" },
      { facet: "Team", value: "Lions" },
      { facet: null, value: "birthday" },
      { facet: null, value: "flight" },
    ]);
    expect(await all("tag", OTHER_TOKEN)).toEqual([{ facet: null, value: "other-only" }]);
  });

  it("returns nothing from a mode once it's off", async () => {
    await setModes("{wildlife}");
    try {
      expect(await all("tag")).toEqual([
        { facet: "Team", value: "Lions" },
        { facet: null, value: "flight" },
      ]);
      expect(await all("event")).toEqual([{ id: expect.any(String), name: "Empty Event", year: null }]);
    } finally {
      await setModes("{wildlife,general}");
    }
  });

  it("refuses a bad cursor, kind or scope", async () => {
    expect((await get("/api/userdata/v1/vocabulary?kind=event&cursor=bm9wZQ")).statusCode).toBe(400);
    const tagCursor = Buffer.from(JSON.stringify(["x"])).toString("base64url");
    expect((await get(`/api/userdata/v1/vocabulary?kind=event&cursor=${tagCursor}`)).statusCode).toBe(400);
    expect((await get("/api/userdata/v1/vocabulary?kind=album")).statusCode).toBe(400);
    expect((await get("/api/userdata/v1/vocabulary?kind=tag", NARROW)).statusCode).toBe(401);
  });

  it("gives a player tag the number from the latest season's roster, so #23 finds them", async () => {
    const add = async (user: string, season: string, starts: string, number: string) => {
      const ids = (
        await db.query<{ team: string; player: string; season: string }>(
          `WITH t AS (INSERT INTO teams (user_id, sport, name) VALUES ($1, 'Football', 'Lions') RETURNING id),
                p AS (INSERT INTO players (user_id, name) VALUES ($1, 'sam lee') RETURNING id),
                s AS (INSERT INTO seasons (user_id, sport, name, starts_on) VALUES ($1, 'Football', $2, $3) RETURNING id)
           SELECT t.id AS team, p.id AS player, s.id AS season FROM t, p, s`,
          [user, season, starts],
        )
      ).rows[0];
      await db.query(
        `INSERT INTO roster (user_id, team_id, player_id, season_id, number) VALUES ($1, $2, $3, $4, $5)`,
        [user, ids.team, ids.player, ids.season, number],
      );
    };
    await add(USER, "2023", "2023-03-01", "7");
    await add(USER, "2024", "2024-03-01", "23");
    await add(OTHER, "2025", "2025-03-01", "99");
    expect(await all("tag")).toContainEqual({ facet: "Player", value: "Sam Lee", number: "23" });
    expect(await all("tag")).toContainEqual({ facet: "Team", value: "Lions" });
  });
});
