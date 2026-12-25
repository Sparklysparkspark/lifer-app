// Runs only with TEST_DATABASE_URL set. Sports facts and tag sources in sync (protocol 5): two
// desktops linked to one server, each with its own scratch database next to TEST_DATABASE_URL's,
// created, migrated and dropped here. The desktops run the real pull and push code; the transport
// calls the server's feed and push functions on the server's database.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { LinkedServer } from "./serverLink.js";

const transport = vi.hoisted(() => ({ fetch: null as null | ((p: string) => Promise<Response>) }));
vi.mock("./serverLink.js", () => ({
  serverFetch: (_server: unknown, p: string) => transport.fetch!(p),
  assertStillLinked: () => {},
}));

const url = process.env.TEST_DATABASE_URL;
const base = url ? new URL(url).pathname.slice(1) : "lifer_test";
const NAMES = { server: `${base}_sports_server`, laptop: `${base}_sports_a`, desktop: `${base}_sports_b` };
const urlFor = (db: string) => {
  const u = new URL(url!);
  u.pathname = `/${db}`;
  return u.toString();
};
const MIGRATE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/data-pipeline/src/migrate.ts",
);

const USER = {
  server: "eeeeeeee-0000-4000-8000-00000000f501",
  laptop: "eeeeeeee-0000-4000-8000-00000000f502",
  desktop: "eeeeeeee-0000-4000-8000-00000000f503",
};
const SPECIES = "eeeeeeee-0000-4000-8000-00000000f50a";
const CAPTURE = "eeeeeeee-0000-4000-8000-00000000f511";
const EVENT = "eeeeeeee-0000-4000-8000-00000000f521";
const SPRING = "eeeeeeee-0000-4000-8000-00000000f531";
const AUTUMN = "eeeeeeee-0000-4000-8000-00000000f532";
const LIONS = "eeeeeeee-0000-4000-8000-00000000f541";
const OTTERS = "eeeeeeee-0000-4000-8000-00000000f542";
const SAM = "eeeeeeee-0000-4000-8000-00000000f551";
const ALEX = "eeeeeeee-0000-4000-8000-00000000f552";
const SAM_SPRING = "eeeeeeee-0000-4000-8000-00000000f561";
const SAM_AUTUMN = "eeeeeeee-0000-4000-8000-00000000f562";
const ALEX_LAPTOP = "eeeeeeee-0000-4000-8000-00000000f563";
const ALEX_DESKTOP = "eeeeeeee-0000-4000-8000-00000000f564";
const SUMMER = "eeeeeeee-0000-4000-8000-00000000f534";
const SUMMER_TWIN = "eeeeeeee-0000-4000-8000-00000000f533";
const KITES = "eeeeeeee-0000-4000-8000-00000000f543";
const GAME_2 = "eeeeeeee-0000-4000-8000-00000000f522";

const server5 = { instanceId: "sports-sync", syncProtocol: 5 } as LinkedServer;
const server4 = { instanceId: "sports-sync", syncProtocol: 4 } as LinkedServer;

type Lib = typeof import("./libraryMirror.js");
interface Install {
  lib: Lib;
  push: typeof import("./push.js");
  mirror: typeof import("./mirror.js");
  pool: pg.Pool;
  user: string;
}

const FEEDS: Record<string, import("./library.js").EntityName> = {
  "/sync/albums": "albums",
  "/sync/trips": "trips",
  "/sync/saved-spots": "savedSpots",
  "/sync/album-captures": "albumCaptures",
  "/sync/album-exclusions": "albumExclusions",
  "/sync/species-split-kept": "speciesSplitKept",
  "/sync/smart-tag-hidden": "smartTagHidden",
  "/sync/seasons": "seasons",
  "/sync/teams": "teams",
  "/sync/players": "players",
  "/sync/sports-events": "sportsEvents",
  "/sync/roster": "roster",
  "/sync/event-teams": "eventTeams",
};

