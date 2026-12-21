// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Trip folders written straight to the database (as sync and records restore do) skip the
// create-time check, so the routes that use them must refuse ones outside the roots.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const OWNER = "eeeeeeee-0000-4000-8000-000000000643";
const TOKEN = "lifer_test_synced_trip_folders_643";

describe.skipIf(!url)("trip jobs on folders outside the allowed roots", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let tmp: string;
  let data: string;
  let outside: string;
  let cookieName: string;

  const call = (method: "GET" | "POST", route: string, payload?: unknown) =>
    app.inject({ method, url: route, payload: payload as object, cookies: { [cookieName]: TOKEN } });

  async function tripAt(sourceFolder: string, destinationFolder: string): Promise<string> {
    const res = await db.query<{ id: string }>(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder) VALUES ($1, 'Synced', $2, $3) RETURNING id`,
      [OWNER, sourceFolder, destinationFolder],
    );
    return res.rows[0].id;
  }

  async function cleanup() {
    await db.query(`DELETE FROM trips WHERE user_id = $1`, [OWNER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [OWNER]);
  }

  beforeAll(async () => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-synced-trip-")));
    data = path.join(tmp, "data");
    outside = path.join(tmp, "outside");
    mkdirSync(path.join(data, "Trip"), { recursive: true });
    mkdirSync(outside);
    writeFileSync(path.join(outside, "a.jpg"), "not really a jpeg");

    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = data;
    process.env.APP_DATA_DIR = path.join(tmp, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    delete process.env.LIFER_LIBRARY_ROOTS;
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { tripsRoutes } = await import("./routes.js");

    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'synced-trip@test', 'x')`, [OWNER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      OWNER,
    ]);

    app = Fastify();
    await app.register(cookie);
    await app.register(tripsRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await cleanup();
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(tmp, { recursive: true, force: true });
  });

  const importBody = { files: [{ relativePath: "a.jpg", speciesId: "00000000-0000-4000-8000-000000000000" }] };

  it("refuses scan, import, inspect and preview when the source folder is outside", async () => {
    const id = await tripAt(outside, path.join(data, "Trip"));
    for (const [method, route, body] of [
      ["POST", `/api/trips/${id}/scan`, undefined],
      ["POST", `/api/trips/${id}/import`, importBody],
      ["POST", `/api/trips/${id}/inspect`, { relativePath: "a.jpg" }],
      ["POST", `/api/trips/${id}/move-files/check`, { folder: path.join(data, "Moved") }],
      ["POST", `/api/trips/${id}/move-files`, { folder: path.join(data, "Moved") }],
      ["POST", `/api/trips/${id}/relink`, { folder: data }],
      ["GET", `/api/trips/${id}/scan-preview?file=a.jpg`, undefined],
    ] as const) {
      const res = await call(method, route, body);
      expect([route, res.statusCode]).toEqual([route, 403]);
    }
  });

  it("refuses scan, import, moving and relinking when the destination folder is outside", async () => {
    const id = await tripAt(path.join(data, "Trip"), path.join(outside, "Out"));
    for (const [route, body] of [
      [`/api/trips/${id}/scan`, undefined],
      [`/api/trips/${id}/import`, importBody],
      [`/api/trips/${id}/move-files/check`, { folder: path.join(data, "Moved") }],
      [`/api/trips/${id}/move-files`, { folder: path.join(data, "Moved") }],
      [`/api/trips/${id}/relink`, { folder: data }],
    ] as const) {
      const res = await call("POST", route, body);
      expect([route, res.statusCode]).toEqual([route, 403]);
    }
  });

  it("refuses a found trip folder when the trip's own folder is outside", async () => {
    const id = await tripAt(outside, outside);
    await db.query(
      `INSERT INTO trip_folder_proposals (trip_id, user_id, folder, found, total) VALUES ($1, $2, $3, 1, 1)`,
      [id, OWNER, data],
    );
    const { useTripFolder } = await import("../movedPhotos/relink.js");
    await expect(useTripFolder(OWNER, id)).rejects.toMatchObject({ statusCode: 403 });
  });
});
