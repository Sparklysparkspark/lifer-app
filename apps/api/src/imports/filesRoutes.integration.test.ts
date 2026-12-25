// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Files a connected app sends by path, imported where they are.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const desktop = vi.hoisted(() => ({ on: true }));
vi.mock("@lifer/core/config.js", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return Object.defineProperty({ ...real }, "SINGLE_USER_MODE", { get: () => desktop.on });
});

const url = process.env.TEST_DATABASE_URL;
const PLUGIN = "com.example.files-import";
const HOST = { host: "127.0.0.1:4310", "x-lifer-client": "1" };
const CATALOG = "/Volumes/Archive A/Family Trips.lrcat";

describe.skipIf(!url)("file imports for connected apps", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let outside: string;
  let userId: string;
  let key: string;
  let modesBefore: string[];
  let ids: string[] = [];

  const post = (payload: object) =>
    app.inject({ method: "POST", url: "/api/imports/v1/files", payload, headers: { ...HOST, "x-api-key": key } });
  type Status = {
    running: boolean;
    imported?: number;
    alreadyHad?: number;
    files?: { path: string; captureId: string }[];
    inBoth?: { path: string; captureId: string }[];
  };
  const ended = async (id: string): Promise<Status> => {
    const get = async () =>
      (
        await app.inject({ method: "GET", url: `/api/imports/v1/jobs/${id}`, headers: { ...HOST, "x-api-key": key } })
      ).json() as Status;
    let status = await get();
    for (let i = 0; i < 1200 && status.running; i++) {
      await new Promise((r) => setTimeout(r, 50));
      status = await get();
    }
    return status;
  };
  const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-files-import-"));
    outside = mkdtempSync(path.join(tmpdir(), "lifer-files-outside-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_LAUNCH_TOKEN = "files-import-test-launch-token";
    db = new pg.Pool({ connectionString: url });
    const { getOrCreateLocalUser } = await import("../auth/session.js");
    userId = (await getOrCreateLocalUser()).id;
    const { issuePluginKey } = await import("../plugins/pairing.js");
    key = await issuePluginKey(userId, PLUGIN, "Files App", ["imports.write"]);
    modesBefore = (await db.query<{ modes: string[] }>(`SELECT modes FROM users WHERE id = $1`, [userId])).rows[0]
      .modes;
    // General files every photo without species matching, so each one imports.
    await db.query(`UPDATE users SET modes = '{general}' WHERE id = $1`, [userId]);
    (await import("../lib/modes.js")).forgetModes();
    const { installSchemas } = await import("../lib/schema.js");
    const { apiRoutes } = await import("../apiRoutes.js");
    const { desktopRequestGate } = await import("../auth/desktopGate.js");
    app = Fastify();
    installSchemas(app);
    await app.register(cookie);
    app.addHook("onRequest", desktopRequestGate(4310));
    await app.register(apiRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [userId, modesBefore]);
      await db.query(`DELETE FROM lightroom_catalogs WHERE user_id = $1 AND path = $2`, [userId, CATALOG]);
      await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE id = ANY($1)`, [ids]);
      await db.query(`DELETE FROM originals WHERE capture_id = ANY($1)`, [ids]);
      await db.query(`DELETE FROM captures_all WHERE id = ANY($1)`, [ids]);
      await db.query(`DELETE FROM api_keys WHERE plugin_id = $1`, [PLUGIN]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it("refuses relative paths, missing files and personal folders", async () => {
    expect((await post({ paths: ["relative/a.jpg"], mode: "in-place" })).statusCode).toBe(400);
    expect((await post({ paths: [path.join(outside, "none.jpg")], mode: "in-place" })).statusCode).toBe(400);
    expect((await post({ paths: [path.join(outside, "none.jpg")], mode: "copy" })).statusCode).toBe(400);
    const res = await post({ paths: [path.join(os.homedir(), "Downloads", "a.jpg")], mode: "in-place" });
    expect([res.statusCode, res.json()]).toEqual([
      400,
      { error: "Lifer doesn't import your whole Downloads folder. Choose a folder with just the photos." },
    ]);
  });

  it("answers 400 on a server", async () => {
    desktop.on = false;
    try {
      const res = await post({ paths: [path.join(outside, "none.jpg")], mode: "in-place" });
      expect([res.statusCode, res.json()]).toEqual([
        400,
        { error: "Sending files in place is for the Lifer desktop app." },
      ]);
    } finally {
      desktop.on = true;
    }
  });

  it("imports 50 files where they are, copies none, adds nothing on a second send, and links the catalogue", async () => {
    const files: string[] = [];
    for (let i = 0; i < 50; i++) {
      const dir = path.join(outside, "2024 Pictures", `Day ${i % 3}`);
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `IMG_${1000 + i}.jpg`);
      await sharp({ create: { width: 32, height: 24, channels: 3, background: { r: i * 5, g: 255 - i * 5, b: 40 } } })
        .jpeg()
        .toFile(file);
      files.push(file);
    }
    const before = new Map(files.map((f) => [f, { ino: statSync(f).ino, sha: sha(f) }]));

    const res = await post({ paths: files, mode: "in-place" });
    expect(res.statusCode, res.body).toBe(202);
    expect(res.json()).toMatchObject({ mode: "in-place", inBoth: [] });
    const status = await ended(res.json().id);
    expect(status).toMatchObject({ running: false, imported: 50 });
    expect(status.files!.map((f) => f.path).sort()).toEqual([...files].sort());
    ids = status.files!.map((f) => f.captureId);
    const refs = await db.query<{ ref: string; managed: boolean }>(
      `SELECT ref, managed FROM originals WHERE capture_id = ANY($1)`,
      [ids],
    );
    expect(refs.rows.map((r) => r.ref).sort()).toEqual([...files].sort());
    expect(refs.rows.every((r) => !r.managed)).toBe(true);
    for (const f of files) expect({ ino: statSync(f).ino, sha: sha(f) }).toEqual(before.get(f));

    await db.query(`INSERT INTO lightroom_catalogs (user_id, catalog_uuid, path) VALUES ($1, 'files-test-cat', $2)`, [
      userId,
      CATALOG,
    ]);
    const again = await post({ paths: files, mode: "in-place", catalog: CATALOG, uuids: { [files[0]]: "LR-1" } });
    expect(again.statusCode, again.body).toBe(202);
    expect(await ended(again.json().id)).toMatchObject({ running: false, imported: 0, alreadyHad: 50 });
    expect((await db.query(`SELECT 1 FROM originals WHERE capture_id = ANY($1)`, [ids])).rowCount).toBe(50);
    let linked: unknown[] = [];
    for (let i = 0; i < 100 && linked.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
      linked = (
        await db.query(
          `SELECT image_uuid, path FROM lightroom_photos WHERE user_id = $1 AND catalog_uuid = 'files-test-cat'`,
          [userId],
        )
      ).rows;
    }
    expect(linked).toEqual([{ image_uuid: "LR-1", path: files[0] }]);
  }, 180_000);

  it("leaves out a file Lifer holds a copy of elsewhere and offers it for the relink, checked in the job", async () => {
    const held = await db.query<{ ref: string; capture_id: string }>(
      `SELECT ref, capture_id FROM originals WHERE capture_id = ANY($1) LIMIT 1`,
      [ids],
    );
    const copyDir = path.join(outside, "Lightroom copy");
    mkdirSync(copyDir, { recursive: true });
    const copy = path.join(copyDir, path.basename(held.rows[0].ref));
    copyFileSync(held.rows[0].ref, copy);
    const res = await post({ paths: [copy], mode: "in-place" });
    expect([res.statusCode, res.json()]).toEqual([202, { id: expect.any(String), mode: "in-place", inBoth: [] }]);
    expect(await ended(res.json().id)).toMatchObject({
      running: false,
      imported: 0,
      inBoth: [{ path: copy, captureId: held.rows[0].capture_id }],
      files: [],
    });
  });
});
