// Runs only with TEST_DATABASE_URL pointing at a disposable server: it creates and drops its own
// database there (named lifer_migrate271_test_*), and runs `npm run migrate`'s script against it.
// Migration 271 adds Sports: seasons, events (beside trips of kind event), teams, players and
// rosters. Photos stay exactly as before; deletes cascade as a trip's do and leave tombstones.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const pkgDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "271_sports.sql";

const USER = "27127100-0000-4000-8000-000000000001";
const SPECIES = "27127100-0000-4000-8000-0000000000b1";

const droppedIdle = () => {};

function databaseUrl(name: string): string {
  const u = new URL(url!);
  u.pathname = `/${name}`;
  return u.toString();
}

function migrate(dbName: string): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", "src/migrate.ts"],
      { cwd: pkgDir, env: { ...process.env, DATABASE_URL: databaseUrl(dbName) }, timeout: 180_000 },
      (err, stdout, stderr) =>
        resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, output: stdout + stderr }),
    );
  });
}

describe.skipIf(!url)("migration 271: Sports", () => {
  const admin = new pg.Pool({ connectionString: url }).on("error", droppedIdle);
  const name = `lifer_migrate271_test_${process.pid}`;
  let db: pg.Pool;
  let output = "";
  let before = "";

  const capturesHash = async () =>
    (await db.query(`SELECT md5(coalesce(string_agg(to_jsonb(c)::text, '' ORDER BY id), '')) AS h FROM captures c`))
      .rows[0].h as string;
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows[0] as T;
  const trip = async (name: string, kind: string) =>
    (
      await one<{ id: string }>(
        `INSERT INTO trips (user_id, name, kind, source_folder, destination_folder) VALUES ($1, $2, $3, $2, $2) RETURNING id`,
        [USER, name, kind],
      )
    ).id;
  const tombstones = async (kind: string) =>
    (await db.query(`SELECT ref FROM sync_tombstones WHERE kind = $1 ORDER BY ref`, [kind])).rows.map((r) => r.ref);

  beforeAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    const first = await migrate(name);
    expect(first.code, first.output).toBe(0);
    db = new pg.Pool({ connectionString: databaseUrl(name) }).on("error", droppedIdle);

    // Back to the schema before 271.
    await db.query(`DROP TABLE event_teams, roster, players, teams, sports_events, seasons`);
    await db.query(`DROP TRIGGER trips_keep_sports_event ON trips`);
    await db.query(`DROP FUNCTION sports_events_need_event(), trips_keep_sports_event(), sports_tombstone()`);
    await db.query(`DELETE FROM schema_migrations WHERE filename = $1`, [MIGRATION]);

    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'mig271@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, 927101, 'Migratus ludens', 'aves')`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO captures_all (user_id, species_id, fingerprint, domain) VALUES ($1, $2, 'mig271-a', 'wildlife')`,
      [USER, SPECIES],
    );
    before = await capturesHash();

    const second = await migrate(name);
    output = second.output;
    expect(second.code, second.output).toBe(0);
  }, 240_000);

  afterAll(async () => {
    await db?.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  it("applies 271 and leaves photos exactly as before", async () => {
    expect(output).toContain(`apply ${MIGRATION}`);
    expect(await capturesHash()).toBe(before);
  });

  it("takes a Sports row only on a trip of kind event, and keeps that trip an event", async () => {
    const plain = await trip("Coast trip", "trip");
    await expect(
      db.query(`INSERT INTO sports_events (trip_id, user_id, sport) VALUES ($1, $2, 'soccer')`, [plain, USER]),
    ).rejects.toThrow(/kind event/);
    const game = await trip("2026-03-14 Riverside Lions v Tigers", "event");
    await db.query(`INSERT INTO sports_events (trip_id, user_id, sport) VALUES ($1, $2, 'soccer')`, [game, USER]);
    await expect(db.query(`UPDATE trips SET kind = 'trip' WHERE id = $1`, [game])).rejects.toThrow(/kind event/);
    // An event with no Sports row can still become a trip.
    const party = await trip("Party", "event");
    await db.query(`UPDATE trips SET kind = 'trip' WHERE id = $1`, [party]);
  });

  it("puts a player on two teams in two seasons, once per team and season", async () => {
    const spring = (
      await one<{ id: string }>(
        `INSERT INTO seasons (user_id, sport, name) VALUES ($1, 'soccer', '2026 Spring') RETURNING id`,
        [USER],
      )
    ).id;
    const fall = (
      await one<{ id: string }>(
        `INSERT INTO seasons (user_id, sport, name) VALUES ($1, 'soccer', '2026 Fall') RETURNING id`,
        [USER],
      )
    ).id;
    await expect(
      db.query(`INSERT INTO seasons (user_id, sport, name) VALUES ($1, 'soccer', '2026 SPRING')`, [USER]),
    ).rejects.toThrow(/duplicate/);
    const lions = (
      await one<{ id: string }>(
        `INSERT INTO teams (user_id, sport, name) VALUES ($1, 'soccer', 'Riverside Lions') RETURNING id`,
        [USER],
      )
    ).id;
    const tigers = (
      await one<{ id: string }>(
        `INSERT INTO teams (user_id, sport, name) VALUES ($1, 'soccer', 'Tigers') RETURNING id`,
        [USER],
      )
    ).id;
    const sam = (
      await one<{ id: string }>(`INSERT INTO players (user_id, name) VALUES ($1, 'Sam Lee') RETURNING id`, [USER])
    ).id;
    const place = (team: string, season: string | null, number: string) =>
      db.query(`INSERT INTO roster (user_id, team_id, player_id, season_id, number) VALUES ($1, $2, $3, $4, $5)`, [
        USER,
        team,
        sam,
        season,
        number,
      ]);
    await place(lions, spring, "23");
    await place(tigers, fall, "7");
    await place(lions, null, "23");
    await expect(place(lions, spring, "9")).rejects.toThrow(/duplicate/);
    await expect(place(lions, null, "9")).rejects.toThrow(/duplicate/);
    expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM roster WHERE player_id = $1`, [sam])).n).toBe(3);
  });

  it("cascades deletes, keeps players and photos' tags, and leaves a tombstone of each kind", async () => {
    const game = await trip("2026-04-01 Riverside Lions v Owls", "event");
    const photo = (
      await one<{ id: string }>(
        `INSERT INTO captures_all (user_id, fingerprint, domain, trip_id, tags) VALUES ($1, 'mig271-game', 'sports', $2, '{Team|Owls}') RETURNING id`,
        [USER, game],
      )
    ).id;
    const owls = (
      await one<{ id: string }>(`INSERT INTO teams (user_id, sport, name) VALUES ($1, 'soccer', 'Owls') RETURNING id`, [
        USER,
      ])
    ).id;
    const pat = (
      await one<{ id: string }>(`INSERT INTO players (user_id, name) VALUES ($1, 'Pat Kim') RETURNING id`, [USER])
    ).id;
    const place = (
      await one<{ id: string }>(`INSERT INTO roster (user_id, team_id, player_id) VALUES ($1, $2, $3) RETURNING id`, [
        USER,
        owls,
        pat,
      ])
    ).id;
    await db.query(`INSERT INTO sports_events (trip_id, user_id, sport) VALUES ($1, $2, 'soccer')`, [game, USER]);
    await db.query(`INSERT INTO event_teams (trip_id, team_id, user_id, side) VALUES ($1, $2, $3, 'away')`, [
      game,
      owls,
      USER,
    ]);

    await db.query(`DELETE FROM teams WHERE id = $1`, [owls]);
    expect(await tombstones("team")).toEqual([owls]);
    expect(await tombstones("roster")).toEqual([place]);
    expect(await tombstones("event_team")).toEqual([`${game}:${owls}`]);
    expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM players WHERE id = $1`, [pat])).n).toBe(1);
    expect((await one<{ tags: string[] }>(`SELECT tags FROM captures_all WHERE id = $1`, [photo])).tags).toEqual([
      "Team|Owls",
    ]);

    await db.query(`DELETE FROM trips WHERE id = $1`, [game]);
    expect(await tombstones("sports_event")).toEqual([game]);
    expect(
      (await one<{ trip_id: string | null }>(`SELECT trip_id FROM captures_all WHERE id = $1`, [photo])).trip_id,
    ).toBeNull();

    await db.query(`DELETE FROM players WHERE id = $1`, [pat]);
    expect(await tombstones("player")).toEqual([pat]);
    const season = (
      await one<{ id: string }>(
        `INSERT INTO seasons (user_id, sport, name) VALUES ($1, 'rugby', '2027') RETURNING id`,
        [USER],
      )
    ).id;
    await db.query(`DELETE FROM seasons WHERE id = $1`, [season]);
    expect(await tombstones("season")).toEqual([season]);
  });

  it("goes with its account", async () => {
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    for (const t of ["seasons", "sports_events", "teams", "players", "roster", "event_teams"])
      expect([t, (await one<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).n]).toEqual([t, 0]);
  });
});
