// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Reads fixture catalogues built here with the tables and columns Lightroom Classic 12 and 13 share.
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000921";
const SPECIES = "eeeeeeee-0000-4000-8000-000000000922";
const TOKEN = "lifer_test_lrcat_scope_921";

// Desktop mode signs the app's own local user in; this test's user stands in for it.
vi.mock("../../auth/session.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireAuth: async (request: { user?: unknown }) => {
    request.user = { id: USER, email: "lrcat@test" };
  },
}));

// The folder import itself is the library's; here it reports pending a set number of times.
// Runs once before the next catalogue read's copy check, so a test can land a save mid-check.
const checking = vi.hoisted(() => ({ before: null as null | (() => Promise<unknown>) }));
vi.mock("./inBoth.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./inBoth.js")>();
  return {
    ...real,
    checkCopies: async (...args: Parameters<typeof real.checkCopies>) => {
      const hook = checking.before;
      checking.before = null;
      await hook?.();
      return real.checkCopies(...args);
    },
  };
});
const inPlace = vi.hoisted(() => ({ pending: 0, queued: [] as string[][], files: {} as Record<string, string[]> }));
vi.mock("../../library/routes.js", () => ({
  queueInPlace: async (_userId: string, folders: string[], files: Record<string, string[]> = {}) => {
    inPlace.queued.push(folders);
    inPlace.files = files;
  },
  inPlacePending: async () => inPlace.pending-- > 0,
}));

// Two years of folders beside the pond, and a People collection; Pond also holds a bird photo.
const MORE = `
  INSERT INTO AgLibraryFolder VALUES (2, '', 1), (3, '2025/Animals/', 1), (4, '2025/Animals/birds/', 1), (5, '2025/people/', 1);
  INSERT INTO AgLibraryFile VALUES (5, 'A1', 'CR3', 3), (6, 'B1', 'CR3', 4), (7, 'P1', 'CR3', 5);
  INSERT INTO Adobe_images VALUES
    (5, 4, 0, NULL, '2025-01-01T10:00:00', 5, NULL),
    (6, 4, 0, NULL, '2025-01-02T10:00:00', 6, NULL),
    (7, 4, 0, NULL, '2025-01-03T10:00:00', 7, NULL);
  INSERT INTO AgLibraryCollection VALUES (5, 'People', NULL, 'com.adobe.ag.library.collection');
  INSERT INTO AgLibraryCollectionImage VALUES (4, 2, 6), (5, 5, 7);
`;

const SCHEMA = `
  CREATE TABLE AgLibraryRootFolder (id_local INTEGER PRIMARY KEY, absolutePath TEXT, name TEXT);
  CREATE TABLE AgLibraryFolder (id_local INTEGER PRIMARY KEY, pathFromRoot TEXT, rootFolder INTEGER);
  CREATE TABLE AgLibraryFile (id_local INTEGER PRIMARY KEY, baseName TEXT, extension TEXT, folder INTEGER);
  CREATE TABLE Adobe_images (id_local INTEGER PRIMARY KEY, rating REAL, pick REAL, colorLabels TEXT,
    captureTime TEXT, rootFile INTEGER, masterImage INTEGER);
  CREATE TABLE AgHarvestedExifMetadata (id_local INTEGER PRIMARY KEY, image INTEGER, gpsLatitude REAL, gpsLongitude REAL);
  CREATE TABLE AgLibraryIPTC (id_local INTEGER PRIMARY KEY, image INTEGER, caption TEXT);
  CREATE TABLE AgLibraryKeyword (id_local INTEGER PRIMARY KEY, name TEXT, parent INTEGER);
  CREATE TABLE AgLibraryKeywordImage (id_local INTEGER PRIMARY KEY, image INTEGER, tag INTEGER);
  CREATE TABLE AgLibraryCollection (id_local INTEGER PRIMARY KEY, name TEXT, parent INTEGER, creationId TEXT);
  CREATE TABLE AgLibraryCollectionContent (id_local INTEGER PRIMARY KEY, collection INTEGER, content TEXT, owningModule TEXT);
  CREATE TABLE AgLibraryCollectionImage (id_local INTEGER PRIMARY KEY, collection INTEGER, image INTEGER);
`;

// 2026-01-01T00:00:00Z in Lightroom's seconds from 2001.
const TOUCHED_2026 = 788_918_400;

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

