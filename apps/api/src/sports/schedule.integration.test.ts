// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database:
//   TEST_DATABASE_URL=postgres://lifer:lifer@localhost:5432/lifer_test npx vitest run sports/schedule
// A calendar file's preview, its save as a background job, a second import that adds nothing, and
// the Undo, which keeps an event that has photos by then.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  return { user: "5b0e75a0-0000-4000-8000-000000000c01" };
});
const url = process.env.TEST_DATABASE_URL;
const USER = "5b0e75a0-0000-4000-8000-000000000c01";
const OTHER = "5b0e75a0-0000-4000-8000-000000000c02";

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: auth.user, email: "sports-schedule@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});

const google = readFileSync(path.join(import.meta.dirname, "__fixtures__", "schedule-google.ics"), "utf8");

interface Status {
  running: boolean;
  error: string | null;
  result: { created: number; existing: number; failed: number; tripIds: string[]; seasonIds: string[] } | null;
}

describe.skipIf(!url)("sports schedule from a calendar file", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;

  const call = (method: "GET" | "POST", route: string, payload?: object) =>
    app.inject({ method, url: `/api${route}`, payload });

  async function save(text: string): Promise<Status["result"]> {
    const started = await call("POST", "/sports/schedule/import", { text, sport: "soccer" });
    expect(started.statusCode).toBe(202);
    for (;;) {
      const status = (await call("GET", "/sports/schedule/status")).json() as Status;
      if (!status.running) {
        expect(status.error).toBeNull();
        return status.result;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  async function wipe() {
    await db.query(`DELETE FROM captures_all WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM trips WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM seasons WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM sync_tombstones WHERE user_id = ANY($1)`, [[USER, OTHER]]);
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-sports-schedule-"));
    process.env.DATA_DIR = dir;
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    await wipe();
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [[USER, OTHER]]);
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES
         ($1, 'sports-schedule@test', 'x', '{sports}'), ($2, 'sports-schedule-other@test', 'x', '{sports}')`,
      [USER, OTHER],
    );
    const { sportsRoutes } = await import("./routes.js");
    app = Fastify({ bodyLimit: 4 * 1024 * 1024 });
    await app.register(sportsRoutes, { prefix: "/api" });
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
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("previews, saves in the background, adds nothing on a second import, and Undo keeps an event with photos", async () => {
    const preview = await call("POST", "/sports/schedule/preview", { text: google, sport: "soccer", timeZone: "UTC" });
    expect(preview.statusCode).toBe(200);
    const shown = preview.json() as { events: Array<{ name: string; existing: boolean }>; skipped: number };
    expect(shown.events.map((e) => e.name)).toEqual([
      "Lions practice",
      "Riverside Lions v Harbor Hawks",
      "Lions practice",
      "Lions practice (late)",
    ]);
    expect(shown.events.every((e) => !e.existing)).toBe(true);
    expect(await db.query(`SELECT 1 FROM trips WHERE user_id = $1`, [USER])).toHaveProperty("rowCount", 0);

    const first = (await save(google))!;
    expect(first).toMatchObject({ created: 4, existing: 0, failed: 0 });
    const made = await db.query<{ name: string; start_date: string; starts_at: Date; venue: string; season: string }>(
      `SELECT t.name, t.start_date::text, se.starts_at, se.venue, s.name AS season
         FROM sports_events se JOIN trips t ON t.id = se.trip_id JOIN seasons s ON s.id = se.season_id
        WHERE se.user_id = $1 ORDER BY se.starts_at`,
      [USER],
    );
    expect(made.rows[1]).toMatchObject({
      name: "Riverside Lions v Harbor Hawks",
      start_date: "2026-03-07",
      starts_at: new Date("2026-03-07T18:00:00Z"),
      venue: "Field 3, Riverside Park, 100 Main St, Riverside, CA 90000, United States",
      season: "2026",
    });

    // Matched on start and name, whatever the case.
    const again = await call("POST", "/sports/schedule/preview", {
      text: google.replace("Lions practice\n", "LIONS PRACTICE\n"),
      sport: "soccer",
    });
    expect((again.json() as { events: Array<{ existing: boolean }> }).events.every((e) => e.existing)).toBe(true);
    expect(await save(google)).toMatchObject({ created: 0, existing: 4 });
    expect((await db.query(`SELECT 1 FROM sports_events WHERE user_id = $1`, [USER])).rowCount).toBe(4);

    // A photo lands in the game before the Undo: that event stays.
    const game = (
      await db.query<{ trip_id: string }>(`SELECT trip_id FROM sports_events WHERE starts_at = '2026-03-07T18:00:00Z'`)
    ).rows[0];
    await db.query(
      `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at, trip_id) VALUES ($1, 'sports', 'sched-1', '2026-03-07T18:30:00Z', $2)`,
      [USER, game.trip_id],
    );
    const undo = await call("POST", "/sports/schedule/undo", { tripIds: first.tripIds, seasonIds: first.seasonIds });
    expect(undo.json()).toEqual({ removed: 3, kept: 1 });
    expect((await db.query(`SELECT trip_id FROM sports_events WHERE user_id = $1`, [USER])).rows).toEqual([
      { trip_id: game.trip_id },
    ]);
    // Its season still holds the kept event.
    expect((await db.query(`SELECT 1 FROM seasons WHERE user_id = $1`, [USER])).rowCount).toBe(1);
  });

  it("takes an event made by hand, with no start time, as the game of that name on that day", async () => {
    const made = await call("POST", "/sports/events", {
      name: "Riverside Lions v Harbor Hawks",
      date: "2026-03-07",
      sport: "soccer",
    });
    expect(made.statusCode).toBe(201);
    const shown = (await call("POST", "/sports/schedule/preview", { text: google, sport: "soccer" })).json() as {
      events: Array<{ name: string; existing: boolean }>;
    };
    expect(shown.events.filter((e) => e.existing).map((e) => e.name)).toEqual(["Riverside Lions v Harbor Hawks"]);
    expect(await save(google)).toMatchObject({ created: 3, existing: 1 });
    expect((await db.query(`SELECT 1 FROM sports_events WHERE user_id = $1`, [USER])).rowCount).toBe(4);
  });

  it("cancels: the events made so far and their new seasons go again", async () => {
    const started = await call("POST", "/sports/schedule/import", { text: google, sport: "soccer" });
    expect(started.statusCode).toBe(202);
    expect((await call("POST", "/sports/schedule/cancel")).json()).toEqual({ cancelled: true });
    let status: Status & { cancelled?: boolean };
    for (;;) {
      status = (await call("GET", "/sports/schedule/status")).json() as Status & { cancelled?: boolean };
      if (!status.running) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(status).toMatchObject({ cancelled: true, result: null, error: null });
    expect((await db.query(`SELECT 1 FROM trips WHERE user_id = $1`, [USER])).rowCount).toBe(0);
    expect((await db.query(`SELECT 1 FROM seasons WHERE user_id = $1`, [USER])).rowCount).toBe(0);
    expect((await call("POST", "/sports/schedule/cancel")).json()).toEqual({ cancelled: false });
  });

  it("saves a 2,000-event schedule in one go, in reasonable time", { timeout: 60_000 }, async () => {
    const vevent = (i: number) => {
      const day = new Date(Date.UTC(2026, 0, 1) + Math.floor(i / 4) * 86_400_000).toISOString().slice(0, 10);
      const at = `${day.replaceAll("-", "")}T${String(8 + (i % 4) * 3).padStart(2, "0")}0000Z`;
      return `BEGIN:VEVENT\r\nUID:big-${i}@test\r\nDTSTART:${at}\r\nSUMMARY:Game ${i}\r\nEND:VEVENT`;
    };
    const text = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${Array.from({ length: 2000 }, (_, i) => vevent(i)).join("\r\n")}\r\nEND:VCALENDAR\r\n`;
    const started = Date.now();
    expect(await save(text)).toMatchObject({ created: 2000, existing: 0, failed: 0 });
    expect(Date.now() - started).toBeLessThan(30_000);
    expect((await db.query(`SELECT 1 FROM sports_events WHERE user_id = $1`, [USER])).rowCount).toBe(2000);
  });

  it("refuses a file that isn't a calendar; another account's ids undo nothing", async () => {
    const bad = await call("POST", "/sports/schedule/import", { text: "Team,Date\nLions,2026-01-01", sport: "soccer" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: "not_calendar" });
    const { tripIds } = (await save(google))!;
    auth.user = OTHER;
    expect((await call("POST", "/sports/schedule/undo", { tripIds })).json()).toEqual({ removed: 0, kept: 4 });
    expect((await db.query(`SELECT 1 FROM sports_events WHERE user_id = $1`, [USER])).rowCount).toBe(4);
  });
});
