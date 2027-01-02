// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// A folder of one species: POST /library/reimport with speciesId files every photo in it as that
// species, in place or as a copy filed in the library, resumes after a quit, and refuses an unknown species.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect } from "vitest";
import { itWildlife } from "../testSupport/testModes.js";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000931";
const SPECIES = "dddddddd-0000-4000-8000-000000000931";
const TOKEN = "lifer_test_species_folder_931";

describe.skipIf(!url)("folder of one species", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let cookieName: string;

  const call = (method: "GET" | "POST", route: string, payload?: unknown) =>
    app.inject({ method, url: `/api${route}`, payload: payload as object, cookies: { [cookieName]: TOKEN } });

  let shade = 0;
  async function folder(name: string, count: number): Promise<string> {
    const at = path.join(dataDir, "old photos", name);
    mkdirSync(at, { recursive: true });
    for (let i = 0; i < count; i++)
      await sharp({
        create: { width: 24, height: 16, channels: 3, background: { r: (shade += 20) % 256, g: 90, b: 30 } },
      })
        .jpeg()
        .toFile(path.join(at, `IMG_${name}_${i}.jpg`));
    return realpathSync(at);
  }

  async function importFolder(body: object) {
    const res = await call("POST", "/library/reimport", body);
    expect([res.statusCode, res.json()]).toEqual([200, { started: true }]);
    for (let i = 0; i < 200; i++) {
      const s = (await call("GET", "/library/reimport/status")).json<{ running: boolean; error: string | null }>();
      if (!s.running) return s;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("import never finished");
  }

  const filed = async (dir: string) =>
    (
      await db.query<{ ref: string; species_id: string | null }>(
        `SELECT o.ref, c.species_id FROM originals o JOIN captures c ON c.id = o.capture_id
          WHERE o.user_id = $1 AND o.ref LIKE $2 || '%' ORDER BY o.ref`,
        [USER, dir],
      )
    ).rows;

  beforeAll(async () => {
    dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-species-folder-")));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { libraryRoutes } = await import("./routes.js");
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'species-folder@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 993101, 'Foldera unica', 'Single-folder Warbler', 'aves')`,
      [SPECIES],
    );
    app = Fastify();
    await app.register(cookie);
    await app.register(libraryRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      for (const t of ["import_jobs", "set_aside_files"]) await db.query(`DELETE FROM ${t} WHERE user_id = $1`, [USER]);
      await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
      await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  itWildlife("refuses an unknown species or more than one folder, before starting anything", async () => {
    const at = await folder("refused", 1);
    const unknown = await call("POST", "/library/reimport", {
      paths: [at],
      speciesId: "dddddddd-0000-4000-8000-0000000009ff",
    });
    expect([unknown.statusCode, unknown.json()]).toEqual([400, { error: "That species wasn't found" }]);
    const two = await call("POST", "/library/reimport", { paths: [at, dataDir], speciesId: SPECIES });
    expect(two.statusCode).toBe(400);
    const copyAlone = await call("POST", "/library/reimport", { paths: [at], copy: true });
    expect(copyAlone.statusCode).toBe(400);
    expect((await call("GET", "/library/reimport/status")).json()).toMatchObject({ running: false });
  });

  itWildlife("files every photo as the species where it is", async () => {
    const at = await folder("in place", 3);
    const status = await importFolder({ paths: [at], speciesId: SPECIES });
    expect(status.error).toBeNull();
    const rows = await filed(at);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.species_id === SPECIES)).toBe(true);
    // Listed with what starts it again after a quit.
    const job = await db.query(`SELECT params FROM import_jobs WHERE user_id = $1 AND $2 = ANY(paths)`, [USER, at]);
    expect(job.rows[0].params).toMatchObject({ walkDirs: [at], speciesId: SPECIES, copy: false });
  });

  itWildlife("a quit mid-import resumes filing the photos as the species", async () => {
    const at = await folder("resumed", 2);
    const params = {
      walkDirs: [at],
      volumeId: null,
      organize: false,
      foreign: true,
      cullOption: "skip",
      mergeRecord: false,
      goneAlready: [],
      speciesId: SPECIES,
      copy: false,
    };
    await db.query(
      `INSERT INTO import_jobs (user_id, kind, paths, state, params) VALUES ($1, 'library', $2, 'running', $3)`,
      [USER, [at], params],
    );
    const { resumeLibraryJobs, scanSettled } = await import("./routes.js");
    await resumeLibraryJobs();
    await scanSettled();
    const rows = await filed(at);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.species_id === SPECIES)).toBe(true);
  });

  itWildlife("files a copy by species and leaves the folder as it was", async () => {
    const at = await folder("copied", 2);
    const status = await importFolder({ paths: [at], speciesId: SPECIES, copy: true });
    expect(status.error).toBeNull();
    expect(readdirSync(at)).toHaveLength(2);
    expect(await filed(at)).toEqual([]);
    const { ORIGINALS_DIR } = await import("@lifer/core/config.js");
    const rows = (await filed(ORIGINALS_DIR)).filter((r) => path.basename(r.ref).startsWith("IMG_copied_"));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.species_id === SPECIES && existsSync(r.ref))).toBe(true);
  });
});
