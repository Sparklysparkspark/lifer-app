// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// "Open in" an editor: the files it can open, and the drives holding the ones it can't.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const LOCAL_EMAIL = "local@lifer.app";
const LAUNCH_TOKEN = "editor-paths-test-launch-token";
const HEADERS = { "x-lifer-launch-token": LAUNCH_TOKEN };
const DRIVE = "Editor test drive";
const SPECIES = "abcdabcd-0000-4000-8000-000000005ec1";

describe.skipIf(!url)("editor paths", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let userId: string;
  const captures: string[] = [];

  // A photo with one original: a file on this computer, or one on a drive that isn't connected.
  async function addPhoto(name: string, volumeId: string | null): Promise<string> {
    const file = path.join(dir, name);
    if (!volumeId) writeFileSync(file, "jpeg");
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures (user_id, species_id, fingerprint) VALUES ($1, $3, $2) RETURNING id`,
      [userId, `editor-paths-${name}`, SPECIES],
    );
    const p = await db.query<{ id: string }>(
      `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp') RETURNING id`,
      [c.rows[0].id],
    );
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, c.rows[0].id]);
    await db.query(
      `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size, volume_id, volume_relative_path)
       VALUES ($1, $2, 'jpeg', 'path', $3, true, 'abc', 4, $4, $5)`,
      [userId, c.rows[0].id, file, volumeId, volumeId ? `/${name}` : null],
    );
    captures.push(c.rows[0].id);
    return c.rows[0].id;
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-editor-paths-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dir;
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_LAUNCH_TOKEN = LAUNCH_TOKEN;
    process.env.LIFER_ALLOW_UNTOKENED_DESKTOP = "0";
    db = new pg.Pool({ connectionString: url });
    // Its own species: a fresh database has none.
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, 915940, 'Fixturia communis', 'aves')
       ON CONFLICT DO NOTHING`,
      [SPECIES],
    );
    const { originalsRoutes } = await import("./routes.js");
    app = Fastify();
    await app.register(originalsRoutes, { prefix: "/api" });
    await app.ready();
    // Signs in (and creates) the desktop user.
    expect((await app.inject({ method: "GET", url: "/api/originals/health", headers: HEADERS })).statusCode).toBe(200);
    userId = (await db.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [LOCAL_EMAIL])).rows[0].id;
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query(`DELETE FROM captures_all WHERE id = ANY($1::uuid[])`, [captures]);
      await db.query(`DELETE FROM storage_volumes WHERE label = $1`, [DRIVE]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("opens what's here and names the drive holding the rest", async () => {
    const volume = await db.query<{ id: string }>(
      `INSERT INTO storage_volumes (user_id, kind, label, root_path, last_known_mount_path)
       VALUES (NULL, 'root', $1, $2, $2) RETURNING id`,
      [DRIVE, path.join(dir, "not-mounted")],
    );
    const here = await addPhoto("here.jpg", null);
    const away = await addPhoto("away.jpg", volume.rows[0].id);
    const res = await app.inject({
      method: "POST",
      url: "/api/originals/editor-paths",
      headers: HEADERS,
      payload: { captureIds: [here, away] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ paths: [path.join(dir, "here.jpg")], missingDrives: [DRIVE] });
  });
});
