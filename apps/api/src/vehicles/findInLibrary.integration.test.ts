// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The library scan for vehicle photos reads stored vectors only, lists what looks like a vehicle,
// moves nothing, can be cancelled, and never reads a photo twice for the same vector.
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  const unit = (i: number) => Float32Array.from({ length: 8 }, (_, j) => (j === i ? 1 : 0));
  return {
    user: "f1f1f1f1-0000-4000-8000-00000000ce11",
    // Each kind reads as one axis and everything else as another, so a vector picks its answer.
    prompts: {
      kinds: (["car", "aircraft", "boat", "train"] as const).map((kind, i) => ({ kind, vectors: [unit(i + 1)] })),
      other: [unit(0)],
    },
    gate: null as Promise<void> | null,
    onJudge: null as (() => void) | null,
  };
});

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: h.user, email: "find@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});
vi.mock("@lifer/core/species/textEmbedding.js", async (original) => ({
  ...(await original<typeof import("@lifer/core/species/textEmbedding.js")>()),
  isTextModelDownloaded: () => true,
}));
vi.mock("./picture.js", async (original) => {
  const real = await original<typeof import("./picture.js")>();
  return {
    ...real,
    kindPrompts: async () => {
      await h.gate;
      return h.prompts;
    },
    judgeKind: (...args: Parameters<typeof real.judgeKind>) => {
      h.onJudge?.();
      return real.judgeKind(...args);
    },
  };
});

const url = process.env.TEST_DATABASE_URL;
const USER = h.user;
const COUNT = 5000;
const CARS = 300;

