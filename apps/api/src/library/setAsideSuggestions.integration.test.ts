// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// A set-aside photo's guesses come from the Import page's matcher, ranked for the place Review sends.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, vi } from "vitest";
import { itWildlife } from "../testSupport/testModes.js";

const SP = vi.hoisted(() => "eeeeeeee-0000-4000-8000-0000000003a1");
const fake = vi.hoisted(() => ({ ready: true, regions: [] as Array<string | null> }));
vi.mock("@lifer/core/species/embeddings.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lifer/core/species/embeddings.js")>()),
  suggestionVectorKind: async () => (fake.ready ? { kind: "id-crop", space: {} } : null),
  suggestSpecies: async (_pool: unknown, _user: string, _bytes: Buffer, regionId: string | null) => {
    fake.regions.push(regionId);
    return [
      {
        id: SP,
        scientific_name: "Testus suggestus",
        common_name: null,
        score: 0.9,
        source: "reference_photo",
        confident: true,
      },
    ];
  },
}));
vi.mock("@lifer/core/species/textEmbedding.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lifer/core/species/textEmbedding.js")>()),
  isTextModelDownloaded: () => false,
}));

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000314";
const TOKEN = "lifer_test_set_aside_suggest_314";

describe.skipIf(!url)("set-aside suggestions", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let cookieName: string;

  const rowFor = async (file: string) =>
    (
      await db.query<{ id: string }>(
        `INSERT INTO set_aside_files (user_id, path, root, content_hash, status, organize, foreign_folder, cull_option, matcher_version)
         VALUES ($1, $2, $3, md5($2), 'unrecognized', false, false, 'all', 1) RETURNING id`,
        [USER, file, dir],
      )
    ).rows[0].id;
  let birdId = "";
  const suggest = (id: string, query = "") =>
    app.inject({
      method: "GET",
      url: `/api/library/set-aside/${id}/suggestions${query}`,
      cookies: { [cookieName]: TOKEN },
    });

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-set-aside-suggest-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = path.join(dir, "library");
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SP]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'set-aside-suggest@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, 921501, 'Testus suggestus', 'aves')`,
      [SP],
    );
    const routes = await import("./routes.js");
    app = Fastify();
    await app.register(cookie);
    await app.register(routes.libraryRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
      await db.query(`DELETE FROM species WHERE id = $1`, [SP]);
      await db.end();
    }
    const { closeExiftool } = await import("../uploads/exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  // Species guesses are Wildlife's: without it the answer is empty by design.
  itWildlife("ranks a photo without GPS for the place Review sends", async () => {
    const file = path.join(dir, "bird.jpg");
    await sharp({ create: { width: 48, height: 32, channels: 3, background: { r: 10, g: 90, b: 60 } } })
      .jpeg()
      .toFile(file);
    const region = (
      await db.query<{ id: string }>(`INSERT INTO regions (name) VALUES ('Set Aside Testland') RETURNING id`)
    ).rows[0].id;
    try {
      birdId = await rowFor(file);
      const res = await suggest(birdId, `?regionId=${region}`);
      expect(res.statusCode).toBe(200);
      expect(res.json().suggestions.map((s: { id: string }) => s.id)).toEqual([SP]);
      expect(fake.regions).toEqual([region]);
    } finally {
      await db.query(`DELETE FROM regions WHERE id = $1`, [region]);
    }
  });

  itWildlife("says why when there are no guesses", async () => {
    const junk = path.join(dir, "junk.jpg");
    writeFileSync(junk, "not a photo");
    expect((await suggest(await rowFor(junk))).json()).toEqual({ suggestions: [], code: "unreadable" });
    fake.ready = false;
    expect((await suggest(birdId)).json()).toEqual({
      suggestions: [],
      code: "suggestion_failed",
    });
  });
});
