// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The life list follows the photos: restores, trashes, reassigns, date fixes, seen marks on
// targets, recordings, second species, tier overrides and the species page's stats.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
});

const url = process.env.TEST_DATABASE_URL;
const USER = "abcabcab-0000-4000-8000-000000000e01";
const SP = Array.from({ length: 9 }, (_, i) => `abcabcab-0000-4000-8000-00000000e1${i}0`);

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: USER, email: "life-list@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});

describe.skipIf(!url)("life list bookkeeping", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let n = 0;

  const call = (method: "GET" | "PATCH" | "DELETE", route: string, payload?: object) =>
    app.inject({ method, url: `/api${route}`, payload });
  const row = async (species: string) =>
    (
      await db.query(
        `SELECT state, is_target, first_collected::text AS first FROM user_species WHERE user_id = $1 AND species_id = $2`,
        [USER, species],
      )
    ).rows[0];
  /** A visible capture with one photo; returns the capture id. */
  async function capture(species: string, takenAt: string | null, kind = "image"): Promise<string> {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at) VALUES ($1, $2, $3, $4) RETURNING id`,
      [USER, species, `life-list-${n++}`, takenAt],
    );
    const p = await db.query<{ id: string }>(
      `INSERT INTO photos (capture_id, display_path, thumb_path, kind) VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp', $2) RETURNING id`,
      [c.rows[0].id, kind],
    );
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, c.rows[0].id]);
    return c.rows[0].id;
  }
  const collect = async (captureId: string) => {
    const { markCollected } = await import("./userSpecies.js");
    const { pool } = await import("@lifer/core/db.js");
    const c = (
      await db.query(`SELECT species_id, current_photo_id, taken_at FROM captures_all WHERE id = $1`, [captureId])
    ).rows[0];
    await markCollected(pool, USER, c.species_id, c.current_photo_id, c.taken_at?.toISOString().slice(0, 10) ?? null);
  };

  async function cleanup() {
    await db.query(`DELETE FROM install_settings WHERE key = $1`, [`sensitive_species:${USER}`]);
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1::uuid[])`, [SP]);
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-life-list-"));
    process.env.DATA_DIR = dir;
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'life-list@test', 'x')`, [USER]);
    for (const [i, id] of SP.entries()) {
      await db.query(
        `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, $2, $3, $4, 'aves')`,
        [id, 972300 + i, `Testus vitae${i}`, `Life Bird ${i}`],
      );
    }
    const { captureRoutes } = await import("../captures/routes.js");
    const { speciesDetailRoutes } = await import("../species/detail.js");
    const { collectionRoutes } = await import("../collection/routes.js");
    app = Fastify();
    await app.register(captureRoutes, { prefix: "/api" });
    await app.register(speciesDetailRoutes, { prefix: "/api" });
    await app.register(collectionRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await cleanup();
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("brings a species back when its only photo is restored after the other was reassigned", async () => {
    const { trashCaptures, restoreCaptures } = await import("../captures/trash.js");
    const a = await capture(SP[0], "2020-01-01T12:00:00Z");
    const b = await capture(SP[0], "2021-01-01T12:00:00Z");
    await collect(a);
    await trashCaptures(USER, [a], false);
    expect((await call("PATCH", `/captures/${b}/reassign`, { speciesId: SP[1] })).statusCode).toBe(200);
    expect(await row(SP[0])).toBeUndefined();
    await restoreCaptures(USER, [a]);
    expect(await row(SP[0])).toMatchObject({ state: "collected", first: "2020-01-01" });
  });

  it("moves the first photographed day off a trashed, reassigned or re-imported photo", async () => {
    const { trashCaptures } = await import("../captures/trash.js");
    const early = await capture(SP[2], "2020-03-01T12:00:00Z");
    const mid = await capture(SP[2], "2021-03-01T12:00:00Z");
    const late = await capture(SP[2], "2022-03-01T12:00:00Z");
    for (const id of [early, mid, late]) await collect(id);
    await trashCaptures(USER, [early], false);
    expect((await row(SP[2])).first).toBe("2021-03-01");
    await call("PATCH", `/captures/${mid}/reassign`, { speciesId: SP[3] });
    expect((await row(SP[2])).first).toBe("2022-03-01");
    await trashCaptures(USER, [late], false);
    await collect(await capture(SP[2], "2023-03-01T12:00:00Z"));
    expect((await row(SP[2])).first).toBe("2023-03-01");
  });

  it("dates a species from a scan's new date instead of its import day", async () => {
    const scan = await capture(SP[4], null);
    await collect(scan);
    expect((await call("PATCH", `/captures/${scan}/taken-at`, { takenAt: "2019-06-04" })).statusCode).toBe(200);
    expect((await row(SP[4])).first).toBe("2019-06-04");
  });

  it("marks a target seen and unmarks it without dropping the target", async () => {
    await call("PATCH", `/species/${SP[5]}/target`);
    await call("PATCH", `/species/${SP[5]}/seen`);
    expect(await row(SP[5])).toMatchObject({ state: "seen", is_target: true });
    await call("DELETE", `/species/${SP[5]}/seen`);
    expect(await row(SP[5])).toMatchObject({ state: null, is_target: true });
  });

  it("counts a recording moved to a species as heard, never collected", async () => {
    const photo = await capture(SP[6], "2020-01-01T12:00:00Z");
    const audio = await capture(SP[6], "2019-01-01T12:00:00Z", "audio");
    await collect(photo);
    await call("PATCH", `/captures/${audio}/reassign`, { speciesId: SP[7] });
    expect((await row(SP[7])).state).toBe("seen");
    await call("PATCH", `/captures/${photo}/reassign`, { speciesId: SP[8] });
    expect((await row(SP[7])).state).toBe("seen");
    // The recording left on the old species makes it heard, not photographed.
    await call("PATCH", `/captures/${audio}/reassign`, { speciesId: SP[6] });
    await call("PATCH", `/captures/${photo}/reassign`, { speciesId: SP[6] });
    await call("PATCH", `/captures/${photo}/reassign`, { speciesId: SP[8] });
    expect((await row(SP[6])).state).toBe("seen");
  });

  it("hides the place of a photo whose second species is sensitive", async () => {
    const { sensitiveCapturesAmong, setSensitiveSettings } = await import("../settings/metadataSettings.js");
    const c = await capture(SP[0], "2020-01-01T12:00:00Z");
    await db.query(`INSERT INTO capture_species (capture_id, species_id) VALUES ($1, $2)`, [c, SP[1]]);
    await setSensitiveSettings(USER, { enabled: true, added: [SP[1]], removed: [] });
    const hidden = await sensitiveCapturesAmong(USER, [{ capture_id: c, species_id: SP[0], region_id: null }]);
    expect([...hidden]).toEqual([c]);
  });

  it("counts tiers with the user's own tier and without a rarity row", async () => {
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(
      `INSERT INTO user_species (user_id, species_id, state) VALUES ($1, $2, 'collected'), ($1, $3, 'collected')`,
      [USER, SP[0], SP[1]],
    );
    await db.query(`INSERT INTO user_tier_overrides (user_id, species_id, tier) VALUES ($1, $2, 'epic')`, [
      USER,
      SP[0],
    ]);
    const res = await call("GET", "/collection/stats");
    expect(res.json().byTier).toMatchObject({ epic: 1, unrated: 1 });
  });

  it("counts a species' second-tag photos and dates it from photos only", async () => {
    await capture(SP[5], "2021-05-01T12:00:00Z");
    const tagged = await capture(SP[2], "2020-05-01T12:00:00Z");
    await db.query(`INSERT INTO capture_species (capture_id, species_id) VALUES ($1, $2)`, [tagged, SP[5]]);
    await capture(SP[5], "2010-05-01T12:00:00Z", "audio");
    const stats = (await call("GET", `/species/${SP[5]}/encounters`)).json();
    expect(stats.totalPhotos).toBe(2);
    expect(stats.firstPhotographedAt.slice(0, 10)).toBe("2020-05-01");
  });
});
