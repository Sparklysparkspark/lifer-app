// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// What a paired phone gets for albums and reference photos, by device key.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { itWildlife } from "../testSupport/testModes.js";

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.SINGLE_USER_MODE = "0";
});

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000971";
const SPECIES = "eeeeeeee-0000-4000-8000-00000000097a";
const BARE = "eeeeeeee-0000-4000-8000-00000000097b";
const CAPTURE = "eeeeeeee-0000-4000-8000-000000000973";
const REMOTE = "eeeeeeee-0000-4000-8000-000000000975";
const MANUAL = "eeeeeeee-0000-4000-8000-000000000974";
const SMART = "eeeeeeee-0000-4000-8000-000000000976";
const REGION = "eeeeeeee-0000-4000-8000-000000000977";
const BUSY = "eeeeeeee-0000-4000-8000-000000000978";
const DEVICE = "lifer_test_device_971";
const GENERAL = "eeeeeeee-0000-4000-8000-000000000979";
const GENERAL_ALBUM = "eeeeeeee-0000-4000-8000-00000000097c";

describe.skipIf(!url)("phone albums and reference photos", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;

  async function cleanup() {
    await db.query(`DELETE FROM albums WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM sync_tombstones WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [[SPECIES, BARE]]);
    await db.query(`DELETE FROM regions WHERE id = ANY($1)`, [[REGION, BUSY]]);
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-phone-library-"));
    const thumb = path.join(dir, "t.webp");
    writeFileSync(thumb, "webp");
    db = new pg.Pool({ connectionString: url });
    const { hashApiKey } = await import("../auth/apiKeys.js");
    const { syncRoutes } = await import("../sync/routes.js");
    const { phoneLibraryRoutes } = await import("./phoneLibrary.js");
    const { installSchemas } = await import("../lib/schema.js");
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'lib971@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO api_keys (user_id, name, key_hash, permissions) VALUES ($1, 'Test phone (ios)', $2, '{companion}')`,
      [USER, hashApiKey(DEVICE)],
    );
    await db.query(
      `INSERT INTO species (id, scientific_name, common_name, taxon_class, gbif_key, reference_photo, reference_thumb_path, reference_display_path, reference_credit, reference_license) VALUES
         ($1, 'Zzlib alpha', 'Lib Bird', 'aves', 980971, 'https://example.invalid/a.jpg', $3, $3, 'Jane Doe', 'CC BY 4.0'),
         ($2, 'Zzlib beta', 'Bare Bird', 'aves', 980972, NULL, NULL, NULL, NULL, NULL)`,
      [SPECIES, BARE, thumb],
    );
    // A capture mirrored from a server: its own id differs from the server's (remote_id).
    await db.query(
      `INSERT INTO captures_all (id, user_id, species_id, fingerprint, taken_at, tags, remote_id) VALUES ($1, $2, $3, 'lib-1', now(), '{kept}', $4)`,
      [CAPTURE, USER, SPECIES, REMOTE],
    );
    const photo = (
      await db.query(`INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, $2, $2) RETURNING id`, [
        CAPTURE,
        thumb,
      ])
    ).rows[0].id;
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [photo, CAPTURE]);
    await db.query(`INSERT INTO albums (id, user_id, name) VALUES ($1, $2, 'Hand picked')`, [MANUAL, USER]);
    await db.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2)`, [MANUAL, CAPTURE]);
    await db.query(`INSERT INTO albums (id, user_id, name, rules) VALUES ($1, $2, 'Kept ones', $3)`, [
      SMART,
      USER,
      JSON.stringify({ version: 2, query: { tag: ["kept"] } }),
    ]);
    app = Fastify();
    installSchemas(app);
    await app.register(cookie);
    await app.register(syncRoutes, { prefix: "/api" });
    await app.register(phoneLibraryRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (db) {
      await cleanup();
      await db.end();
    }
    rmSync(dir, { recursive: true, force: true });
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  const get = (u: string, key: string | null = DEVICE) =>
    app.inject({ method: "GET", url: `/api${u}`, headers: key ? { "x-api-key": key } : {} });

  it("names a mirrored capture in album membership by the id the phone's capture feed uses", async () => {
    expect((await get("/sync/changes")).json().items.map((i: { id: string }) => i.id)).toContain(CAPTURE);
    expect((await get("/sync/album-captures")).json().items).toMatchObject([{ albumId: MANUAL, captureId: CAPTURE }]);
    expect(
      (await get("/sync/albums"))
        .json()
        .items.map((a: { id: string }) => a.id)
        .sort(),
    ).toEqual([MANUAL, SMART].sort());
  });

  itWildlife("lists a smart album's photos for the phone, minus its exclusions, and every album's cover", async () => {
    const photo = (await db.query(`SELECT current_photo_id AS id FROM captures_all WHERE id = $1`, [CAPTURE])).rows[0]
      .id;
    const covers = (c: Record<string, string | null>) =>
      expect.arrayContaining(Object.entries(c).map(([id, coverPhotoId]) => ({ id, coverPhotoId })));
    // Neither album has a stored cover: both show the one Lifer picks live, as the desktop does.
    expect((await get("/companion/v1/albums/smart")).json()).toEqual({
      albums: [{ id: SMART, captureIds: [CAPTURE] }],
      covers: covers({ [MANUAL]: photo, [SMART]: photo }),
    });
    await db.query(`INSERT INTO album_exclusions (album_id, capture_id) VALUES ($1, $2)`, [SMART, CAPTURE]);
    // A smart album's stored pick its rules no longer match gives way, and nothing is written.
    await db.query(`UPDATE albums SET cover_photo_id = $1 WHERE id = $2`, [photo, SMART]);
    expect((await get("/companion/v1/albums/smart")).json()).toEqual({
      albums: [{ id: SMART, captureIds: [] }],
      covers: covers({ [MANUAL]: photo, [SMART]: null }),
    });
    expect((await db.query(`SELECT cover_photo_id FROM albums WHERE id = $1`, [SMART])).rows[0].cover_photo_id).toBe(
      photo,
    );
  });

  it("serves a species' reference photo and credit by name, 404 when there is none", async () => {
    expect((await get("/companion/v1/reference/Zzlib_alpha")).json()).toEqual({
      credit: "Jane Doe",
      license: "CC BY 4.0",
      gallery: [],
    });
    for (const kind of ["thumb", "display"]) {
      const res = await get(`/companion/v1/reference/Zzlib_alpha/${kind}`);
      expect(res.statusCode).toBe(200);
    }
    expect((await get("/companion/v1/reference/Zzlib_beta")).statusCode).toBe(404);
    expect((await get("/companion/v1/reference/Zzlib_beta/thumb")).statusCode).toBe(404);
  });

  it("gives a species' description and its weeks, in the phone's region when it has them", async () => {
    const weeks = (n: number) => Array.from({ length: 52 }, (_, i) => (i === n ? 5 : 0));
    await db.query(
      `UPDATE species SET description = 'A small bird.', description_credit = 'Wikipedia',
        description_source_url = 'https://example.invalid/w' WHERE id = $1`,
      [SPECIES],
    );
    await db.query(`INSERT INTO regions (id, name) VALUES ($1, 'Lib Home'), ($2, 'Lib Busy')`, [REGION, BUSY]);
    await db.query(
      `INSERT INTO region_species (region_id, species_id, local_frequency, weekly_frequency) VALUES
         ($1, $3, 0.1, $4), ($2, $3, 0.9, $5)`,
      [REGION, BUSY, SPECIES, weeks(3), weeks(9)],
    );
    expect((await get(`/companion/v1/species/Zzlib_alpha/about?region=${REGION}`)).json()).toEqual({
      description: "A small bird.",
      descriptionCredit: "Wikipedia contributors, CC BY-SA",
      weeklyFrequency: weeks(3),
      regionName: "Lib Home",
    });
    // No region given: the one that records it most.
    expect((await get("/companion/v1/species/Zzlib_alpha/about")).json()).toMatchObject({
      weeklyFrequency: weeks(9),
      regionName: "Lib Busy",
    });
    expect((await get("/companion/v1/species/Zzlib_beta/about")).json()).toEqual({
      description: null,
      descriptionCredit: null,
      weeklyFrequency: null,
      regionName: null,
    });
    expect((await get("/companion/v1/species/Zzlib_none/about")).statusCode).toBe(404);
  });

  it("gives a General album its cover, and a General photo to the phone's protocol 4 feed", async () => {
    const { forgetModes } = await import("../lib/modes.js");
    const before = (await db.query(`SELECT modes FROM users WHERE id = $1`, [USER])).rows[0].modes;
    await db.query(
      `INSERT INTO captures_all (id, user_id, domain, fingerprint, taken_at, lat, lon) VALUES ($1, $2, 'general', 'lib-general', now(), 51.5, -0.1)`,
      [GENERAL, USER],
    );
    const photo = (
      await db.query(`INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, 'g', 'g') RETURNING id`, [
        GENERAL,
      ])
    ).rows[0].id;
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [photo, GENERAL]);
    await db.query(`INSERT INTO albums (id, user_id, name) VALUES ($1, $2, 'Around town')`, [GENERAL_ALBUM, USER]);
    await db.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2)`, [GENERAL_ALBUM, GENERAL]);
    try {
      await db.query(`UPDATE users SET modes = '{general}' WHERE id = $1`, [USER]);
      forgetModes();
      expect((await get("/companion/v1/albums/smart")).json().covers).toContainEqual({
        id: GENERAL_ALBUM,
        coverPhotoId: photo,
      });
      expect((await get("/sync/modes")).json()).toMatchObject({ modes: ["general"] });
      const feed = (await get("/sync/changes?protocol=4")).json().items;
      expect(feed).toContainEqual(expect.objectContaining({ id: GENERAL, domain: "general", lat: 51.5, lon: -0.1 }));
    } finally {
      await db.query(`UPDATE users SET modes = $1 WHERE id = $2`, [before, USER]);
      forgetModes();
      await db.query(`DELETE FROM albums WHERE id = $1`, [GENERAL_ALBUM]);
      await db.query(`DELETE FROM captures_all WHERE id = $1`, [GENERAL]);
    }
  });

  it("refuses requests with no key", async () => {
    for (const u of [
      "/companion/v1/albums/smart",
      "/companion/v1/reference/Zzlib_alpha",
      "/companion/v1/reference/Zzlib_alpha/thumb",
      "/companion/v1/species/Zzlib_alpha/about",
    ])
      expect((await get(u, null)).statusCode, u).toBe(401);
  });
});
