// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Sports chips: facet tags AND across facets and OR within one, events, seasons and sports.
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "ffffffff-0000-4000-8000-000000005b01";

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: USER, email: "gallery-sports@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});

describe.skipIf(!url)("Gallery Sports chips", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  const ids: Record<string, string> = {};
  const trips: Record<string, string> = {};
  let season = "";

  const get = async (path: string) => {
    const res = await app.inject({ method: "GET", url: `/api${path}` });
    return { status: res.statusCode, body: res.json() };
  };
  const listed = async (query: string) =>
    ((await get(`/gallery?${query}`)).body.items as Array<{ captureId: string }>)
      .map((i) => Object.keys(ids).find((k) => ids[k] === i.captureId))
      .sort();
  const q = (params: Array<[string, string]>) => new URLSearchParams(params).toString();

  async function capture(name: string, domain: string, tags: string[], trip: string | null) {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at, tags, trip_id)
       VALUES ($1, $2, $3, '2026-05-01T10:00:00Z', $4, $5) RETURNING id`,
      [USER, domain, `gallery-sports-${name}`, tags, trip],
    );
    const p = await db.query<{ id: string }>(
      `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp') RETURNING id`,
      [c.rows[0].id],
    );
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, c.rows[0].id]);
    ids[name] = c.rows[0].id;
  }

  async function event(name: string, sport: string, seasonId: string | null) {
    const t = await db.query<{ id: string }>(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind) VALUES ($1, $2, '/nowhere', '/nowhere', 'event') RETURNING id`,
      [USER, name],
    );
    await db.query(`INSERT INTO sports_events (trip_id, user_id, sport, season_id) VALUES ($1, $2, $3, $4)`, [
      t.rows[0].id,
      USER,
      sport,
      seasonId,
    ]);
    trips[name] = t.rows[0].id;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = new pg.Pool({ connectionString: url });
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'gallery-sports@test', 'x', '{general,sports}')`,
      [USER],
    );
    season = (
      await db.query<{ id: string }>(
        `INSERT INTO seasons (user_id, sport, name) VALUES ($1, 'soccer', '2026') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    await event("Lions v Tigers", "soccer", season);
    await event("Hoops night", "basketball", null);
    await capture("samLions", "sports", ["Team|Lions", "Player|Sam Lee", "Number|23"], trips["Lions v Tigers"]);
    await capture("samTigers", "sports", ["Team|Tigers", "Player|Sam Lee", "Number|23"], trips["Lions v Tigers"]);
    await capture("alexLions", "sports", ["Team|Lions", "Player|Alex Kim", "Number|7"], trips["Lions v Tigers"]);
    await capture("jo", "sports", ["Team|Hawks", "Player|Jo Park", "Number|23"], trips["Hoops night"]);
    // A plain tag that only looks like a facet, and a General photo with a facet tag.
    await capture("plain", "sports", ["Lions"], null);
    await capture("general", "general", ["Team|Lions"], null);
    const { galleryRoutes } = await import("./routes.js");
    (await import("../lib/modes.js")).forgetModes();
    app = Fastify();
    await app.register(galleryRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await db?.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db?.end();
  });

  it("ANDs across facets and ORs within one", async () => {
    expect(await listed(q([["facet", "Player|Sam Lee"]]))).toEqual(["samLions", "samTigers"]);
    expect(
      await listed(
        q([
          ["facet", "Player|Sam Lee"],
          ["facet", "Team|Lions"],
        ]),
      ),
    ).toEqual(["samLions"]);
    expect(
      await listed(
        q([
          ["facet", "Player|Sam Lee"],
          ["facet", "Player|Alex Kim"],
        ]),
      ),
    ).toEqual(["alexLions", "samLions", "samTigers"]);
    // #23 narrows to a team once one is chosen.
    expect(await listed(q([["facet", "Number|23"]]))).toEqual(["jo", "samLions", "samTigers"]);
    expect(
      await listed(
        q([
          ["facet", "Number|23"],
          ["facet", "Team|Lions"],
        ]),
      ),
    ).toEqual(["samLions"]);
  });

  it("filters by event, season and sport", async () => {
    expect(await listed(q([["event", trips["Hoops night"]]]))).toEqual(["jo"]);
    expect(await listed(q([["season", season]]))).toEqual(["alexLions", "samLions", "samTigers"]);
    expect(await listed(q([["sport", "basketball"]]))).toEqual(["jo"]);
    expect(
      await listed(
        q([
          ["sport", "soccer"],
          ["facet", "Number|23"],
        ]),
      ),
    ).toEqual(["samLions", "samTigers"]);
  });

  it("leaves the tag filter as it was: any of the tags", async () => {
    expect(
      await listed(
        q([
          ["tag", "Team|Lions"],
          ["tag", "Player|Jo Park"],
        ]),
      ),
    ).toEqual(["alexLions", "general", "jo", "samLions"]);
    expect(await listed(q([["tag", "Lions"]]))).toEqual(["plain"]);
  });

  it("refuses a facet that isn't Key|Value", async () => {
    expect((await get(`/gallery?${q([["facet", "Lions"]])}`)).status).toBe(400);
    expect((await get(`/gallery?${q([["facet", "Species|Lions"]])}`)).status).toBe(400);
  });

  it("offers only the events, seasons, sports and facet tags the Sports photos hold", async () => {
    const { body } = await get("/gallery/sports");
    expect(body.event).toEqual([
      { value: trips["Lions v Tigers"], label: "Lions v Tigers", count: 3 },
      { value: trips["Hoops night"], label: "Hoops night", count: 1 },
    ]);
    expect(body.season).toEqual([{ value: season, label: "2026", count: 3, sport: "soccer" }]);
    expect(body.sport).toEqual([
      { value: "soccer", label: "soccer", count: 3 },
      { value: "basketball", label: "basketball", count: 1 },
    ]);
    // The General photo's Team|Lions isn't counted; the plain "Lions" tag isn't a facet.
    expect(body.facet).toContainEqual({ value: "Team|Lions", label: "Team|Lions", count: 2 });
    expect(body.facet).toContainEqual({ value: "Number|23", label: "Number|23", count: 3 });
    expect(body.facet.map((f: { value: string }) => f.value)).not.toContain("Lions");
  });

  it("offers nothing in a view without Sports", async () => {
    await db.query(`UPDATE users SET modes = '{general}' WHERE id = $1`, [USER]);
    (await import("../lib/modes.js")).forgetModes();
    try {
      expect((await get("/gallery/sports")).body).toEqual({ event: [], season: [], sport: [], facet: [] });
    } finally {
      await db.query(`UPDATE users SET modes = '{general,sports}' WHERE id = $1`, [USER]);
      (await import("../lib/modes.js")).forgetModes();
    }
  });
});
