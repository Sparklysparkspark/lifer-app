// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// GET /settings/library-state: everything counts toward "not empty"; otherModes counts only live
// photos in modes the account has off.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-0000000004b4";
const TOKEN = "lifer_test_library_state_mod4";

describe.skipIf(!url)("GET /settings/library-state", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let cookieName: string;
  let fingerprint = 0;

  const state = async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/settings/library-state",
      cookies: { [cookieName]: TOKEN },
    });
    expect(res.statusCode).toBe(200);
    return res.json();
  };
  const setModes = async (modes: string[]) => {
    await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [USER, modes]);
    (await import("../lib/modes.js")).forgetModes();
  };
  const addGeneral = (trashed: boolean) =>
    db.query(`INSERT INTO captures_all (user_id, domain, fingerprint, deleted_at) VALUES ($1, 'general', $2, $3)`, [
      USER,
      `library-state-${++fingerprint}`,
      trashed ? new Date() : null,
    ]);

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-library-state-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { libraryStateRoutes } = await import("./libraryState.js");

    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'library-state@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);

    app = Fastify();
    await app.register(cookie);
    await app.register(libraryStateRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  beforeEach(async () => {
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM albums WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM trips WHERE user_id = $1`, [USER]);
    await setModes(["wildlife"]);
  });

  afterAll(async () => {
    await app?.close();
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("is all zeros for a fresh account, and needs a sign-in", async () => {
    expect(await state()).toEqual({ photos: 0, albums: 0, trips: 0, otherModes: 0 });
    expect((await app.inject({ method: "GET", url: "/api/settings/library-state" })).statusCode).toBe(401);
  });

  it("counts a trashed photo in a mode that's off as a photo, not as one kept in another mode", async () => {
    await addGeneral(true);
    expect(await state()).toMatchObject({ photos: 1, otherModes: 0 });
  });

  it("counts a live General photo on a Wildlife-only account in otherModes, and albums and trips", async () => {
    await addGeneral(false);
    await db.query(`INSERT INTO albums (user_id, name) VALUES ($1, 'Coast')`, [USER]);
    await db.query(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder) VALUES ($1, 'Coast', '/nowhere', '/nowhere')`,
      [USER],
    );
    expect(await state()).toEqual({ photos: 1, albums: 1, trips: 1, otherModes: 1 });
    await setModes(["wildlife", "general"]);
    expect(await state()).toMatchObject({ photos: 1, otherModes: 0 });
  });
});
