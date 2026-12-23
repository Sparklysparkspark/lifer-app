// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Adding a watched folder: the same folder, one inside a watched folder or inside the library is
// not added twice, and a parent of watched folders replaces them only when asked to merge.
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const LAUNCH = "watched-folders-test-launch-token";

describe.skipIf(!url)("watched folder routes", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let root = "";
  let parent = "";
  let child = "";
  let library = "";

  const call = (method: "GET" | "POST", route: string, payload?: object) =>
    app.inject({
      method,
      url: `/api${route}`,
      payload,
      headers: { "x-lifer-client": "1", "x-lifer-launch-token": LAUNCH },
    });
  const watched = async () =>
    ((await call("GET", "/library/watched-folders")).json().folders as Array<{ path: string }>).map((f) => f.path);

  beforeAll(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "lifer-watched-")));
    parent = path.join(root, "cards");
    child = path.join(parent, "2026");
    library = path.join(root, "library");
    await mkdir(child, { recursive: true });
    await mkdir(path.join(library, "inside"), { recursive: true });
    process.env.DATABASE_URL = url;
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_LAUNCH_TOKEN = LAUNCH;
    // The library folder is a scratch one, never the user's.
    process.env.DATA_DIR = library;
    process.env.APP_DATA_DIR = path.join(root, "app-data");
    db = new pg.Pool({ connectionString: url });
    const { installSchemas } = await import("../lib/schema.js");
    const { watchedFoldersRoutes } = await import("./watchedFoldersRoutes.js");
    app = Fastify();
    installSchemas(app);
    await app.register(cookie);
    await app.register(watchedFoldersRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  beforeEach(() => db.query(`DELETE FROM install_settings WHERE key = 'watched_folders'`));

  afterAll(async () => {
    await app?.close();
    await db?.query(`DELETE FROM install_settings WHERE key = 'watched_folders'`);
    await db?.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    await rm(root, { recursive: true, force: true });
  });

  it("watching a folder inside an ignored one chooses it, and refuses one whose ignored folder can't be read", async () => {
    const { getOrCreateLocalUser } = await import("../auth/session.js");
    const { id: user } = await getOrCreateLocalUser();
    const rules = async () =>
      (
        await db.query(`SELECT path FROM ignored_library_folders WHERE user_id = $1 AND path LIKE $2 ORDER BY path`, [
          user,
          `${root}%`,
        ])
      ).rows.map((r) => r.path);
    const photos = path.join(root, "photos");
    const locked = path.join(root, "locked");
    await mkdir(path.join(photos, "Incoming"), { recursive: true });
    await mkdir(path.join(photos, "Old"), { recursive: true });
    await mkdir(path.join(locked, "Incoming"), { recursive: true });
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2), ($1, $3)`, [
      user,
      photos,
      locked,
    ]);
    // Can be passed through but not listed, as a share without read access.
    await chmod(locked, 0o111);
    try {
      expect((await call("POST", "/library/watched-folders", { path: path.join(photos, "Incoming") })).json()).toEqual({
        added: true,
        coveredBy: null,
        contains: [],
      });
      expect(await rules()).toEqual([locked, path.join(photos, "Old")]);
      // A folder an existing watch already covers is still chosen out of the ignore inside that watch.
      const phone = path.join(photos, "Incoming", "Phone");
      await mkdir(path.join(phone, "Birds"), { recursive: true });
      await mkdir(path.join(phone, "Junk"), { recursive: true });
      await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2)`, [user, phone]);
      const { listWatchedFolders, saveWatchedFolders } = await import("./watchedFolders.js");
      await saveWatchedFolders((await listWatchedFolders()).map((f) => ({ ...f, signature: "last look" })));
      expect((await call("POST", "/library/watched-folders", { path: path.join(phone, "Birds") })).json()).toEqual({
        added: false,
        coveredBy: path.join(photos, "Incoming"),
        contains: [],
      });
      expect(await rules()).toEqual([locked, path.join(phone, "Junk"), path.join(photos, "Old")]);
      // Its files didn't change, so the covering watch must forget its last look to scan Birds.
      expect((await listWatchedFolders()).map((f) => f.signature)).toEqual([null]);
      const res = await call("POST", "/library/watched-folders", { path: path.join(locked, "Incoming") });
      expect([res.statusCode, res.json()]).toEqual([
        409,
        { error: "Incoming is inside an ignored folder Lifer can't read.", code: "ignored_folder_unreadable" },
      ]);
      expect(await watched()).toEqual([path.join(photos, "Incoming")]);
    } finally {
      await chmod(locked, 0o755);
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path LIKE $2`, [user, `${root}%`]);
    }
  });

  it("says a folder is already covered instead of adding it twice", async () => {
    expect((await call("POST", "/library/watched-folders", { path: parent })).json()).toEqual({
      added: true,
      coveredBy: null,
      contains: [],
    });
    for (const p of [parent, child]) {
      expect((await call("POST", "/library/watched-folders", { path: p })).json()).toEqual({
        added: false,
        coveredBy: parent,
        contains: [],
      });
    }
    expect(await watched()).toEqual([parent]);
  });

  it("won't watch a folder inside the library", async () => {
    const res = (await call("POST", "/library/watched-folders", { path: path.join(library, "inside") })).json();
    expect(res).toMatchObject({ added: false, coveredBy: library });
    expect(await watched()).toEqual([]);
  });

  it("replaces watched folders inside a new parent only when asked to merge", async () => {
    await call("POST", "/library/watched-folders", { path: child });
    expect((await call("POST", "/library/watched-folders", { path: parent })).json()).toEqual({
      added: false,
      coveredBy: null,
      contains: [child],
    });
    expect(await watched()).toEqual([child]);
    expect((await call("POST", "/library/watched-folders", { path: parent, merge: true })).json()).toEqual({
      added: true,
      coveredBy: null,
      contains: [child],
    });
    expect(await watched()).toEqual([parent]);
  });
});
