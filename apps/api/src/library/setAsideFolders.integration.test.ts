// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// A folder ignored in Review hides its photos and its subfolders' photos, keeps later scans and
// retries from setting them aside again, matches on a drive mounted under another name, and comes back.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { itWildlife } from "../testSupport/testModes.js";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000238";
const VOLUME = "eeeeeeee-0000-4000-8000-0000000002f8";
const TOKEN = "lifer_test_set_aside_folders_238";
const SPECIES = "eeeeeeee-0000-4000-8000-0000000002e8";
const MOUNTED = "eeeeeeee-0000-4000-8000-0000000002f9";

describe.skipIf(!url)("ignored folders", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let cookieName: string;
  let routes: typeof import("./routes.js");
  let setAside: typeof import("./setAside.js");

  const call = (method: "GET" | "POST", route: string, payload?: unknown) =>
    app.inject({ method, url: route, payload: payload as object, cookies: { [cookieName]: TOKEN } });
  const at = (...parts: string[]) => path.join(dataDir, "Shoots", ...parts);
  const waiting = async () =>
    ((await call("GET", "/api/library/set-aside")).json().files as { path: string }[]).map((f) => f.path).sort();
  const rowFor = async (file: string) =>
    (await db.query(`SELECT 1 FROM set_aside_files WHERE user_id = $1 AND path = $2`, [USER, file])).rows.length;

  // Untagged, so a scan sets each aside; a shade apiece keeps their bytes apart.
  let shade = 0;
  async function photo(file: string) {
    mkdirSync(path.dirname(file), { recursive: true });
    shade += 20;
    await sharp({ create: { width: 48, height: 32, channels: 3, background: { r: shade, g: 90, b: 60 } } })
      .jpeg()
      .toFile(file);
  }

  async function walk() {
    expect(routes.startWatchedFolderScan(USER, at())).toBe(true);
    while (routes.folderImportProgress(USER).running) await new Promise((r) => setTimeout(r, 50));
  }

  async function cleanup() {
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(`DELETE FROM storage_volumes WHERE id = ANY($1::uuid[])`, [[VOLUME, MOUNTED]]);
  }

  beforeAll(async () => {
    // Real path: a chosen folder comes back realpath'd on a server.
    dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-ignored-folders-")));
    process.env.LIFER_LIBRARY_ROOTS = path.join(dataDir, "Shoots");
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = path.join(dataDir, "library");
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    routes = await import("./routes.js");
    setAside = await import("./setAside.js");
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'ignored-folders@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    await photo(at("Misc", "a.jpg"));
    await photo(at("Misc", "Sub", "b.jpg"));
    // A sibling whose name starts like the ignored folder's isn't in it.
    await photo(at("Misc copy", "c.jpg"));

    app = Fastify();
    await app.register(cookie);
    await app.register(routes.libraryRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (db) {
      await cleanup();
      await db.end();
    }
    const { closeExiftool } = await import("../uploads/exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  itWildlife(
    "lists the folders photos wait in, with their counts",
    async () => {
      await walk();
      expect((await call("GET", "/api/library/set-aside/folders")).json()).toEqual({
        folders: [
          { path: at("Misc"), count: 1 },
          { path: at("Misc copy"), count: 1 },
          { path: at("Misc", "Sub"), count: 1 },
        ].sort((a, b) => (a.path < b.path ? -1 : 1)),
        ignored: [],
      });
    },
    60_000,
  );

  itWildlife(
    "ignores a folder with its subfolders, and later scans and retries skip them",
    async () => {
      const res = await call("POST", "/api/library/set-aside/folders/ignore", { paths: [at("Misc")] });
      expect(res.json()).toEqual({ ignored: 2 });
      expect(await waiting()).toEqual([at("Misc copy", "c.jpg")]);
      const list = (await call("GET", "/api/library/set-aside")).json();
      expect(list.ignored).toBe(2);
      // Listed with the folder, not one by one.
      expect((await call("GET", "/api/library/set-aside?kind=ignored")).json().total).toBe(0);
      expect((await call("GET", "/api/library/set-aside/folders")).json().ignored).toEqual([
        { path: at("Misc"), count: 2 },
      ]);

      // A photo added to a subfolder later is never set aside, nor even read: the walk skips the folder.
      await photo(at("Misc", "Sub", "new.jpg"));
      const { ignoredFolderTest, listManagedFiles } = await import("./reimport.js");
      const ignored = await ignoredFolderTest(USER, null);
      expect((await listManagedFiles(at(), undefined, null, ignored)).jpegs).toEqual([at("Misc copy", "c.jpg")]);
      expect((await listManagedFiles(at("Misc", "Sub"), undefined, null, ignored)).jpegs).toEqual([]);
      await walk();
      expect(await rowFor(at("Misc", "Sub", "new.jpg"))).toBe(0);
      expect(await setAside.setAsideCount(USER)).toBe(1);

      // A matcher change doesn't try them again.
      await db.query(`UPDATE set_aside_files SET matcher_version = matcher_version - 1 WHERE user_id = $1`, [USER]);
      await setAside.retrySetAside();
      const stale = await db.query<{ path: string }>(
        `SELECT path FROM set_aside_files f WHERE user_id = $1 AND matcher_version < (SELECT max(matcher_version) FROM set_aside_files WHERE user_id = $1) ORDER BY path`,
        [USER],
      );
      expect(stale.rows.map((r) => r.path)).toEqual([at("Misc", "Sub", "b.jpg"), at("Misc", "a.jpg")].sort());
    },
    60_000,
  );

  itWildlife(
    "brings a folder back with Stop ignoring, and scans find its new photos again",
    async () => {
      expect((await call("POST", "/api/library/set-aside/folders/unignore", { paths: [at("Misc")] })).statusCode).toBe(
        200,
      );
      expect(await waiting()).toEqual(
        [at("Misc", "Sub", "b.jpg"), at("Misc", "a.jpg"), at("Misc copy", "c.jpg")].sort(),
      );
      await walk();
      expect(await rowFor(at("Misc", "Sub", "new.jpg"))).toBe(1);
    },
    60_000,
  );

  it("matches a drive mounted under another name by its drive-relative path", async () => {
    await db.query(
      `INSERT INTO storage_volumes (id, user_id, kind, label, platform_volume_id, last_known_mount_path)
       VALUES ($1, $2, 'drive', 'Cards', 'test-238', '/Volumes/New')`,
      [VOLUME, USER],
    );
    const add = (file: string, rel: string) =>
      db.query(
        `INSERT INTO set_aside_files (user_id, path, root, volume_id, volume_relative_path, content_hash, status,
           organize, foreign_folder, cull_option, matcher_version)
         VALUES ($1, $2, '/Volumes/Old', $3, $4, $2, 'unrecognized', false, true, 'ignore', 1)`,
        [USER, file, VOLUME, rel],
      );
    await add("/Volumes/Old/Birds/x.jpg", "/Birds/x.jpg");
    await add("/Volumes/New/Birds/y.jpg", "/Birds/y.jpg");
    await call("POST", "/api/library/set-aside/folders/ignore", { paths: ["/Volumes/Old/Birds"] });
    expect((await waiting()).filter((p) => p.startsWith("/Volumes"))).toEqual([]);
  });

  itWildlife(
    "imports a photo as the species picked even once its folder is ignored: a pick wins",
    async () => {
      await db.query(
        `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 923801, 'Testus ignoratus', 'Ignored Folder Finch', 'aves')`,
        [SPECIES],
      );
      const list = (await call("GET", "/api/library/set-aside")).json();
      const a = list.files.find((f: { path: string }) => f.path === at("Misc", "a.jpg"));
      await call("POST", "/api/library/set-aside/folders/ignore", { paths: [at("Misc")] });
      const res = await call("POST", "/api/library/set-aside/import", { ids: [a.id], speciesId: SPECIES });
      expect(res.json()).toEqual({ imported: 1, gone: 0 });
    },
    60_000,
  );

  it("skips a drive folder on a path scan once that drive is mounted under another name", async () => {
    // A root volume stands in for a drive that's connected now, at a new mount path.
    const mount = path.join(dataDir, "NewMount");
    mkdirSync(path.join(mount, "Birds"), { recursive: true });
    await db.query(
      `INSERT INTO storage_volumes (id, kind, label, root_path, last_known_mount_path) VALUES ($1, 'root', 'Cards', $2, $2)`,
      [MOUNTED, mount],
    );
    await db.query(
      `INSERT INTO ignored_library_folders (user_id, path, volume_id, volume_relative_path)
       VALUES ($1, '/Volumes/OldName/Birds', $2, '/Birds')`,
      [USER, MOUNTED],
    );
    const { ignoredFolderTest } = await import("./reimport.js");
    const ignored = await ignoredFolderTest(USER, null);
    expect(ignored(path.join(mount, "Birds", "Day 1"))).toBe(true);
    expect(ignored(path.join(mount, "Fish"))).toBe(false);
  });

  itWildlife(
    "reads a folder the user chose even inside an ignored folder, still skipping ignored ones in it",
    async () => {
      await photo(at("Misc", "chosen.jpg"));
      await photo(at("Misc", "Sub", "deep.jpg"));
      await call("POST", "/api/library/set-aside/folders/ignore", { paths: [at(), at("Misc", "Sub")] });
      expect((await call("POST", "/api/library/reimport", { path: at("Misc") })).statusCode).toBe(200);
      while (routes.folderImportProgress(USER).running) await new Promise((r) => setTimeout(r, 50));
      expect(await rowFor(at("Misc", "chosen.jpg"))).toBe(1);
      expect(await rowFor(at("Misc", "Sub", "deep.jpg"))).toBe(0);
      // Review lists it; the chosen folder's sibling stays ignored in the parent's place.
      const shown = await waiting();
      expect(shown).toContain(at("Misc", "chosen.jpg"));
      expect(shown).not.toContain(at("Misc copy", "c.jpg"));
    },
    60_000,
  );

  it("refuses to ignore the library or a folder holding it, but not one inside it", async () => {
    for (const p of [dataDir, path.join(dataDir, "library")]) {
      const res = await call("POST", "/api/library/set-aside/folders/ignore", { paths: [p] });
      expect([res.statusCode, res.json()]).toEqual([400, { error: "Lifer's library folders can't be ignored." }]);
    }
    // A Review backlog dropped inside the library can still be ignored.
    const inside = path.join(dataDir, "library", "Kenya 2019");
    expect((await call("POST", "/api/library/set-aside/folders/ignore", { paths: [inside] })).statusCode).toBe(200);
    const rules = await db.query(`SELECT path FROM ignored_library_folders WHERE user_id = $1`, [USER]);
    expect(rules.rows.map((r) => r.path)).toContain(inside);
    expect(rules.rows.map((r) => r.path)).not.toContain(dataDir);
    await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path = $2`, [USER, inside]);
  });

  it("keeps an ignore holding a folder a scan reads unless the user started that scan", async () => {
    // A rescan Lifer starts itself (as a queued or resumed scan is) never chooses for the user.
    // A rule from before Review refused folders holding the library.
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2)`, [USER, dataDir]);
    expect(routes.startLibraryRescan(USER)).toBe(true);
    while (routes.folderImportProgress(USER).running) await new Promise((r) => setTimeout(r, 50));
    const rules = await db.query(`SELECT path FROM ignored_library_folders WHERE user_id = $1`, [USER]);
    expect(rules.rows.map((r) => r.path)).toContain(dataDir);
  }, 60_000);

  it("never keeps out the chosen folder when the disk spells it in another case", async (ctx) => {
    const { chooseFolder } = setAside;
    const { folderKey } = await import("./reimport.js");
    const base = path.join(dataDir, "Case");
    mkdirSync(path.join(base, "kenya", "Day1"), { recursive: true });
    // Only a disk that ignores letter case (macOS, Windows) can have Kenya/Day1 be kenya/Day1.
    if (!existsSync(path.join(base, "Kenya"))) return ctx.skip();
    mkdirSync(path.join(base, "Other"), { recursive: true });
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2)`, [USER, base]);
    const { removed, added } = await chooseFolder(USER, path.join(base, "Kenya", "Day1"));
    expect(removed.map((r) => r.path)).toContain(base);
    expect(added.map(folderKey)).toContain(folderKey(path.join(base, "Other")));
    expect(added.map(folderKey)).not.toContain(folderKey(path.join(base, "kenya")));
  });

  it("lifts an ignore that holds the chosen folder only through its re-mounted drive, keeping that drive", async () => {
    const mount = path.join(dataDir, "NewMount");
    mkdirSync(path.join(mount, "Trips", "Kenya"), { recursive: true });
    mkdirSync(path.join(mount, "Trips", "Peru"), { recursive: true });
    await db.query(
      `INSERT INTO ignored_library_folders (user_id, path, volume_id, volume_relative_path)
       VALUES ($1, '/Volumes/Gone/Trips', $2, '/Trips')`,
      [USER, MOUNTED],
    );
    const { removed, added } = await setAside.chooseFolder(USER, path.join(mount, "Trips", "Kenya"));
    expect(removed.map((r) => r.path)).toContain("/Volumes/Gone/Trips");
    expect(added).toContain(path.join(mount, "Trips", "Peru"));
    const peru = await db.query(
      `SELECT volume_id, volume_relative_path FROM ignored_library_folders WHERE user_id = $1 AND path = $2`,
      [USER, path.join(mount, "Trips", "Peru")],
    );
    expect(peru.rows).toEqual([{ volume_id: MOUNTED, volume_relative_path: "/Trips/Peru" }]);
  });

  it("puts back exactly what choosing a folder changed when its scan doesn't start", async () => {
    const base = path.join(dataDir, "Unstarted");
    mkdirSync(path.join(base, "A"), { recursive: true });
    mkdirSync(path.join(base, "B"), { recursive: true });
    await db.query(
      `INSERT INTO ignored_library_folders (user_id, path, volume_id, volume_relative_path) VALUES ($1, $2, $3, '/Unstarted')`,
      [USER, base, MOUNTED],
    );
    const rulesUnder = async () =>
      (
        await db.query(
          `SELECT path, volume_id, volume_relative_path FROM ignored_library_folders WHERE user_id = $1 AND path LIKE $2 ORDER BY path`,
          [USER, `${base}%`],
        )
      ).rows;
    const before = await rulesUnder();
    const chosen = await setAside.chooseFolder(USER, path.join(base, "A"));
    expect(chosen.added).toEqual([path.join(base, "B")]);
    await setAside.unchooseFolders(USER, [chosen]);
    expect(await rulesUnder()).toEqual(before);
  });

  it("puts back the holding rule when the scan of two chosen folders beside each other doesn't start", async () => {
    const base = path.join(dataDir, "Unstarted2");
    mkdirSync(path.join(base, "A"), { recursive: true });
    mkdirSync(path.join(base, "B"), { recursive: true });
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2)`, [USER, base]);
    const chosen = [
      await setAside.chooseFolder(USER, path.join(base, "A")),
      await setAside.chooseFolder(USER, path.join(base, "B")),
    ];
    await setAside.unchooseFolders(USER, chosen);
    const rules = await db.query(`SELECT path FROM ignored_library_folders WHERE user_id = $1 AND path LIKE $2`, [
      USER,
      `${base}%`,
    ]);
    expect(rules.rows.map((r) => r.path)).toEqual([base]);
    await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path = $2`, [USER, base]);
  });

  it("keeps an ignore whole when a folder on the way down to the chosen one can't be read", async () => {
    const gone = path.join(dataDir, "Unplugged");
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2)`, [USER, gone]);
    expect(await setAside.chooseFolder(USER, path.join(gone, "Trip"))).toEqual({
      removed: [],
      added: [],
      unreadable: true,
    });
    const rules = await db.query(`SELECT 1 FROM ignored_library_folders WHERE user_id = $1 AND path = $2`, [
      USER,
      gone,
    ]);
    expect(rules.rows).toHaveLength(1);
    await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path = $2`, [USER, gone]);
  });

  it("refuses to ignore a folder holding an install root's Lifer Originals", async () => {
    const root = path.join(dataDir, "Roots", "Nas");
    await db.query(
      `INSERT INTO storage_volumes (id, kind, label, root_path, last_known_mount_path) VALUES ($1, 'root', 'Nas', $2, $2)
       ON CONFLICT (id) DO UPDATE SET root_path = $2, last_known_mount_path = $2`,
      [MOUNTED, root],
    );
    const res = await call("POST", "/api/library/set-aside/folders/ignore", { paths: [path.join(dataDir, "Roots")] });
    expect(res.statusCode).toBe(400);
  });

  it("refuses a rescan of a folder inside an ignored one it can't list, changing nothing", async () => {
    const locked = at("Locked");
    mkdirSync(path.join(locked, "Birds"), { recursive: true });
    mkdirSync(path.join(locked, "Owls"), { recursive: true });
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2)`, [USER, locked]);
    // Can be passed through but not listed, as a share without read access.
    chmodSync(locked, 0o111);
    try {
      const res = await call("POST", "/api/library/reimport", { path: path.join(locked, "Birds") });
      expect([res.statusCode, res.json()]).toEqual([
        409,
        { error: "Birds is inside an ignored folder Lifer can't read.", code: "ignored_folder_unreadable" },
      ]);
      const rules = await db.query(`SELECT path FROM ignored_library_folders WHERE user_id = $1 AND path LIKE $2`, [
        USER,
        `${locked}%`,
      ]);
      expect(rules.rows.map((r) => r.path)).toEqual([locked]);
    } finally {
      chmodSync(locked, 0o755);
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path = $2`, [USER, locked]);
    }
  });

  it("keeping a folder's structure at setup chooses it out of an ignored one, or refuses one it can't read", async () => {
    const setup = at("Setup");
    const locked = at("SetupLocked");
    mkdirSync(path.join(setup, "Keep"), { recursive: true });
    mkdirSync(path.join(setup, "Other"), { recursive: true });
    mkdirSync(path.join(locked, "Keep"), { recursive: true });
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2), ($1, $3)`, [
      USER,
      setup,
      locked,
    ]);
    const rules = async () =>
      (
        await db.query(`SELECT path FROM ignored_library_folders WHERE user_id = $1 AND path LIKE $2 ORDER BY path`, [
          USER,
          `${at("Setup")}%`,
        ])
      ).rows.map((r) => r.path);
    chmodSync(locked, 0o111);
    try {
      const refused = await call("POST", "/api/library/import-in-place", { folders: [path.join(locked, "Keep")] });
      expect([refused.statusCode, refused.json().code]).toEqual([409, "ignored_folder_unreadable"]);
      expect(
        (await call("POST", "/api/library/import-in-place", { folders: [path.join(setup, "Keep")] })).statusCode,
      ).toBe(200);
      expect(await rules()).toEqual([path.join(setup, "Other"), locked]);
    } finally {
      chmodSync(locked, 0o755);
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path LIKE $2`, [
        USER,
        `${at("Setup")}%`,
      ]);
      await db.query(`DELETE FROM in_place_imports WHERE user_id = $1`, [USER]);
      while (routes.folderImportProgress(USER).running) await new Promise((r) => setTimeout(r, 50));
    }
  }, 60_000);

  it("matches an ignored folder in any letter case", async () => {
    const { ignoredFolderTest } = await import("./reimport.js");
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, '/Volumes/Cards/DCIM')`, [USER]);
    const ignored = await ignoredFolderTest(USER, null);
    expect(ignored("/volumes/cards/dcim/100CANON")).toBe(true);
    expect(ignored("/Volumes/Cards/DCIM2")).toBe(false);
  });
});
