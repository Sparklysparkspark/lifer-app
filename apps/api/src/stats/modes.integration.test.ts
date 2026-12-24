// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Stats per mode: a General photo counts in the core figures when General is on and never in a
// species figure; with Wildlife off no species query runs.
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@lifer/core/species/textEmbedding.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lifer/core/species/textEmbedding.js")>()),
  isTextModelDownloaded: () => false,
}));

const url = process.env.TEST_DATABASE_URL;
const OWNER = "eeeeeeee-0000-4000-8000-000000000681";
const TOKEN = "lifer_test_stats_modes_owner_681";
const SPECIES = "eeeeeeee-0000-4000-8000-000000000682";
const COUNTRY = "eeeeeeee-0000-4000-8000-000000000683";

describe.skipIf(!url)("Stats per mode", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let cookieName: string;
  let forgetModes: () => void;

  const get = (route: string) => app.inject({ method: "GET", url: route, cookies: { [cookieName]: TOKEN } });
  const setModes = async (modes: string) => {
    await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [OWNER, modes]);
    forgetModes();
  };
  // Every statement the app sends while `run` is going.
  const sqlDuring = async <T>(run: () => Promise<T>) => {
    const spy = vi.spyOn(pg.Client.prototype, "query");
    try {
      const result = await run();
      const sql = spy.mock.calls.map(([q]) => (typeof q === "string" ? q : ((q as { text?: string })?.text ?? "")));
      return { sql, result };
    } finally {
      spy.mockRestore();
    }
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    ({ forgetModes } = await import("../lib/modes.js"));
    const { statsRoutes } = await import("./routes.js");

    await db.query(`DELETE FROM users WHERE id = $1`, [OWNER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(`DELETE FROM regions WHERE id = $1`, [COUNTRY]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'stats-modes@test', 'x')`, [OWNER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      OWNER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 915681, 'Modia prima', 'First Mode', 'aves')`,
      [SPECIES],
    );
    await db.query(`INSERT INTO regions (id, name, external_codes) VALUES ($1, 'Modeland', '{MDL}')`, [COUNTRY]);
    for (const [domain, species] of [
      ["wildlife", SPECIES],
      ["general", null],
    ]) {
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, species_id, fingerprint, focal_length_mm, taken_at, camera_model,
                                   lens, region_id)
         VALUES ($1, $2, $3, $4, 400, '2024-05-01T06:30:00', 'EOS R5', 'RF 100-500', $5) RETURNING id`,
        [OWNER, domain, species, `stats-modes-${domain}`, COUNTRY],
      );
      await db.query(
        `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size)
         VALUES ($1, 'jpeg', 'path', $2, false, $3, $2, 1)`,
        [c.rows[0].id, `/nowhere/stats-modes-${domain}.jpg`, OWNER],
      );
    }

    app = Fastify();
    await app.register(cookie);
    await app.register(statsRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query(`DELETE FROM users WHERE id = $1`, [OWNER]);
      await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
      await db.query(`DELETE FROM regions WHERE id = $1`, [COUNTRY]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  it("reads only Wildlife's captures for a Wildlife-only account, as before", async () => {
    await setModes("{wildlife}");
    const { sql, result } = await sqlDuring(() => get("/api/stats"));
    const body = result.json();
    expect(sql.some((q) => q.includes("library_captures"))).toBe(false);
    expect(sql.some((q) => q.includes("FROM captures c"))).toBe(true);
    expect(body.totalKeepers).toBe(1);
    expect(body.gearUsage.cameras).toEqual([{ model: "EOS R5", photoCount: 1, speciesCount: 1 }]);
    expect((await get("/api/stats/archive-health")).json().total).toBe(1);
  });

  it("counts a General photo in gear, time of day, countries and the total, never in a species figure", async () => {
    await setModes("{wildlife,general}");
    const body = (await get("/api/stats")).json();
    expect(body.totalKeepers).toBe(2);
    expect(body.gearUsage.cameras).toEqual([{ model: "EOS R5", photoCount: 2, speciesCount: 1 }]);
    expect(body.timeOfDay.find((h: { hour: number }) => h.hour === 6).count).toBe(2);
    expect(body.countriesPhotographed.countries).toEqual([{ id: COUNTRY, name: "Modeland", photoCount: 2 }]);
    expect(body.hitRateByFocalLength.find((b: { label: string }) => b.label === "400-500mm").species).toBe(1);
    expect(body.scatter.map((s: { scientificName: string | null }) => s.scientificName).sort()).toEqual([
      "Modia prima",
      null,
    ]);
    expect((await get("/api/stats/archive-health")).json().total).toBe(2);

    const csv = (await get("/api/stats/export.csv")).body.split("\n");
    expect(csv).toHaveLength(3);
    // Same columns; the General row's species ones are blank.
    expect(csv.find((line) => line.startsWith(",,,,,,,"))).toBeDefined();
    // The timeline is per taxon class, so Wildlife's alone.
    expect((await get("/api/stats/timeline")).json().months).toEqual([
      { month: "2024-05", taxonClass: "aves", count: 1 },
    ]);
  });

  it("runs no species query with Wildlife off, and refuses the species cover filter", async () => {
    await setModes("{general}");
    const { sql, result } = await sqlDuring(async () => {
      const stats = await get("/api/stats");
      await get("/api/stats/photography-dna");
      await get("/api/stats/timeline");
      return stats;
    });
    const body = result.json();
    expect(sql.filter((q) => /(?<!LEFT )JOIN species\b|\buser_species\b/.test(q))).toEqual([]);
    expect(body).toMatchObject({ totalKeepers: 1, ghostSpecies: [], lostSpecies: [], rediscoveredSpecies: [] });
    expect(body.gearUsage.cameras).toEqual([{ model: "EOS R5", photoCount: 1, speciesCount: 0 }]);
    expect(body.perMonth).toEqual([{ month: "2024-05", label: "May 24", newLifers: 0, keepers: 1 }]);

    for (const route of ["/api/stats?filter=featured", "/api/stats/export.csv?filter=featured"]) {
      const res = await get(route);
      expect([route, res.statusCode, res.json().code]).toEqual([route, 400, "invalid_request"]);
    }
  });
});