describe.skipIf(!url)("readCatalog", () => {
  let db: pg.Pool;
  let dir: string;
  let readCatalog: typeof import("./catalog.js").readCatalog;
  let saveMovedFolder: typeof import("./catalog.js").saveMovedFolder;
  let fitMovedFolder: typeof import("./catalog.js").fitMovedFolder;
  let readCatalogTree: typeof import("./catalog.js").readCatalogTree;
  let app: FastifyInstance;
  let capture1: string;
  let capture2: string;

  function build(file: string, extra?: (lr: DatabaseSync) => void, ids = true) {
    const lr = new DatabaseSync(file);
    lr.exec(SCHEMA);
    lr.exec(`
      INSERT INTO AgLibraryRootFolder VALUES (1, '/photos/', 'photos');
      INSERT INTO AgLibraryFolder VALUES (1, '2024/pond/', 1);
      INSERT INTO AgLibraryFile VALUES (1, 'IMG_0001', 'CR3', 1), (2, 'IMG_0002', 'CR3', 1), (3, 'IMG_0003', 'CR3', 1), (4, 'IMG_0004', 'CR3', 1);
      INSERT INTO Adobe_images VALUES
        (1, 5, 1, 'Red', '2024-05-01T10:20:30', 1, NULL),
        (2, 0, -1, '', '2024-05-01T10:21:00', 2, NULL),
        (3, NULL, 0, NULL, '2024-05-02T09:00:00', 3, NULL),
        (4, 3, 0, NULL, '2024-05-03T09:00:00', 1, 1);
      INSERT INTO AgHarvestedExifMetadata VALUES (1, 1, 49.1, -123.1);
      INSERT INTO AgLibraryIPTC VALUES (1, 1, 'Great blue heron at dawn');
      INSERT INTO AgLibraryKeyword VALUES (1, 'Birds', NULL), (2, 'Herons', 1), (3, 'Great Blue Heron', 2);
      INSERT INTO AgLibraryKeywordImage VALUES (1, 1, 3), (2, 2, 1);
      INSERT INTO AgLibraryCollection VALUES
        (1, 'Trips', NULL, 'com.adobe.ag.library.group'),
        (2, 'Pond', 1, 'com.adobe.ag.library.collection'),
        (3, 'Good ones', 1, 'com.adobe.ag.library.smart_collection'),
        (4, 'Any camera', NULL, 'com.adobe.ag.library.smart_collection');
      INSERT INTO AgLibraryCollectionContent VALUES
        (1, 3, 's = { combine = "intersect", rules = { { criteria = "rating", operation = ">=", value = 4 } } }', 'ag.library.smart_collection'),
        (2, 4, 's = { combine = "intersect", rules = { { criteria = "camera", operation = "any", value = "R5" } } }', 'ag.library.smart_collection');
      INSERT INTO AgLibraryCollectionImage VALUES (1, 2, 1), (2, 2, 2), (3, 2, 3);
    `);
    extra?.(lr);
    if (!ids) return lr.close();
    // Lightroom's own ids and touch times, added last so the fixtures' positional inserts stay short.
    lr.exec(`
      ALTER TABLE Adobe_images ADD COLUMN id_global TEXT;
      ALTER TABLE Adobe_images ADD COLUMN touchTime REAL;
      UPDATE Adobe_images SET id_global = 'IMG-' || id_local, touchTime = ${TOUCHED_2026} + id_local;
      ALTER TABLE AgLibraryKeyword ADD COLUMN id_global TEXT;
      UPDATE AgLibraryKeyword SET id_global = 'KW-' || id_local;
      CREATE TABLE Adobe_variablesTable (id_local INTEGER PRIMARY KEY, id_global TEXT, name TEXT, value TEXT);
      INSERT INTO Adobe_variablesTable (name, value) VALUES ('Adobe_DBID', 'CAT-${path.basename(file)}');
    `);
    lr.close();
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.SINGLE_USER_MODE = "1";
    dir = mkdtempSync(path.join(tmpdir(), "lifer-lrcat-test-"));
    // Its own undo files, apart from any other test run's.
    process.env.APP_DATA_DIR = dir;
    db = new pg.Pool({ connectionString: url });
    ({ readCatalog, readCatalogTree, saveMovedFolder, fitMovedFolder } = await import("./catalog.js"));
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM install_settings WHERE key LIKE $1`, [`lightroom_scope:${USER}:%`]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'lrcat@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, 915921, 'Lrcatia alba', 'Cat Heron', 'aves')`,
      [SPECIES],
    );
    const insert = async (fp: string, ref: string, takenAt: string, rating: number | null) => {
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at, quality_rating) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [USER, SPECIES, fp, takenAt, rating],
      );
      await db.query(
        `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
         VALUES ($1, $2, 'raw', 'path', $3, false, $3, 1)`,
        [USER, c.rows[0].id, ref],
      );
      return c.rows[0].id;
    };
    // Same path as Lightroom's (different letter case), and the same file moved to another folder.
    capture1 = await insert("lr-1", "/Photos/2024/pond/img_0001.cr3", "2024-05-01T10:20:30Z", 2);
    capture2 = await insert("lr-2", "/elsewhere/IMG_0002.CR3", "2024-05-01T10:21:00Z", null);

    const { hashToken } = await import("../../auth/session.js");
    const { SESSION_COOKIE_NAME } = await import("@lifer/core/config.js");
    const { lightroomRoutes } = await import("./routes.js");
    const { setAsideRoutes } = await import("../../library/setAside.js");
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    app = Fastify();
    await app.register(cookie);
    await app.register(lightroomRoutes, { prefix: "/api" });
    await app.register(setAsideRoutes, { prefix: "/api" });
    await app.ready();
    call = (method, url, payload) =>
      app.inject({ method, url, payload: payload as object, cookies: { [SESSION_COOKIE_NAME]: TOKEN } });
  });
  let call: (method: "GET" | "POST", url: string, payload?: unknown) => Promise<LightMyRequestResponse>;

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query(`DELETE FROM install_settings WHERE key LIKE $1`, [`lightroom_scope:${USER}:%`]);
      await db.query(`DELETE FROM install_settings WHERE key = 'lightroom_import_all' OR key = $1`, [
        `lightroom_catalog:${USER}`,
      ]);
      await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
      await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads photos, matches them by path and by name, and maps collections", async () => {
    const file = path.join(dir, "a.lrcat");
    build(file);
    const set = await readCatalog(file, USER);
    expect(set.total).toBe(3); // the virtual copy is left out
    const [p1, p2, p3] = set.photos;
    expect(p1).toMatchObject({
      captureId: capture1,
      rating: 5,
      flag: "pick",
      label: "Red",
      caption: "Great blue heron at dawn",
      lat: 49.1,
      lon: -123.1,
      keywords: ["Great Blue Heron"],
      keywordPaths: ["Birds > Herons > Great Blue Heron"],
      current: { rating: 2 },
    });
    expect(p2).toMatchObject({ captureId: capture2, rating: null, flag: "reject", keywords: ["Birds"] });
    expect(p3).toMatchObject({ captureId: null, current: null, rating: null, flag: null });
    expect(set.notInLifer).toEqual([path.normalize("/photos/2024/pond/IMG_0003.CR3")]);
    expect(set.albums).toEqual([
      {
        lrId: 2,
        albumId: null,
        name: "Pond",
        path: ["Trips"],
        captureIds: [capture1, capture2],
        missing: 1,
        rules: null,
      },
      {
        lrId: 3,
        albumId: null,
        name: "Good ones",
        path: ["Trips"],
        captureIds: [],
        missing: 0,
        rules: { version: 2, query: { ratingMin: "4" } },
      },
    ]);
    expect(set.unmapped).toEqual([
      { kind: "smartCollection", name: "Any camera", reason: expect.stringMatching(/camera/) },
    ]);
  });

  it("reads Lightroom's ids and touch times, and keeps one sync row per catalogue", async () => {
    const file = path.join(dir, "ids.lrcat");
    build(file);
    const set = await readCatalog(file, USER);
    expect(set.catalogUuid).toBe("CAT-ids.lrcat");
    expect(set.photos[0].lightroom).toEqual({
      imageUuid: "IMG-1",
      catalogPath: path.normalize("/photos/2024/pond/IMG_0001.CR3"),
      touchedAt: "2026-01-01T00:00:01.000Z",
      keywordUuids: ["KW-3"],
    });
    expect(set.inBoth[0].imageUuid).toBe("IMG-1");
    await readCatalog(file, USER);
    const rows = await db.query(
      `SELECT path, keep_in_step, roots->>'event' AS events FROM lightroom_catalogs
      WHERE user_id = $1 AND catalog_uuid = 'CAT-ids.lrcat'`,
      [USER],
    );
    expect(rows.rows).toEqual([{ path: file, keep_in_step: false, events: "Events" }]);
  });

  it("reads a catalogue without Lightroom's ids or touch times as before, linking nothing", async () => {
    const file = path.join(dir, "no-ids.lrcat");
    build(file, undefined, false);
    const set = await readCatalog(file, USER);
    expect(set.catalogUuid).toBeNull();
    expect(set.total).toBe(3);
    expect(set.photos[0]).toMatchObject({ captureId: capture1, keywords: ["Great Blue Heron"], rating: 5 });
    expect(set.photos.every((p) => p.lightroom === undefined)).toBe(true);
    expect(set.inBoth[0].imageUuid).toBeUndefined();
    const rows = await db.query(`SELECT 1 FROM lightroom_catalogs WHERE user_id = $1 AND path = $2`, [USER, file]);
    expect(rows.rowCount).toBe(0);
  });

  it("matches a photo from any mode, so a general photo's file isn't offered for import again", async () => {
    const file = path.join(dir, "general.lrcat");
    build(file);
    const general = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, species_id, domain, fingerprint, taken_at) VALUES ($1, NULL, 'general', 'lr-3', '2024-05-02T09:00:00Z') RETURNING id`,
      [USER],
    );
    const id = general.rows[0].id;
    await db.query(
      `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, 'raw', 'path', '/photos/2024/pond/IMG_0003.CR3', false, 'lr-3', 1)`,
      [USER, id],
    );
    try {
      const set = await readCatalog(file, USER);
      expect(set.photos[2]).toMatchObject({ captureId: id });
      expect(set.notInLifer).toEqual([]);
    } finally {
      await db.query(`DELETE FROM originals WHERE capture_id = $1`, [id]);
      await db.query(`DELETE FROM captures_all WHERE id = $1`, [id]);
    }
  });

  it("counts a photo a folder import left out as not wildlife apart, its RAW too", async () => {
    const file = path.join(dir, "left-out.lrcat");
    build(file);
    await db.query(
      `INSERT INTO set_aside_files (user_id, path, root, content_hash, status, organize, foreign_folder, cull_option, matcher_version)
       VALUES ($1, $2, '/photos', 'h', 'not_wildlife', false, true, 'skip', 2)`,
      [USER, path.normalize("/photos/2024/pond/IMG_0003.jpg")],
    );
    try {
      const set = await readCatalog(file, USER);
      expect(set.notInLifer).toEqual([]);
      expect(set.noWildlife).toBe(1);
    } finally {
      await db.query(`DELETE FROM set_aside_files WHERE user_id = $1`, [USER]);
    }
  });

  it("fits a found folder picked one level off, and refuses one without the photos", async () => {
    const file = path.join(dir, "fit.lrcat");
    build(file);
    const now = path.join(dir, "fit", "photos");
    mkdirSync(path.join(now, "2024", "pond"), { recursive: true });
    writeFileSync(path.join(now, "2024", "pond", "IMG_0001.CR3"), "x");
    const from = path.normalize("/photos/");
    expect(await fitMovedFolder(file, from, now)).toBe(now);
    // The photos' own folder, or one inside the missing one.
    expect(await fitMovedFolder(file, from, path.join(now, "2024"))).toBe(now);
    // The folder that holds it.
    expect(await fitMovedFolder(file, from, path.join(dir, "fit"))).toBe(now);
    mkdirSync(path.join(dir, "elsewhere", "inside"), { recursive: true });
    expect(await fitMovedFolder(file, from, path.join(dir, "elsewhere", "inside"))).toBeNull();
  });

  it("reads a folder the person found elsewhere from where it is now", async () => {
    const file = path.join(dir, "moved.lrcat");
    build(file);
    const now = path.join(dir, "found-again");
    try {
      await saveMovedFolder(USER, file, path.normalize("/photos/"), now);
      const set = await readCatalog(file, USER);
      expect(set.notInLifer.length).toBeGreaterThan(0);
      for (const p of set.notInLifer) expect(p.startsWith(now + path.sep)).toBe(true);
      for (const p of set.notInLifer) expect(path.relative(now, p)).toMatch(/^2024[\\/]pond[\\/]IMG_000\d\.CR3$/);
      expect(set.addFolders).toEqual([now]);
    } finally {
      await db.query(`DELETE FROM install_settings WHERE key LIKE 'lightroom_moved:%'`);
    }
  });

  it("leaves files a folder import doesn't read out of those to add", async () => {
    const file = path.join(dir, "video.lrcat");
    build(file, (lr) =>
      lr.exec(`
        INSERT INTO AgLibraryFile VALUES (40, 'clip', 'MOV', 1), (41, 'edit', 'psd', 1);
        INSERT INTO Adobe_images VALUES (40, NULL, 0, NULL, NULL, 40, NULL), (41, NULL, 0, NULL, NULL, 41, NULL);
      `),
    );
    const set = await readCatalog(file, USER);
    expect(set.total).toBe(5);
    expect(set.notInLifer).toEqual([path.normalize("/photos/2024/pond/IMG_0003.CR3")]);
  });

  it("finds a folder again from where it was found before", async () => {
    const file = path.join(dir, "refind.lrcat");
    build(file);
    const first = path.join(dir, "refind-first");
    const now = path.join(dir, "refind-now");
    mkdirSync(path.join(now, "2024", "pond"), { recursive: true });
    writeFileSync(path.join(now, "2024", "pond", "IMG_0003.CR3"), "x");
    try {
      await saveMovedFolder(USER, file, path.normalize("/photos/"), first);
      // The page shows the folder where it was found, now missing again.
      const res = await call("POST", "/api/lightroom/moved-folder", { path: file, from: first, to: now });
      expect(res.statusCode).toBe(200);
      expect((await readCatalog(file, USER)).addFolders).toEqual([now]);
    } finally {
      await db.query(`DELETE FROM install_settings WHERE key LIKE 'lightroom_moved:%'`);
    }
  });

  it("chooses a folder found after the scope was saved where it is now, or refuses one it can't read", async () => {
    const file = path.join(dir, "found-later.lrcat");
    build(file);
    const archive = path.join(dir, "found-archive");
    const now = path.join(archive, "LR", "pond");
    const locked = path.join(dir, "found-locked");
    for (const d of [now, path.join(archive, "LR", "other"), path.join(locked, "pond")])
      mkdirSync(d, { recursive: true });
    writeFileSync(path.join(now, "IMG_0003.CR3"), "x");
    writeFileSync(path.join(locked, "pond", "IMG_0003.CR3"), "x");
    const rules = async () =>
      (await db.query(`SELECT path FROM ignored_library_folders WHERE user_id = $1 ORDER BY path`, [USER])).rows.map(
        (r) => r.path,
      );
    // The scope holds the catalogue's top folder; only the pond folder inside it moved.
    await call("POST", "/api/lightroom/scope", {
      path: file,
      scope: { folders: ["/photos/"], subfolders: true, collections: [] },
    });
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2), ($1, $3)`, [
      USER,
      archive,
      locked,
    ]);
    chmodSync(locked, 0o111);
    try {
      const from = path.normalize("/photos/2024/pond");
      const refused = await call("POST", "/api/lightroom/moved-folder", {
        path: file,
        from,
        to: path.join(locked, "pond"),
      });
      expect([refused.statusCode, refused.json().code]).toEqual([409, "ignored_folder_unreadable"]);
      const res = await call("POST", "/api/lightroom/moved-folder", { path: file, from, to: now });
      expect(res.statusCode).toBe(200);
      expect(await rules()).toEqual([path.join(archive, "LR", "other"), locked].sort());
      expect((await readCatalog(file, USER)).addFolders).toEqual([now]);
    } finally {
      chmodSync(locked, 0o755);
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1`, [USER]);
      await db.query(`DELETE FROM install_settings WHERE key LIKE 'lightroom_moved:%'`);
    }
  });

  it("knows the albums an earlier import made, until they're deleted", async () => {
    const file = path.join(dir, "made.lrcat");
    build(file);
    const album = (
      await db.query<{ id: string }>(`INSERT INTO albums (user_id, name) VALUES ($1, 'Pond') RETURNING id`, [USER])
    ).rows[0].id;
    const { pool } = await import("@lifer/core/db.js");
    const { saveMadeAlbums } = await import("./catalog.js");
    const client = await pool.connect();
    try {
      await saveMadeAlbums(client, USER, file, { 2: album });
    } finally {
      client.release();
    }
    const pond = async () => (await readCatalog(file, USER)).albums.find((a) => a.name === "Pond")!.albumId;
    expect(await pond()).toBe(album);
    // Its photos not in the album yet are counted, to be added.
    const before = (await readCatalog(file, USER)).albums.find((a) => a.name === "Pond")!;
    expect(before.captureIds.length).toBeGreaterThan(0);
    expect(before.toAdd).toBe(before.captureIds.length);
    await db.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2)`, [album, before.captureIds[0]]);
    expect((await readCatalog(file, USER)).albums.find((a) => a.name === "Pond")!.toAdd).toBe(
      before.captureIds.length - 1,
    );
    await db.query(`DELETE FROM albums WHERE id = $1`, [album]);
    expect(await pond()).toBeNull();
    await db.query(`DELETE FROM install_settings WHERE key LIKE $1`, [`lightroom_albums:${USER}:%`]);
  });

  it("counts a photo a folder import couldn't name apart, so it isn't offered for import again", async () => {
    const file = path.join(dir, "need-species.lrcat");
    build(file);
    await db.query(
      `INSERT INTO set_aside_files (user_id, path, root, content_hash, status, organize, foreign_folder, cull_option, matcher_version)
       VALUES ($1, $2, '/photos', 'h', 'unrecognized', false, true, 'skip', 2)`,
      [USER, path.normalize("/photos/2024/pond/IMG_0003.jpg")],
    );
    try {
      const set = await readCatalog(file, USER);
      expect(set.notInLifer).toEqual([]);
      expect(set.noWildlife).toBe(0);
      expect(set.needSpecies).toBe(1);
      expect(set.needSpeciesFolders).toEqual([path.normalize("/photos/2024/pond")]);
      // Ignored: neither waiting for a species nor offered for import again.
      await db.query(`INSERT INTO ignored_library_files (user_id, content_hash) VALUES ($1, 'h')`, [USER]);
      const ignored = await readCatalog(file, USER);
      expect([ignored.notInLifer, ignored.needSpecies, ignored.needSpeciesFolders]).toEqual([[], 0, []]);
      // In a folder ignored in Review, the same.
      await db.query(`DELETE FROM ignored_library_files WHERE user_id = $1`, [USER]);
      await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2)`, [
        USER,
        path.normalize("/photos/2024"),
      ]);
      const inFolder = await readCatalog(file, USER);
      expect([inFolder.notInLifer, inFolder.needSpecies, inFolder.needSpeciesFolders]).toEqual([[], 0, []]);
    } finally {
      await db.query(`DELETE FROM set_aside_files WHERE user_id = $1`, [USER]);
      await db.query(`DELETE FROM ignored_library_files WHERE user_id = $1`, [USER]);
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1`, [USER]);
    }
  });

  it("doesn't offer a photo in a folder ignored in Review, even one no import has seen", async () => {
    const file = path.join(dir, "ignored-folder.lrcat");
    build(file);
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2)`, [
      USER,
      path.normalize("/photos/2024"),
    ]);
    try {
      const set = await readCatalog(file, USER);
      expect([set.notInLifer, set.addFolders]).toEqual([[], []]);
    } finally {
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1`, [USER]);
    }
  });

  it("never changes the catalogue, even one Lightroom has open", async () => {
    const file = path.join(dir, "locked.lrcat");
    build(file);
    writeFileSync(`${file}-lock`, "");
    const before = { hash: sha(file), mtime: statSync(file).mtimeMs };
    await readCatalog(file, USER);
    expect({ hash: sha(file), mtime: statSync(file).mtimeMs }).toEqual(before);
  });

  it("lists folders and collections with photo counts, smart collections only counted", async () => {
    const file = path.join(dir, "tree.lrcat");
    build(file, (lr) => lr.exec(MORE));
    const tree = await readCatalogTree(file);
    const folder = (p: string) => tree.folders.find((f) => f.path === p);
    expect(tree.folders).toHaveLength(5);
    expect(folder("/photos/")).toEqual({ path: "/photos/", parent: null, name: "photos", count: 0, total: 6 });
    expect(folder("/photos/2024/pond/")).toMatchObject({ parent: "/photos/", name: "2024/pond", count: 3, total: 3 });
    expect(folder("/photos/2025/Animals/")).toMatchObject({ name: "2025/Animals", count: 1, total: 2 });
    expect(folder("/photos/2025/Animals/birds/")).toMatchObject({ parent: "/photos/2025/Animals/", name: "birds" });
    expect(tree.collections).toEqual(
      expect.arrayContaining([
        { id: 1, parent: null, name: "Trips", set: true, count: 4 },
        { id: 2, parent: 1, name: "Pond", set: false, count: 4 },
        { id: 5, parent: null, name: "People", set: false, count: 1 },
      ]),
    );
    expect(tree.collections).toHaveLength(3);
    expect(tree.smartCollections).toBe(2);
  });

  it("reads only the chosen folders, with or without their subfolders", async () => {
    const file = path.join(dir, "folders.lrcat");
    build(file, (lr) => lr.exec(MORE));
    // Letter case and a missing trailing slash don't matter.
    const scope = { folders: ["/PHOTOS/2025/animals"], subfolders: true, collections: [] };
    const set = await readCatalog(file, USER, scope);
    expect(set.total).toBe(2);
    expect(set.notInLifer.map((p) => path.basename(p))).toEqual(["A1.CR3", "B1.CR3"]);
    expect(set.addFolders).toEqual([path.normalize("/PHOTOS/2025/animals")]);
    // Only collections holding a photo in scope, and no smart ones.
    expect(set.albums).toEqual([
      { lrId: 2, albumId: null, name: "Pond", path: ["Trips"], captureIds: [], missing: 1, rules: null },
    ]);
    expect(set.unmapped).toEqual([]);
    expect((await readCatalog(file, USER, { ...scope, subfolders: false })).total).toBe(1);
  });

  it("reads the union of chosen collections and folders", async () => {
    const file = path.join(dir, "union.lrcat");
    build(file, (lr) => lr.exec(MORE));
    const set = await readCatalog(file, USER, {
      folders: ["/photos/2025/people/"],
      subfolders: false,
      collections: [1], // the Trips set, so Pond
    });
    expect(set.total).toBe(5);
    expect(set.albums.map((a) => [a.name, a.captureIds.length, a.missing])).toEqual([
      ["Pond", 2, 2],
      ["People", 0, 1],
    ]);
    expect(set.addFolders).toEqual(
      ["/photos/2024/pond", "/photos/2025/Animals/birds", "/photos/2025/people"].map((p) => path.normalize(p)),
    );
    // Nothing chosen is the whole catalogue.
    expect((await readCatalog(file, USER, { folders: [], subfolders: true, collections: [] })).total).toBe(6);
  });

  it("remembers the scope per catalogue and reads with it", async () => {
    const file = path.join(dir, "remembered.lrcat");
    build(file, (lr) => lr.exec(MORE));
    expect((await call("POST", "/api/lightroom/tree", { path: file })).json()).toMatchObject({
      scope: null,
      smartCollections: 2,
    });
    const scope = { folders: ["/photos/2025/people/"], subfolders: true, collections: [] };
    await call("POST", "/api/lightroom/scope", { path: file, scope });
    expect((await call("POST", "/api/lightroom/preview", { path: file })).statusCode).toBe(200);
    let status: { running: boolean; result?: { preview: { total: number } } } = { running: true };
    for (let i = 0; i < 100 && status.running; i++) {
      await new Promise((r) => setTimeout(r, 20));
      status = (await call("GET", "/api/lightroom/preview")).json();
    }
    expect(status.result?.preview.total).toBe(1);
    expect((await call("POST", "/api/lightroom/tree", { path: file })).json().scope).toEqual(scope);
    // Another catalogue starts with the whole of it.
    const other = path.join(dir, "other.lrcat");
    build(other);
    expect((await call("POST", "/api/lightroom/tree", { path: other })).json().scope).toBeNull();
  });

  it("reads again with a scope saved while the read was checking copies", async () => {
    const file = path.join(dir, "midcheck.lrcat");
    build(file, (lr) => lr.exec(MORE));
    const preview = async () => {
      let status: { running: boolean; result?: { preview: { total: number } } } = { running: true };
      for (let i = 0; i < 200 && status.running; i++) {
        await new Promise((r) => setTimeout(r, 20));
        status = (await call("GET", "/api/lightroom/preview")).json();
      }
      return status.result!.preview.total;
    };
    const narrow = { folders: ["/photos/2025/people/"], subfolders: true, collections: [] };
    const whole = { folders: [], subfolders: true, collections: [] };
    await call("POST", "/api/lightroom/scope", { path: file, scope: narrow });
    checking.before = () => call("POST", "/api/lightroom/scope", { path: file, scope: whole });
    expect((await call("POST", "/api/lightroom/preview", { path: file })).statusCode).toBe(200);
    const during = await preview();
    expect((await call("POST", "/api/lightroom/preview", { path: file })).statusCode).toBe(200);
    expect(during).toBe(await preview());
    expect(during).toBeGreaterThan(1);
  });

  it("chooses a moved folder where it is now, out of an ignored folder holding it there", async () => {
    const file = path.join(dir, "moved-chosen.lrcat");
    build(file, (lr) => lr.exec(MORE));
    const now = path.join(dir, "moved-now");
    for (const d of ["Birds", "Owls"]) mkdirSync(path.join(now, d), { recursive: true });
    await db.query(
      `INSERT INTO install_settings (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [`lightroom_moved:${USER}:${path.resolve(file).toLowerCase()}`, JSON.stringify({ "/old/Photos": now })],
    );
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2)`, [USER, now]);
    try {
      const scope = { folders: ["/old/Photos/Birds/"], subfolders: true, collections: [] };
      const saved = (await call("POST", "/api/lightroom/scope", { path: file, scope })).json();
      expect(saved).toEqual({
        unignored: [{ path: now, volumeId: null, volumeRelativePath: null }],
        ignored: [path.join(now, "Owls")],
      });
    } finally {
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1`, [USER]);
      await db.query(`DELETE FROM install_settings WHERE key LIKE $1`, [`lightroom_moved:${USER}:%`]);
    }
  });

  it("reads again with a scope saved while a read was running, never keeping the old scope's result", async () => {
    const file = path.join(dir, "midread.lrcat");
    build(file, (lr) => lr.exec(MORE));
    const preview = async () => {
      let status: { running: boolean; result?: { preview: { total: number } } } = { running: true };
      for (let i = 0; i < 200 && status.running; i++) {
        await new Promise((r) => setTimeout(r, 20));
        status = (await call("GET", "/api/lightroom/preview")).json();
      }
      return status.result!.preview.total;
    };
    const narrow = { folders: ["/photos/2025/people/"], subfolders: true, collections: [] };
    const whole = { folders: [], subfolders: true, collections: [] };
    await call("POST", "/api/lightroom/scope", { path: file, scope: narrow });
    // The read waits on a table a whole-catalogue save never touches, so the save lands mid-read.
    const hold = await db.connect();
    try {
      await hold.query(`BEGIN`);
      await hold.query(`LOCK TABLE ignored_library_folders IN ACCESS EXCLUSIVE MODE`);
      expect((await call("POST", "/api/lightroom/preview", { path: file })).statusCode).toBe(200);
      await new Promise((r) => setTimeout(r, 200));
      expect((await call("POST", "/api/lightroom/scope", { path: file, scope: whole })).statusCode).toBe(200);
    } finally {
      await hold.query(`ROLLBACK`);
      hold.release();
    }
    const during = await preview();
    expect((await call("POST", "/api/lightroom/preview", { path: file })).statusCode).toBe(200);
    const fresh = await preview();
    expect(fresh).toBeGreaterThan(1);
    expect(during).toBe(fresh);
  });

  it("saves a scope from anywhere; a newly chosen folder comes out of an ignored one, and Undo puts both back", async () => {
    const file = path.join(dir, "anywhere.lrcat");
    // On disk, so choosing a folder can list the ones beside it.
    const ph = path.join(dir, "anywhere-photos");
    for (const d of ["2025/Animals/birds", "2025/people"]) mkdirSync(path.join(ph, d), { recursive: true });
    build(file, (lr) => lr.exec(`${MORE} UPDATE AgLibraryRootFolder SET absolutePath = '${ph}/';`));
    await call("POST", "/api/lightroom/tree", { path: file });
    expect((await call("GET", "/api/lightroom/catalog")).json()).toEqual({ path: file });
    for (const p of [`${ph}/2025/people/P1.CR3`, `${ph}/2025/Animals/A1.CR3`])
      await db.query(
        `INSERT INTO set_aside_files (user_id, path, root, content_hash, status, organize, foreign_folder, cull_option, matcher_version)
         VALUES ($1, $2, '/photos', $2, 'unrecognized', false, true, 'ignore', 1)`,
        [USER, p],
      );
    const rules = async () =>
      (await db.query(`SELECT path FROM ignored_library_folders WHERE user_id = $1 ORDER BY path`, [USER])).rows.map(
        (r) => r.path,
      );
    // Ignored by hand in Review, on a drive it matches on after a remount too.
    const DRIVE = "eeeeeeee-0000-4000-8000-0000000003a1";
    await db.query(
      `INSERT INTO storage_volumes (id, user_id, kind, label, platform_volume_id, last_known_mount_path)
       VALUES ($1, $2, 'drive', 'Cards', 'test-lr-restore', '/Volumes/Cards')`,
      [DRIVE, USER],
    );
    const lifted = { path: `${ph}`, volumeId: DRIVE, volumeRelativePath: `${ph}` };
    await db.query(
      `INSERT INTO ignored_library_folders (user_id, path, volume_id, volume_relative_path) VALUES ($1, $3, $2, $3)`,
      [USER, DRIVE, ph],
    );
    const whole = { folders: [], subfolders: true, collections: [] };
    const scope = { folders: [`${ph}/2025/Animals/`], subfolders: true, collections: [] };
    try {
      // The hand rule gives way to one for the chosen folder's sibling, which stays out.
      const saved = await call("POST", "/api/lightroom/scope", { path: file, scope });
      expect(saved.json()).toEqual({ unignored: [lifted], ignored: [`${ph}/2025/people`] });
      expect(await rules()).toEqual([`${ph}/2025/people`]);
      expect((await call("POST", "/api/lightroom/tree", { path: file })).json().scope).toEqual(scope);
      // Saved again unchanged, nothing is newly chosen.
      await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2)`, [USER, `${ph}/2025`]);
      expect((await call("POST", "/api/lightroom/scope", { path: file, scope })).json()).toEqual({
        unignored: [],
        ignored: [],
      });
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path = $2`, [USER, `${ph}/2025`]);
      // Undo, as the web app does it: the old scope without touching Review, then the rules back.
      expect((await call("POST", "/api/lightroom/scope", { path: file, scope: whole, review: false })).json()).toEqual({
        unignored: [],
        ignored: [],
      });
      await call("POST", "/api/library/set-aside/folders/unignore", { paths: [`${ph}/2025/people`] });
      await call("POST", "/api/library/set-aside/folders/restore", { rules: [lifted] });
      expect(await rules()).toEqual([`${ph}`]);
      const back = await db.query(
        `SELECT volume_id, volume_relative_path FROM ignored_library_folders WHERE user_id = $1`,
        [USER],
      );
      expect(back.rows).toEqual([{ volume_id: DRIVE, volume_relative_path: `${ph}` }]);
      expect((await call("POST", "/api/lightroom/tree", { path: file })).json().scope).toEqual(whole);
      // Two folders under one ignored folder in one save: the sibling rule the first added, the
      // second removed, so Undo puts back exactly the one rule.
      const two = { folders: [`${ph}/2025/Animals/`, `${ph}/2025/people/`], subfolders: true, collections: [] };
      const both = (await call("POST", "/api/lightroom/scope", { path: file, scope: two })).json();
      expect(both).toEqual({ unignored: [lifted], ignored: [] });
      await call("POST", "/api/lightroom/scope", { path: file, scope: whole, review: false });
      if (both.ignored.length > 0)
        await call("POST", "/api/library/set-aside/folders/unignore", { paths: both.ignored });
      await call("POST", "/api/library/set-aside/folders/restore", { rules: both.unignored });
      expect(await rules()).toEqual([`${ph}`]);
    } finally {
      await db.query(`DELETE FROM set_aside_files WHERE user_id = $1`, [USER]);
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1`, [USER]);
      await db.query(`DELETE FROM storage_volumes WHERE id = $1`, [DRIVE]);
    }
  });

  it("refuses a scope whose newly chosen folder sits on an unplugged drive, undoing the save's other choices", async () => {
    const file = path.join(dir, "unplugged.lrcat");
    build(file, (lr) => lr.exec(MORE));
    const here = path.join(dir, "unplugged-here");
    for (const d of ["x", "y"]) mkdirSync(path.join(here, d), { recursive: true });
    const gone = path.join(dir, "unplugged-gone");
    const rules = async () =>
      (await db.query(`SELECT path FROM ignored_library_folders WHERE user_id = $1 ORDER BY path`, [USER])).rows.map(
        (r) => r.path,
      );
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2), ($1, $3)`, [USER, here, gone]);
    try {
      const scope = { folders: [`${here}/x/`, `${gone}/z/`], subfolders: true, collections: [] };
      const res = await call("POST", "/api/lightroom/scope", { path: file, scope });
      expect([res.statusCode, res.json()]).toEqual([
        409,
        { error: "z is inside an ignored folder Lifer can't read.", code: "ignored_folder_unreadable" },
      ]);
      expect(await rules()).toEqual([gone, here].sort());
      expect((await call("POST", "/api/lightroom/tree", { path: file })).json().scope).toBeNull();
    } finally {
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1`, [USER]);
    }
  });

  it("leaves ignores inside a chosen folder alone, with or without its subfolders", async () => {
    const file = path.join(dir, "flat.lrcat");
    build(file);
    const rules = async () =>
      (await db.query(`SELECT path FROM ignored_library_folders WHERE user_id = $1 ORDER BY path`, [USER])).rows.map(
        (r) => r.path,
      );
    // Ignored by hand in Review: one inside the chosen folder.
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, '/photos/b/raw-dumps')`, [USER]);
    const chosen = { folders: ["/photos/b/"], subfolders: false, collections: [] };
    try {
      expect((await call("POST", "/api/lightroom/scope", { path: file, scope: chosen })).json()).toEqual({
        unignored: [],
        ignored: [],
      });
      const on = { ...chosen, subfolders: true };
      expect((await call("POST", "/api/lightroom/scope", { path: file, scope: on })).json()).toEqual({
        unignored: [],
        ignored: [],
      });
      expect(await rules()).toEqual(["/photos/b/raw-dumps"]);
    } finally {
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1`, [USER]);
    }
  });

  it("changes nothing when the catalogue can't be read", async () => {
    const file = path.join(dir, "unreadable.lrcat");
    writeFileSync(file, "not a catalogue");
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, '/photos')`, [USER]);
    try {
      const scope = { folders: ["/photos/2025/Animals/"], subfolders: true, collections: [] };
      expect((await call("POST", "/api/lightroom/scope", { path: file, scope })).statusCode).toBe(400);
      const saved = await db.query(`SELECT 1 FROM install_settings WHERE key = $1`, [
        `lightroom_scope:${USER}:${file.toLowerCase()}`,
      ]);
      expect(saved.rows).toEqual([]);
      const rules = await db.query(`SELECT path FROM ignored_library_folders WHERE user_id = $1`, [USER]);
      expect(rules.rows.map((r) => r.path)).toEqual(["/photos"]);
    } finally {
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1`, [USER]);
    }
  });

  it("sorts photos in both into same file, copy, unsure, offline and double, and fixes each undoably", async () => {
    const lr = path.join(dir, "lr");
    const lib = path.join(dir, "lib");
    mkdirSync(lr);
    mkdirSync(lib);
    const bytes = (name: string) => `bytes of ${name}`;
    const hash = (s: string) => createHash("sha256").update(s).digest("hex");
    for (const name of ["SAME", "COPY", "TWICE"]) writeFileSync(path.join(lr, `${name}.CR3`), bytes(name));
    writeFileSync(path.join(lr, "PROB.CR3"), "Lightroom's edit");
    for (const name of ["COPY", "PROB", "TWICE"]) writeFileSync(path.join(lib, `${name}.CR3`), bytes(name));
    const OTHER_SPECIES = "eeeeeeee-0000-4000-8000-000000000923";
    await db.query(`DELETE FROM species WHERE id = $1`, [OTHER_SPECIES]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, 915923, 'Lrcatia nigra', 'Dark Heron', 'aves')`,
      [OTHER_SPECIES],
    );
    const add = async (name: string, ref: string, managed: boolean, species = SPECIES) => {
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at, tags)
         VALUES ($1, $2, $3, '2024-07-01T10:00:00Z', $4) RETURNING id`,
        [USER, species, `both-${name}-${ref}`, [name.toLowerCase()]],
      );
      await db.query(
        `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
         VALUES ($1, $2, 'raw', 'path', $3, $4, $5, 1)`,
        [USER, c.rows[0].id, ref, managed, hash(bytes(name))],
      );
      return c.rows[0].id;
    };
    await add("SAME", path.join(lr, "SAME.CR3"), false);
    const copy = await add("COPY", path.join(lib, "COPY.CR3"), true);
    const prob = await add("PROB", path.join(lib, "PROB.CR3"), true);
    const gone = await add("GONE", path.join(lib, "GONE.CR3"), true);
    const first = await add("TWICE", path.join(lr, "TWICE.CR3"), false);
    const second = await add("TWICE", path.join(lib, "TWICE.CR3"), true, OTHER_SPECIES);
    const album = (
      await db.query<{ id: string }>(`INSERT INTO albums (user_id, name) VALUES ($1, 'Both') RETURNING id`, [USER])
    ).rows[0].id;
    await db.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2), ($1, $3)`, [
      album,
      copy,
      second,
    ]);

    const file = path.join(dir, "both.lrcat");
    build(file, (cat) => {
      cat.exec(
        `INSERT INTO AgLibraryRootFolder VALUES (2, '${lr}/', 'lr'); INSERT INTO AgLibraryFolder VALUES (9, '', 2);`,
      );
      ["SAME", "COPY", "PROB", "GONE", "TWICE"].forEach((name, i) => {
        cat.exec(`INSERT INTO AgLibraryFile VALUES (${20 + i}, '${name}', 'CR3', 9)`);
        cat.exec(`INSERT INTO Adobe_images VALUES (${20 + i}, 3, 0, NULL, '2024-07-01T10:00:00', ${20 + i}, NULL)`);
      });
      // A virtual copy counts as its master.
      cat.exec(`INSERT INTO Adobe_images VALUES (30, 3, 0, NULL, '2024-07-01T10:00:00', 21, 21)`);
    });
    const scope = { folders: [`${lr}/`], subfolders: true, collections: [] };
    const wait = async (url: string) => {
      let status: { running: boolean; result?: Record<string, unknown>; error?: string } = { running: true };
      for (let i = 0; i < 200 && status.running; i++) {
        await new Promise((r) => setTimeout(r, 20));
        status = (await call("GET", url)).json();
      }
      expect(status.error ?? null).toBeNull();
      return status.result!;
    };
    type InBoth = { same: number; copy: number; offline: number; unsure: number; double: number; kept: number };
    const read = async () => {
      await call("POST", "/api/lightroom/scope", { path: file, scope });
      expect((await call("POST", "/api/lightroom/preview", { path: file })).statusCode).toBe(200);
      return ((await wait("/api/lightroom/preview")) as { preview: { inBoth: InBoth & { lists: never } } }).preview
        .inBoth;
    };
    const fix = async (action: string, captureIds?: string[]) => {
      expect((await call("POST", "/api/lightroom/in-both", { path: file, action, captureIds })).statusCode).toBe(200);
      return (await wait("/api/lightroom/in-both")) as { count: number; batchId: string };
    };
    const undo = (batchId: string) => call("POST", "/api/lightroom/in-both/undo", { batchId });
    const original = async (captureId: string) =>
      (
        await db.query<{ ref: string; managed: boolean }>(`SELECT ref, managed FROM originals WHERE capture_id = $1`, [
          captureId,
        ])
      ).rows[0];

    expect(await read()).toMatchObject({ total: 5, same: 1, copy: 1, offline: 1, unsure: 1, double: 1, kept: 0 });

    // Use Lightroom's file: the photo keeps its species and albums; Lifer's copy waits out the Trash window.
    const linked = await fix("useLightroom");
    expect(linked.count).toBe(1);
    const lrLinks = async () =>
      (
        await db.query(
          `SELECT capture_id, image_uuid FROM lightroom_photos WHERE user_id = $1 AND catalog_uuid = 'CAT-both.lrcat'`,
          [USER],
        )
      ).rows;
    expect(await lrLinks()).toEqual([{ capture_id: copy, image_uuid: "IMG-21" }]);
    expect(await original(copy)).toEqual({ ref: path.join(lr, "COPY.CR3"), managed: false });
    expect((await db.query(`SELECT 1 FROM album_captures WHERE capture_id = $1`, [copy])).rowCount).toBe(1);
    expect(existsSync(path.join(lib, "COPY.CR3"))).toBe(true);
    expect((await undo(linked.batchId)).statusCode).toBe(200);
    expect(await original(copy)).toEqual({ ref: path.join(lib, "COPY.CR3"), managed: true });
    expect(await lrLinks()).toEqual([]);

    // Past the window Lifer's copy goes, never Lightroom's, and Undo has nothing left to put back.
    const again = await fix("useLightroom", [copy]);
    const { purgeRedundantCopies } = await import("./inBoth.js");
    expect(await purgeRedundantCopies(new Date(Date.now() + 1000), USER)).toBe(1);
    expect(existsSync(path.join(lib, "COPY.CR3"))).toBe(false);
    expect(existsSync(path.join(lr, "COPY.CR3"))).toBe(true);
    expect((await undo(again.batchId)).statusCode).toBe(404);

    // "Not the same" leaves Lightroom's photo out of Lifer; confirming makes it a copy; keeping
    // Lifer's copy stops asking.
    const notSame = await fix("different", [prob]);
    expect(await read()).toMatchObject({ copy: 0, unsure: 0 });
    expect((await undo(notSame.batchId)).statusCode).toBe(200);
    await fix("same", [prob]);
    await fix("keepLifer", [gone]);
    expect(await read()).toMatchObject({ same: 2, copy: 1, offline: 0, unsure: 0, double: 1, kept: 1 });

    // Merge keeps one capture with every species and album; Undo brings the double back.
    const merged = await fix("merge");
    expect(merged.count).toBe(1);
    const trashed = await db.query(`SELECT 1 FROM captures_all WHERE id = $1 AND deleted_at IS NOT NULL`, [second]);
    expect(trashed.rowCount).toBe(1);
    expect((await db.query(`SELECT 1 FROM album_captures WHERE capture_id = $1`, [first])).rowCount).toBe(1);
    expect((await db.query(`SELECT species_id FROM capture_species WHERE capture_id = $1`, [first])).rows).toEqual([
      { species_id: OTHER_SPECIES },
    ]);
    expect(
      (await db.query<{ tags: string[] }>(`SELECT tags FROM captures_all WHERE id = $1`, [first])).rows[0].tags,
    ).toEqual(["twice"]);
    expect((await read()).double).toBe(0);
    expect((await undo(merged.batchId)).statusCode).toBe(200);
    expect((await db.query(`SELECT 1 FROM captures WHERE id = $1`, [second])).rowCount).toBe(1);
    expect((await db.query(`SELECT 1 FROM album_captures WHERE capture_id = $1`, [first])).rowCount).toBe(0);
    expect((await db.query(`SELECT 1 FROM capture_species WHERE capture_id = $1`, [first])).rowCount).toBe(0);
    expect((await read()).double).toBe(1);
  });

  it("says in plain words when the chosen file isn't a catalogue", async () => {
    const junk = path.join(dir, "junk.lrcat");
    writeFileSync(junk, "not a database");
    const other = path.join(dir, "plain.lrcat");
    const o = new DatabaseSync(other);
    o.exec("CREATE TABLE t (x INTEGER)");
    o.close();
    // A 400, so the app's error handler shows its message rather than "Internal server error".
    for (const file of [junk, other])
      await expect(readCatalogTree(file)).rejects.toMatchObject({
        statusCode: 400,
        message: expect.stringMatching(/isn't a Lightroom Classic catalogue/),
      });
    expect((await call("POST", "/api/lightroom/preview", { path: junk })).statusCode).toBe(200);
    let status: { running: boolean; error?: string } = { running: true };
    for (let i = 0; i < 100 && status.running; i++) {
      await new Promise((r) => setTimeout(r, 20));
      status = (await call("GET", "/api/lightroom/preview")).json();
    }
    expect(status.error).toMatch(/isn't a Lightroom Classic catalogue/);
  });

  it("answers a preview with the catalogue path as chosen, through a symlinked folder too", async () => {
    build(path.join(dir, "linked.lrcat"));
    const link = path.join(dir, "..", `${path.basename(dir)}-link`);
    symlinkSync(dir, link);
    try {
      const chosen = path.join(link, "linked.lrcat");
      expect((await call("POST", "/api/lightroom/preview", { path: chosen })).statusCode).toBe(200);
      let status: { running: boolean; result?: { path: string } } = { running: true };
      for (let i = 0; i < 100 && status.running; i++) {
        await new Promise((r) => setTimeout(r, 20));
        status = (await call("GET", "/api/lightroom/preview")).json();
      }
      expect(status.result?.path).toBe(chosen);
    } finally {
      rmSync(link);
    }
  });

  it("imports only the chosen photos and their pairs, not the rest of their folders", async () => {
    const trip = path.join(dir, "trip");
    mkdirSync(path.join(trip, "sub"), { recursive: true });
    for (const name of ["A.jpg", "A.CR3", "B.jpg", "C.jpg", "D.jpg", "E.jpg", "sub/F.jpg"])
      writeFileSync(path.join(trip, name), "x");
    const file = path.join(dir, "picks.lrcat");
    build(file, (lr) => {
      lr.exec(`INSERT INTO AgLibraryRootFolder VALUES (3, '${trip}/', 'trip');
        INSERT INTO AgLibraryFolder VALUES (40, '', 3), (41, 'sub/', 3);
        INSERT INTO AgLibraryCollection VALUES (40, 'Picks', NULL, 'com.adobe.ag.library.collection');`);
      ["A", "B", "C", "D", "E", "F"].forEach((name, i) => {
        lr.exec(`INSERT INTO AgLibraryFile VALUES (${40 + i}, '${name}', 'jpg', ${name === "F" ? 41 : 40})`);
        lr.exec(`INSERT INTO Adobe_images VALUES (${40 + i}, 0, 0, NULL, '2024-08-01T10:00:00', ${40 + i}, NULL)`);
      });
      lr.exec(`INSERT INTO AgLibraryCollectionImage VALUES (40, 40, 40), (41, 40, 41)`);
    });
    const { listManagedFiles } = await import("../../library/reimport.js");
    const names = (files: string[]) => files.map((f) => path.relative(trip, f)).sort();

    // A collection of 2 in a folder of 5: the 2, and A's RAW beside it.
    const collection = { folders: [], subfolders: false, collections: [40] };
    await call("POST", "/api/lightroom/scope", { path: file, scope: collection });
    expect((await call("POST", "/api/lightroom/preview", { path: file })).statusCode).toBe(200);
    for (let i = 0; i < 200 && (await call("GET", "/api/lightroom/preview")).json().running; i++)
      await new Promise((r) => setTimeout(r, 20));
    expect((await call("POST", "/api/lightroom/import-all", { path: file, folders: [trip] })).statusCode).toBe(200);
    expect(names(inPlace.files[trip])).toEqual(["A.jpg", "B.jpg"]);
    const picked = await listManagedFiles(trip, undefined, inPlace.files[trip]);
    expect([names(picked.jpegs), names(picked.raws)]).toEqual([["A.jpg", "B.jpg"], ["A.CR3"]]);

    // The folder without its subfolders leaves sub/F.jpg out.
    const set = await readCatalog(file, USER, { folders: [`${trip}/`], subfolders: false, collections: [] });
    const own = await listManagedFiles(trip, undefined, set.addFiles![set.addFolders[0]]);
    expect(names(own.jpegs)).toEqual(["A.jpg", "B.jpg", "C.jpg", "D.jpg", "E.jpg"]);
    // Nothing chosen imports the folders whole.
    expect((await readCatalog(file, USER)).addFiles).toBeNull();
    await db.query(`DELETE FROM install_settings WHERE key = 'lightroom_import_all'`);
  });

  it("imports the folders, then applies every mark once they're in, after a restart too", async () => {
    const file = path.join(dir, "all.lrcat");
    build(file);
    const verdict = async () =>
      (
        await db.query<{ cull_verdict: string | null; quality_rating: number | null }>(
          `SELECT cull_verdict, quality_rating FROM captures WHERE id = $1`,
          [capture2],
        )
      ).rows[0];
    const gone = path.join(dir, "unplugged");
    expect((await call("POST", "/api/lightroom/import-all", { path: file, folders: [gone] })).statusCode).toBe(400);

    inPlace.pending = 1;
    inPlace.queued = [];
    // A Windows catalogue's drive letter on this computer is skipped like a missing drive.
    expect(
      (await call("POST", "/api/lightroom/import-all", { path: file, folders: [dir, gone, "E:/Photos"] })).statusCode,
    ).toBe(200);
    expect(inPlace.queued).toEqual([[dir]]);
    expect((await call("GET", "/api/lightroom/import-all")).json()).toEqual({ waiting: true, path: file });
    // Nothing applied while the import is still going.
    expect((await verdict()).cull_verdict).toBeNull();
    const { applyAfterImport } = await import("./routes.js");
    await applyAfterImport();
    expect((await call("GET", "/api/lightroom/import-all")).json()).toEqual({ waiting: false, path: null });
    const status = (await call("GET", "/api/lightroom/apply")).json();
    expect(status.error).toBeNull();
    // Lightroom's reject lands; capture1's own rating (2) wins over Lightroom's 5.
    expect((await verdict()).cull_verdict).toBe("reject");
    expect(
      (await db.query(`SELECT quality_rating FROM captures WHERE id = $1`, [capture1])).rows[0].quality_rating,
    ).toBe(2);
    expect((await call("POST", "/api/lightroom/undo", { path: file })).statusCode).toBe(200);
    expect((await verdict()).cull_verdict).toBeNull();

    // As after a restart: the follow-up was saved, and starting again applies it.
    await db.query(
      `INSERT INTO install_settings (key, value) VALUES ('lightroom_import_all', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify({ userId: USER, path: file, at: 1 })],
    );
    await applyAfterImport();
    expect((await verdict()).cull_verdict).toBe("reject");
    expect((await call("POST", "/api/lightroom/undo", { path: file })).statusCode).toBe(200);
  }, 30_000);

  it("reads a 100,000-photo catalogue well inside a minute", async () => {
    const file = path.join(dir, "big.lrcat");
    build(file, (lr) => {
      lr.exec("BEGIN");
      const file = lr.prepare("INSERT INTO AgLibraryFile VALUES (?, ?, 'CR3', 1)");
      const image = lr.prepare("INSERT INTO Adobe_images VALUES (?, 3, 0, NULL, '2024-06-01T10:00:00', ?, NULL)");
      for (let i = 10; i < 100_010; i++) {
        file.run(i, `BIG_${i}`);
        image.run(i, i);
      }
      lr.exec("COMMIT");
    });
    const started = Date.now();
    const set = await readCatalog(file, USER);
    expect(set.total).toBe(100_003);
    expect((await readCatalogTree(file)).folders[0].total).toBe(100_003);
    expect(Date.now() - started).toBeLessThan(60_000);
  }, 120_000);
});