describe.skipIf(!url)("finding vehicle photos already in the library", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let batch = 0;
  let find: typeof import("./findInLibrary.js");

  const get = async () => (await app.inject({ method: "GET", url: "/api/vehicles/find" })).json();
  const post = (route: string, payload?: object) =>
    app.inject({ method: "POST", url: `/api/vehicles/find${route}`, ...(payload && { payload }) });

  /** `count` General captures with a stored vector; `cars` of them car-like. */
  async function seed(count: number, cars: number): Promise<{ all: string[]; cars: string[] }> {
    const { EMBEDDING_MODEL_VERSION } = await import("@lifer/core/config.js");
    const res = await db.query<{ id: string; car: boolean }>(
      `WITH c AS (
         INSERT INTO captures_all (user_id, domain, fingerprint, taken_at)
         SELECT $1, 'general', 'find-' || $2 || '-' || i, '2026-01-01'::timestamptz + i * interval '1 minute'
           FROM generate_series(1, $3::int) i RETURNING id, fingerprint),
       e AS (
         INSERT INTO capture_embeddings (capture_id, embedding, model_version)
         SELECT id, CASE WHEN split_part(fingerprint, '-', 3)::int <= $4
                         THEN '{0,1,0,0,0,0,0,0}'::real[] ELSE '{1,0,0,0,0,0,0,0}'::real[] END, $5
           FROM c RETURNING capture_id, embedding[2] = 1 AS car)
       SELECT capture_id AS id, car FROM e`,
      [USER, batch++, count, cars, EMBEDDING_MODEL_VERSION],
    );
    return { all: res.rows.map((r) => r.id), cars: res.rows.filter((r) => r.car).map((r) => r.id) };
  }

  async function scan() {
    expect((await post("")).statusCode).toBe(202);
    await find.vehicleScanSettled();
  }

  async function cleanup() {
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM set_aside_files WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
  }

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'find@test', 'x', '{general,vehicles}')`,
      [USER],
    );
    find = await import("./findInLibrary.js");
    const { vehicleFindRoutes } = await import("./findRoutes.js");
    app = Fastify();
    await app.register(vehicleFindRoutes, { prefix: "/api" });
    await app.ready();
  });

  beforeEach(async () => {
    h.gate = null;
    h.onJudge = null;
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM vehicle_scans WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE users SET modes = '{general,vehicles}', vehicle_kinds = DEFAULT WHERE id = $1`, [USER]);
    (await import("../lib/modes.js")).forgetModes();
  });

  afterAll(async () => {
    await app?.close();
    await cleanup();
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  it("lists the car-like photos among 5,000 and none of the rest, moving nothing", async () => {
    const { cars } = await seed(COUNT, CARS);
    expect(cars).toHaveLength(CARS);
    let release!: () => void;
    h.gate = new Promise((r) => (release = r));
    expect((await post("")).statusCode).toBe(202);
    expect((await post("")).statusCode).toBe(409);
    const { pool } = await import("@lifer/core/db.js");
    const queries = vi.spyOn(pool, "query");
    release();
    await find.vehicleScanSettled();
    const asked = queries.mock.calls.length;
    queries.mockRestore();
    const body = await get();
    expect(body.scan).toMatchObject({ running: false, processed: COUNT, total: COUNT, error: null });
    expect(body.scan.scannedAt).not.toBeNull();
    expect(body.total).toBe(CARS);
    expect(body.items.map((i: { captureId: string }) => i.captureId).sort()).toEqual([...cars].sort());
    expect(body.items.every((i: { vehicleKind: string }) => i.vehicleKind === "car")).toBe(true);
    const domains = await db.query<{ domain: string; n: number }>(
      `SELECT domain, count(*)::int AS n FROM captures_all WHERE user_id = $1 GROUP BY domain`,
      [USER],
    );
    expect(domains.rows).toEqual([{ domain: "general", n: COUNT }]);
    // Stored vectors read a page at a time: a few queries per page, never one per photo.
    expect(asked).toBeLessThanOrEqual(5 * (Math.ceil(COUNT / find.SCAN_PAGE) + 1));
  }, 60_000);

  it("reads only new photos or new vectors on the next scan", async () => {
    const { all } = await seed(400, 4);
    await scan();
    await seed(30, 3);
    await db.query(`UPDATE capture_embeddings SET computed_at = now() + interval '1 second' WHERE capture_id = $1`, [
      all[0],
    ]);
    await scan();
    expect((await get()).scan).toMatchObject({ processed: 31, total: 31 });
    await scan();
    expect((await get()).scan).toMatchObject({ processed: 0, total: 0 });
  }, 60_000);

  it("stops within one page when cancelled, keeping that page", async () => {
    await seed(find.SCAN_PAGE * 3, 10);
    let judged = 0;
    let cancelled: Promise<unknown> | null = null;
    h.onJudge = () => {
      if (++judged === 1) cancelled = post("/cancel");
    };
    await scan();
    expect(((await cancelled!) as { json: () => { ok: boolean } }).json().ok).toBe(true);
    expect(judged).toBe(find.SCAN_PAGE);
    const kept = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM vehicle_scan_results WHERE user_id = $1`,
      [USER],
    );
    expect(kept.rows[0].n).toBe(find.SCAN_PAGE);
    expect((await get()).scan.running).toBe(false);
    // Starting again carries on from there.
    h.onJudge = null;
    await scan();
    expect((await get()).scan).toMatchObject({ processed: find.SCAN_PAGE * 2, total: find.SCAN_PAGE * 2 });
  }, 60_000);

  it("hides dismissed photos and kinds the user turned off", async () => {
    const { cars } = await seed(40, 4);
    await scan();
    expect((await post("/dismiss", { captureIds: cars.slice(0, 3) })).statusCode).toBe(200);
    expect((await get()).total).toBe(cars.length - 3);
    await db.query(`UPDATE users SET vehicle_kinds = '{aircraft}' WHERE id = $1`, [USER]);
    expect((await get()).total).toBe(0);
  });

  it("lists set-aside photos the wildlife check called a vehicle", async () => {
    const row = (path: string, looks: string) =>
      db.query<{ id: string }>(
        `INSERT INTO set_aside_files (user_id, path, root, content_hash, status, organize, foreign_folder, cull_option,
           matcher_version, looks_like)
         VALUES ($1, $2, '/Volumes/Archive A', md5($2), 'not_wildlife', false, false, 'all', 1, $3) RETURNING id`,
        [USER, path, looks],
      );
    const bus = (await row("/Volumes/Archive A/Harbour Ferries/bus.jpg", "a bus")).rows[0].id;
    const boat = (await row("/Volumes/Archive A/Harbour Ferries/ferry.jpg", "a boat")).rows[0].id;
    await row("/Volumes/Archive A/Harbour Ferries/pier.jpg", "a building");
    expect((await get()).setAside).toEqual({ total: 2, ids: [bus, boat] });
    await db.query(`UPDATE users SET vehicle_kinds = '{boat}' WHERE id = $1`, [USER]);
    expect((await get()).setAside).toEqual({ total: 1, ids: [boat] });
  });

  it("isn't there with Vehicles off", async () => {
    await db.query(`UPDATE users SET modes = '{general}' WHERE id = $1`, [USER]);
    (await import("../lib/modes.js")).forgetModes();
    expect((await app.inject({ method: "GET", url: "/api/vehicles/find" })).statusCode).toBe(404);
    expect((await post("")).statusCode).toBe(404);
  });
});