describe.skipIf(!url)("Sports facts and tag sources between two desktops and a server", () => {
  let server: pg.Pool;
  let feed: typeof import("./library.js");
  const installs: Record<"laptop" | "desktop", Install> = {} as never;
  const asked: string[] = [];

  async function seed(db: pg.Pool, user: string, origin: "server" | "mirror") {
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'sports-sync@test', 'x')`, [user]);
    await db.query(
      `INSERT INTO species (id, scientific_name, common_name, taxon_class, gbif_key) VALUES ($1, 'Zzsports synctus', 'Sync Bird', 'aves', 980601)`,
      [SPECIES],
    );
    if (origin === "server")
      await db.query(
        `INSERT INTO captures_all (id, user_id, species_id, fingerprint, tags) VALUES ($1, $2, $3, 'ss-1', '{Player|Sam Lee}')`,
        [CAPTURE, user, SPECIES],
      );
    else
      await db.query(
        `INSERT INTO captures_all (id, user_id, species_id, fingerprint, remote_id, origin, pushed_at)
         VALUES (gen_random_uuid(), $1, $2, 'ss-1', $3, 'mirror', now())`,
        [user, SPECIES, CAPTURE],
      );
  }

  async function open(name: "laptop" | "desktop"): Promise<Install> {
    process.env.DATABASE_URL = urlFor(NAMES[name]);
    vi.resetModules();
    const lib = await import("./libraryMirror.js");
    const push = await import("./push.js");
    const mirror = await import("./mirror.js");
    const { pool } = await import("@lifer/core/db.js");
    return { lib, push, mirror, pool, user: USER[name] };
  }

  const push = async (i: Install, sports = true) => {
    const send = async (body: Parameters<Parameters<Lib["pushLibraryRows"]>[1]>[0]) =>
      feed.applyPushedLibrary(server, USER.server, body as never, (body.deleted ?? {}) as never);
    await i.lib.pushLibraryDeletions(i.user, send, sports);
    await i.lib.pushLibraryRows(i.user, send, sports);
  };
  const pull = (i: Install, s = server5) => i.lib.pullLibraryRows(s, i.user);
  const rows = async (db: pg.Pool, sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
  const due = async (i: Install) => i.lib.unpushedLibraryCount(i.user);

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    for (const db of Object.values(NAMES)) {
      await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${db}`);
      execFileSync(process.execPath, ["--import", "tsx", MIGRATE], {
        env: { ...process.env, DATABASE_URL: urlFor(db) },
        stdio: "ignore",
      });
    }
    await admin.end();
    const before = process.env.DATABASE_URL;
    server = new pg.Pool({ connectionString: urlFor(NAMES.server) });
    feed = await import("./library.js");
    installs.laptop = await open("laptop");
    installs.desktop = await open("desktop");
    process.env.DATABASE_URL = before;
    await seed(server, USER.server, "server");
    await seed(installs.laptop.pool, USER.laptop, "mirror");
    await seed(installs.desktop.pool, USER.desktop, "mirror");
    transport.fetch = async (p) => {
      const u = new URL(p, "http://server");
      asked.push(u.pathname);
      const name = FEEDS[u.pathname];
      if (!name) return new Response("Not found", { status: 404 });
      const q = u.searchParams;
      const page = await feed.listLibraryChanges(
        server,
        USER.server,
        name,
        { since: q.get("since")!, after: q.get("after") ?? "" },
        Number(q.get("limit") ?? 200),
      );
      return new Response(JSON.stringify(page), { headers: { "content-type": "application/json" } });
    };
  }, 240_000);

  afterAll(async () => {
    await server?.end();
    for (const i of Object.values(installs)) await i?.pool.end();
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    for (const db of Object.values(NAMES)) await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await admin.end();
  }, 60_000);

  it("an event with teams and a roster across seasons made on the laptop reaches the desktop", async () => {
    const { laptop, desktop } = installs;
    const q = (sql: string, args: unknown[]) => laptop.pool.query(sql, [laptop.user, ...args]);
    await q(
      `INSERT INTO seasons (id, user_id, sport, name, starts_on) VALUES ($2, $1, 'Soccer', 'Spring 2026', '2026-03-01')`,
      [SPRING],
    );
    await q(`INSERT INTO seasons (id, user_id, sport, name) VALUES ($2, $1, 'Soccer', 'Autumn 2026')`, [AUTUMN]);
    await q(
      `INSERT INTO teams (id, user_id, sport, name, short_name) VALUES ($2, $1, 'Soccer', 'Riverside Lions', 'Lions')`,
      [LIONS],
    );
    await q(`INSERT INTO teams (id, user_id, sport, name) VALUES ($2, $1, 'Soccer', 'Harbour Otters')`, [OTTERS]);
    await q(`INSERT INTO players (id, user_id, name) VALUES ($2, $1, 'Sam Lee'), ($3, $1, 'Alex Park')`, [SAM, ALEX]);
    await q(
      `INSERT INTO trips (id, user_id, name, source_folder, destination_folder, kind) VALUES ($2, $1, 'Lions v Otters', '/in', '/out', 'event')`,
      [EVENT],
    );
    await q(
      `INSERT INTO sports_events (trip_id, user_id, sport, season_id, starts_at, venue, lat, lon, score)
       VALUES ($2, $1, 'Soccer', $3, '2026-03-14T10:00:00Z', 'Riverside Park', -33.5, 151.25, '2-1')`,
      [EVENT, SPRING],
    );
    await q(
      `INSERT INTO event_teams (trip_id, team_id, user_id, side) VALUES ($2, $3, $1, 'home'), ($2, $4, $1, 'away')`,
      [EVENT, LIONS, OTTERS],
    );
    // Same player and team, a new number in the next season.
    await q(
      `INSERT INTO roster (id, user_id, team_id, player_id, season_id, number) VALUES ($2, $1, $4, $5, $6, '23'), ($3, $1, $4, $5, $7, '9')`,
      [SAM_SPRING, SAM_AUTUMN, LIONS, SAM, SPRING, AUTUMN],
    );
    expect(await due(laptop)).toBeGreaterThan(0);

    await push(laptop);
    expect(await due(laptop)).toBe(0);
    await pull(desktop);

    expect(await rows(desktop.pool, `SELECT name, starts_on::text AS s FROM seasons ORDER BY name`)).toEqual([
      { name: "Autumn 2026", s: null },
      { name: "Spring 2026", s: "2026-03-01" },
    ]);
    expect(
      await rows(
        desktop.pool,
        `SELECT season_id, venue, lat::float8 AS lat, score, starts_at = '2026-03-14T10:00:00Z' AS at FROM sports_events WHERE trip_id = $1`,
        [EVENT],
      ),
    ).toEqual([{ season_id: SPRING, venue: "Riverside Park", lat: -33.5, score: "2-1", at: true }]);
    expect(await rows(desktop.pool, `SELECT team_id, side FROM event_teams ORDER BY side DESC`)).toEqual([
      { team_id: LIONS, side: "home" },
      { team_id: OTTERS, side: "away" },
    ]);
    expect(await rows(desktop.pool, `SELECT id, number FROM roster ORDER BY number`)).toEqual([
      { id: SAM_SPRING, number: "23" },
      { id: SAM_AUTUMN, number: "9" },
    ]);
    // Taking the server's copy is not an edit to send back, and pulling one's own changes back is a no-op.
    expect(await due(desktop)).toBe(0);
    await pull(laptop);
    expect(await due(laptop)).toBe(0);
  });

  it("edited on both while apart: the version the server took first wins on both", async () => {
    const { laptop, desktop } = installs;
    await laptop.pool.query(`UPDATE teams SET name = 'Riverside Lions FC' WHERE id = $1`, [LIONS]);
    await desktop.pool.query(`UPDATE teams SET name = 'The Lions' WHERE id = $1`, [LIONS]);
    await desktop.pool.query(`UPDATE event_teams SET side = 'away' WHERE team_id = $1`, [LIONS]);
    await push(laptop);
    await push(desktop);
    await pull(laptop);
    await pull(desktop);
    for (const i of [laptop, desktop]) {
      expect((await rows(i.pool, `SELECT name FROM teams WHERE id = $1`, [LIONS]))[0].name).toBe("Riverside Lions FC");
      expect((await rows(i.pool, `SELECT side FROM event_teams WHERE team_id = $1`, [LIONS]))[0].side).toBe("away");
      expect(await due(i)).toBe(0);
    }
  });

  it("the same roster place or season name made on both ends up once, nothing lost", async () => {
    const { laptop, desktop } = installs;
    await laptop.pool.query(
      `INSERT INTO roster (id, user_id, team_id, player_id, season_id, number) VALUES ($1, $2, $3, $4, $5, '7')`,
      [ALEX_LAPTOP, laptop.user, OTTERS, ALEX, SPRING],
    );
    await desktop.pool.query(
      `INSERT INTO roster (id, user_id, team_id, player_id, season_id, number) VALUES ($1, $2, $3, $4, $5, '11')`,
      [ALEX_DESKTOP, desktop.user, OTTERS, ALEX, SPRING],
    );
    await laptop.pool.query(`INSERT INTO seasons (id, user_id, sport, name) VALUES ($1, $2, 'Soccer', 'Summer 2026')`, [
      SUMMER,
      laptop.user,
    ]);
    await desktop.pool.query(
      `INSERT INTO seasons (id, user_id, sport, name) VALUES ($1, $2, 'Soccer', 'summer 2026')`,
      [SUMMER_TWIN, desktop.user],
    );
    await push(laptop);
    await push(desktop);
    await pull(laptop);
    await pull(desktop);
    // Its twin moved aside here before the server's same rename arrived: one more push settles it.
    await push(desktop);
    for (const i of [laptop, desktop]) {
      expect(await rows(i.pool, `SELECT id, number FROM roster WHERE player_id = $1`, [ALEX])).toEqual([
        { id: ALEX_LAPTOP, number: "7" },
      ]);
      expect(await rows(i.pool, `SELECT id, name FROM seasons WHERE lower(name) LIKE 'summer%' ORDER BY name`)).toEqual(
        [
          { id: SUMMER, name: "Summer 2026" },
          { id: SUMMER_TWIN, name: "summer 2026 (2)" },
        ],
      );
      expect(await due(i)).toBe(0);
    }
  });

  it("deletes of each kind reach the other desktop, and nothing echoes", async () => {
    const { laptop, desktop } = installs;
    await laptop.pool.query(`DELETE FROM event_teams WHERE team_id = $1`, [OTTERS]);
    await laptop.pool.query(`DELETE FROM roster WHERE id = $1`, [SAM_AUTUMN]);
    await laptop.pool.query(`DELETE FROM seasons WHERE id = $1`, [SUMMER_TWIN]);
    await laptop.pool.query(`DELETE FROM players WHERE id = $1`, [ALEX]);
    await push(laptop);
    await pull(desktop);
    expect(await rows(desktop.pool, `SELECT team_id FROM event_teams`)).toEqual([{ team_id: LIONS }]);
    expect(await rows(desktop.pool, `SELECT id FROM roster ORDER BY id`)).toEqual([{ id: SAM_SPRING }]);
    expect(await rows(desktop.pool, `SELECT id FROM seasons WHERE id = $1`, [SUMMER_TWIN])).toEqual([]);
    expect(await rows(desktop.pool, `SELECT id FROM players WHERE id = $1`, [ALEX])).toEqual([]);

    // The event (with its trip) and a team, from the desktop this time.
    await desktop.pool.query(`DELETE FROM trips WHERE id = $1`, [EVENT]);
    await desktop.pool.query(`DELETE FROM teams WHERE id = $1`, [OTTERS]);
    await push(desktop);
    await pull(laptop);
    expect(await rows(laptop.pool, `SELECT 1 FROM sports_events`)).toEqual([]);
    expect(await rows(laptop.pool, `SELECT 1 FROM event_teams`)).toEqual([]);
    expect(await rows(laptop.pool, `SELECT id FROM teams`)).toEqual([{ id: LIONS }]);
    await pull(desktop);
    for (const i of [laptop, desktop]) {
      expect(await due(i)).toBe(0);
      expect(await rows(i.pool, `SELECT kind FROM sync_tombstones WHERE user_id = $1`, [i.user])).toEqual([]);
    }
  });

  it("a protocol 4 server gets no Sports rows and no failure; they go once it upgrades", async () => {
    const { laptop, desktop } = installs;
    const PLAYER = "eeeeeeee-0000-4000-8000-00000000f553";
    await laptop.pool.query(`INSERT INTO players (id, user_id, name) VALUES ($1, $2, 'Jo Diaz')`, [
      PLAYER,
      laptop.user,
    ]);
    await laptop.pool.query(`DELETE FROM roster WHERE id = $1`, [SAM_SPRING]);
    await push(laptop, false);
    expect(await rows(server, `SELECT 1 FROM players WHERE id = $1`, [PLAYER])).toEqual([]);
    expect(await rows(server, `SELECT 1 FROM roster WHERE id = $1`, [SAM_SPRING])).toHaveLength(1);
    // Held back, still due: the new player and the roster delete.
    expect(await laptop.lib.waitingSports(laptop.user)).toBe(2);
    asked.length = 0;
    await pull(desktop, server4);
    expect(asked.filter((p) => !["/sync/trips", "/sync/albums", "/sync/saved-spots"].includes(p))).toEqual([]);

    await push(laptop);
    expect(await laptop.lib.waitingSports(laptop.user)).toBe(0);
    await pull(desktop);
    expect(await rows(desktop.pool, `SELECT name FROM players WHERE id = $1`, [PLAYER])).toEqual([{ name: "Jo Diaz" }]);
    expect(await rows(desktop.pool, `SELECT 1 FROM roster WHERE id = $1`, [SAM_SPRING])).toEqual([]);
  });

  it("a capture's tag sources travel as a set; an older peer keeps them, and a tag it took off is rejected", async () => {
    const { desktop } = installs;
    const { listChanges, capturesById, FIRST_CURSOR } = await import("./changes.js");
    const { applyPushedCaptures } = await import("./pushServer.js");
    await server.query(
      `INSERT INTO capture_tag_sources (capture_id, user_id, tag, source, state, region)
       VALUES ($1, $2, 'Player|Sam Lee', 'app:scorebook', 'confirmed', '{0.1,0.2,0.3,0.4}'),
              ($1, $2, 'Number|23', 'app:scorebook', 'suggested', NULL)`,
      [CAPTURE, USER.server],
    );
    const page = await listChanges(server, USER.server, FIRST_CURSOR, 50, 5);
    const item = page.items.find((c) => c.id === CAPTURE)!;
    expect(item.tagSources).toHaveLength(2);
    expect((await listChanges(server, USER.server, FIRST_CURSOR, 50, 4)).items[0].tagSources).toBeUndefined();

    const { pool, mirror, user } = desktop;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await mirror.applyChanges(client, user, [item], new Map(), "thumb");
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    expect(
      await rows(pool, `SELECT tag, state, region::text AS region FROM capture_tag_sources ORDER BY tag DESC`),
    ).toEqual([
      { tag: "Player|Sam Lee", state: "confirmed", region: "{0.1,0.2,0.3,0.4}" },
      { tag: "Number|23", state: "suggested", region: null },
    ]);
    expect((await desktop.push.waitingCounts(user, pool)).photos).toBe(0);

    // As /sync/push does: one transaction, so the version it answers is the row's.
    const pushTx = async (c: Parameters<typeof applyPushedCaptures>[2][number]) => {
      const tx = await server.connect();
      try {
        await tx.query("BEGIN");
        const r = await applyPushedCaptures(tx, USER.server, [c]);
        await tx.query("COMMIT");
        return r.outcomes[0];
      } finally {
        tx.release();
      }
    };
    const version = async () => (await capturesById(server, USER.server, [CAPTURE])).get(CAPTURE)!.updatedAt;

    // An older desktop takes the tag off and sends no tag sources.
    const current = (await capturesById(server, USER.server, [CAPTURE])).get(CAPTURE)!;
    const { updatedAt, photo: _p, tagSources: _t, ...rest } = current;
    let out = await pushTx({ ...rest, tags: [], baseUpdatedAt: updatedAt });
    expect(out).toMatchObject({ status: "updated", updatedAt: await version() });
    expect(await rows(server, `SELECT tag, state FROM capture_tag_sources ORDER BY tag DESC`)).toEqual([
      { tag: "Player|Sam Lee", state: "rejected" },
      { tag: "Number|23", state: "suggested" },
    ]);

    // A current one replaces the set.
    const base = out.status === "updated" ? out.updatedAt : null;
    out = await pushTx({
      ...rest,
      tags: ["Team|Riverside Lions"],
      tagSources: [{ tag: "Team|Riverside Lions", source: "user", state: "confirmed", region: null }],
      baseUpdatedAt: base,
    });
    expect(out).toMatchObject({ status: "updated", updatedAt: await version() });
    expect(await rows(server, `SELECT tag, source, state FROM capture_tag_sources`)).toEqual([
      { tag: "Team|Riverside Lions", source: "user", state: "confirmed" },
    ]);
  });

  it("a row whose parent isn't there yet waits for the next round, both ways", async () => {
    const { laptop, desktop } = installs;
    await laptop.pool.query(
      `INSERT INTO trips (id, user_id, name, source_folder, destination_folder, kind) VALUES ($1, $2, 'Game 2', '/in', '/out', 'event')`,
      [GAME_2, laptop.user],
    );
    await laptop.pool.query(`INSERT INTO sports_events (trip_id, user_id, sport) VALUES ($1, $2, 'Soccer')`, [
      GAME_2,
      laptop.user,
    ]);
    await push(laptop);
    // A team the server doesn't have, but the laptop thinks it sent.
    await laptop.pool.query(`INSERT INTO teams (id, user_id, sport, name) VALUES ($1, $2, 'Soccer', 'Kites')`, [
      KITES,
      laptop.user,
    ]);
    await laptop.pool.query(`UPDATE teams SET pushed_at = now() + interval '1 hour' WHERE id = $1`, [KITES]);
    await laptop.pool.query(`INSERT INTO event_teams (trip_id, team_id, user_id, side) VALUES ($1, $2, $3, NULL)`, [
      GAME_2,
      KITES,
      laptop.user,
    ]);
    await push(laptop);
    expect(await rows(server, `SELECT 1 FROM event_teams WHERE team_id = $1`, [KITES])).toEqual([]);
    expect(
      await rows(laptop.pool, `SELECT pushed_at IS NULL AS due FROM event_teams WHERE team_id = $1`, [KITES]),
    ).toEqual([{ due: true }]);
    await laptop.pool.query(`UPDATE teams SET pushed_at = NULL WHERE id = $1`, [KITES]);
    await push(laptop);
    expect(await rows(server, `SELECT 1 FROM event_teams WHERE team_id = $1`, [KITES])).toHaveLength(1);

    // The desktop's trips feed is past the event's trip: the event and its team wait for it.
    await desktop.pool.query(
      `UPDATE install_settings SET value = jsonb_set(value, '{since}', '"2100-01-01T00:00:00.000Z"') WHERE key = 'mirror_cursor_trips'`,
    );
    await pull(desktop);
    expect(await rows(desktop.pool, `SELECT 1 FROM sports_events WHERE trip_id = $1`, [GAME_2])).toEqual([]);
    await desktop.pool.query(`DELETE FROM install_settings WHERE key = 'mirror_cursor_trips'`);
    await pull(desktop);
    expect(await rows(desktop.pool, `SELECT 1 FROM sports_events WHERE trip_id = $1`, [GAME_2])).toHaveLength(1);
    expect(await rows(desktop.pool, `SELECT 1 FROM event_teams WHERE team_id = $1`, [KITES])).toHaveLength(1);
    expect(await due(desktop)).toBe(0);
  });
});
