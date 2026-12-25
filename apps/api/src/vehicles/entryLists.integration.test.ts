// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// An event's entry list: saved with Undo, exported, private to its account, gone with the event;
// a typed number tags the photos that have no other car number with the entry's details.
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  return { user: "e2e26300-0000-4000-8000-000000000001" };
});
const url = process.env.TEST_DATABASE_URL;
const USER = "e2e26300-0000-4000-8000-000000000001";
const OTHER = "e2e26300-0000-4000-8000-000000000002";

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: auth.user, email: "entries@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});
vi.mock("../uploads/xmpSidecarSync.js", async (original) => ({
  ...(await original<typeof import("../uploads/xmpSidecarSync.js")>()),
  syncCaptureXmpSidecarsLogged: vi.fn(async () => {}),
}));

describe.skipIf(!url)("event entry lists", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let event: string;
  const inject = (method: "GET" | "POST" | "PUT", route: string, payload?: object) =>
    app.inject({ method, url: `/api${route}`, ...(payload && { payload }) });

  async function cleanup() {
    await db.query(`DELETE FROM captures_all WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM trips WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [[USER, OTHER]]);
  }

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES
         ($1, 'entries@test', 'x', '{vehicles}'), ($2, 'entries-other@test', 'x', '{vehicles}')`,
      [USER, OTHER],
    );
    event = (
      await db.query<{ id: string }>(
        `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind) VALUES ($1, 'Silverstone Trackday 2026', '', '', 'event') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    const { vehicleEntryListRoutes } = await import("./entryListRoutes.js");
    app = Fastify();
    await app.register(vehicleEntryListRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await cleanup();
    await db.end();
  });

  it("previews a file, saves it with an Undo answer, and exports it", async () => {
    const text = `number,name,team,car,class\n46,"Lee, Sam",Harbour Racing,Porsche 911,GT3\n7,Ana Ortiz,,,\n`;
    const preview = (await inject("POST", `/vehicles/events/${event}/entries/preview`, { format: "csv", text })).json();
    expect(preview.problems).toEqual([]);
    const entries = preview.entries.map(({ line: _, ...e }: { line: number }) => e);
    const saved = await inject("PUT", `/vehicles/events/${event}/entries`, { entries });
    expect(saved.json()).toEqual({ entries: [] });
    expect(
      (await inject("GET", `/vehicles/events/${event}/entries`))
        .json()
        .entries.map((e: { number: string }) => e.number),
    ).toEqual(["7", "46"]);
    const csv = await inject("GET", `/vehicles/events/${event}/entries/export?format=csv`);
    expect(csv.body).toContain('46,"Lee, Sam",Harbour Racing,Porsche 911,GT3');
    // Undo puts the list before back.
    await inject("PUT", `/vehicles/events/${event}/entries`, { entries: [] });
    await inject("PUT", `/vehicles/events/${event}/entries`, { entries });
  });

  it("refuses duplicate numbers and values with a bar", async () => {
    const one = { number: "1", player: null, team: null, car: null, class: null };
    expect((await inject("PUT", `/vehicles/events/${event}/entries`, { entries: [one, one] })).statusCode).toBe(400);
    expect(
      (await inject("PUT", `/vehicles/events/${event}/entries`, { entries: [{ ...one, team: "a|b" }] })).statusCode,
    ).toBe(400);
  });

  it("=46= on a 40-frame burst tags only frames with no other car number", async () => {
    const ids = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, fingerprint, trip_id, tags)
         SELECT $1, 'vehicles', 'entries-' || i, $2,
                CASE WHEN i <= 5 THEN '{Car|12}'::text[] WHEN i <= 8 THEN '{Car|46}'::text[] ELSE '{}'::text[] END
           FROM generate_series(1, 40) i RETURNING id`,
        [USER, event],
      )
    ).rows.map((r) => r.id);
    const res = (await inject("POST", "/vehicles/photos/entry", { captureIds: ids, number: "46" })).json();
    expect(res.skipped).toBe(5);
    expect(res.tagged).toHaveLength(35);
    const added = Object.fromEntries(
      res.added.map((a: { tag: string; captureIds: string[] }) => [a.tag, a.captureIds.length]),
    );
    expect(added).toEqual({ "Car|46": 32, "Player|Lee, Sam": 35, "Team|Harbour Racing": 35, "Class|GT3": 35 });
    const tags = await db.query<{ tags: string[] }>(
      `SELECT tags FROM captures_all WHERE id = ANY($1) ORDER BY fingerprint`,
      [ids],
    );
    const withOther = tags.rows.filter((r) => r.tags.includes("Car|12"));
    expect(withOther).toHaveLength(5);
    expect(withOther.every((r) => r.tags.length === 1)).toBe(true);
    // The tags are the user's own, so a culling app's re-send can't take them off.
    const own = await db.query(
      `SELECT 1 FROM capture_tag_sources WHERE capture_id = $1 AND tag = 'Car|46' AND source = 'user'`,
      [res.added.find((a: { tag: string }) => a.tag === "Car|46").captureIds[0]],
    );
    expect(own.rows).toHaveLength(1);
  });

  it("keeps a list from another account, and goes with its event", async () => {
    auth.user = OTHER;
    try {
      expect((await inject("GET", `/vehicles/events/${event}/entries`)).statusCode).toBe(404);
      expect((await inject("GET", `/vehicles/events/${event}/entries/export?format=csv`)).statusCode).toBe(404);
      expect((await inject("PUT", `/vehicles/events/${event}/entries`, { entries: [] })).statusCode).toBe(404);
    } finally {
      auth.user = USER;
    }
    await db.query(`DELETE FROM trips WHERE id = $1`, [event]);
    expect((await db.query(`SELECT 1 FROM event_entries WHERE trip_id = $1`, [event])).rows).toHaveLength(0);
  });
});
