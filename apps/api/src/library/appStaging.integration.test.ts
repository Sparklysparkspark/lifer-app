// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// A connected app's folder is staged in Lifer's data folder, never the library, and only what Lifer
// has or left out on purpose is cleared away; a photo that failed waits on Review. An unplugged
// library's photos wait on this computer. The old staging folder in the library is tidied once.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ExifTool, type WriteTags } from "exiftool-vendored";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000232";
const OWL = "eeeeeeee-0000-4000-8000-0000000023a1";
const ALPHA = "eeeeeeee-0000-4000-8000-0000000023b1";
const BETA = "eeeeeeee-0000-4000-8000-0000000023c1";
const SPECIES = [OWL, ALPHA, BETA];
const trash = { dir: "" };
const fake = { failing: true };

vi.mock("../lib/originalsWrite.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/originalsWrite.js")>()),
  moveToSystemTrash: async (files: string[]) => {
    for (const f of files) renameSync(f, path.join(trash.dir, path.basename(f)));
  },
}));
// One photo whose filing fails, as a full or failing disk would.
vi.mock("../uploads/common.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../uploads/common.js")>();
  return {
    ...real,
    fileIntoMainLibrary: (...args: Parameters<typeof real.fileIntoMainLibrary>) => {
      if (fake.failing && path.basename(args[0]) === "broken.jpg") throw new Error("The disk said no");
      return real.fileIntoMainLibrary(...args);
    },
  };
});

describe.skipIf(!url)("app import staging", () => {
  let db: pg.Pool;
  let dataDir: string;
  let library: string;
  let appData: string;
  let appDir: string;
  let exiftool: ExifTool;
  let routes: typeof import("./routes.js");
  let staging: typeof import("./appStaging.js");

  async function photo(file: string, shade: number, tags: string[], more: WriteTags = {}) {
    mkdirSync(path.dirname(file), { recursive: true });
    await sharp({ create: { width: 48, height: 32, channels: 3, background: { r: shade, g: 90, b: 60 } } })
      .jpeg()
      .toFile(file);
    await exiftool.write(file, { "XMP-dc:Subject": tags, ...more } as WriteTags, {
      writeArgs: ["-overwrite_original"],
    });
    return file;
  }
  const refsOf = async (name: string) =>
    (
      await db.query<{ ref: string }>(`SELECT ref FROM originals WHERE user_id = $1 AND ref LIKE $2`, [
        USER,
        `%${name}`,
      ])
    ).rows.map((r) => r.ref);
  const idle = async () => {
    while (routes.folderImportProgress(USER).running) await new Promise((r) => setTimeout(r, 50));
  };
  const stagingRoots = () =>
    (existsSync(staging.APP_IMPORTS_DIR) ? readdirSync(staging.APP_IMPORTS_DIR) : []).map((n) =>
      path.join(staging.APP_IMPORTS_DIR, n),
    );

  async function cleanup() {
    await db.query(`DELETE FROM set_aside_files WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM filing_queue WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [SPECIES]);
    await db.query(`DELETE FROM install_settings WHERE key = 'legacy_app_imports_tidied'`);
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-app-staging-"));
    library = path.join(dataDir, "library");
    appData = path.join(dataDir, "app-data");
    appDir = path.join(dataDir, "App folder");
    trash.dir = path.join(dataDir, "Trash");
    for (const d of [library, appData, trash.dir]) mkdirSync(d, { recursive: true });
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = library;
    process.env.APP_DATA_DIR = appData;
    process.env.SINGLE_USER_MODE = "1";
    db = new pg.Pool({ connectionString: url });
    exiftool = new ExifTool();
    routes = await import("./routes.js");
    staging = await import("./appStaging.js");
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'app-staging@test', 'x')`, [USER]);
    for (const [id, gbif, name, common] of [
      [OWL, 923201, "Stagus owlus", "Staging Test Owl"],
      [ALPHA, 923202, "Stagus alphus", "Staging Test Squirrel"],
      [BETA, 923203, "Stagus betus", "Staging Test Squirrel"],
    ])
      await db.query(
        `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, $2, $3, $4, 'aves')`,
        [id, gbif, name, common],
      );
    // Already in Lifer, left where it is.
    const had = await photo(path.join(dataDir, "Earlier", "had.jpg"), 10, ["Staging Test Owl"]);
    expect(routes.startWatchedFolderScan(USER, path.dirname(had))).toBe(true);
    await idle();

    await photo(path.join(appDir, "Birds", "owl.jpg"), 20, ["Staging Test Owl"]);
    copyFileSync(had, path.join(appDir, "Birds", "had.jpg"));
    writeFileSync(path.join(appDir, "Birds", "had.xmp"), "<x/>");
    writeFileSync(path.join(appDir, "Birds", "._owl.jpg"), "macOS resource fork");
    await photo(path.join(appDir, "Birds", "broken.jpg"), 25, ["Staging Test Owl"]);
    await photo(path.join(appDir, "Rejects", "reject.jpg"), 35, ["Staging Test Owl"], {
      "XMP-xmp:Rating": -1,
    } as WriteTags);
    // Tagged with a name two species share: set aside for Review.
    await photo(path.join(appDir, "Unsure", "squirrel.jpg"), 30, ["Staging Test Squirrel"]);
    mkdirSync(path.join(appDir, "Empty", "Deeper"), { recursive: true });
  }, 60_000);

  afterAll(async () => {
    if (db) {
      await cleanup();
      await db.end();
    }
    await exiftool?.end();
    const { closeExiftool } = await import("../uploads/exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("stages in Lifer's data folder and keeps only what's waiting on Review", async () => {
    expect(routes.startFolderImport(USER, appDir, true, null)).not.toBeNull();
    await idle();
    expect(routes.folderImportProgress(USER)).toMatchObject({ imported: 1, alreadyHad: 1, skipped: 1, needReview: 2 });

    expect(existsSync(path.join(library, "Imported by apps"))).toBe(false);
    const [root] = stagingRoots();
    expect(path.basename(root)).toMatch(/^App folder \d+$/);
    // The duplicate and its sidecar, the reject, a resource fork and empty folders are gone; the
    // set-aside photo and the one that failed stay.
    expect(readdirSync(root, { recursive: true }).sort()).toEqual([
      "Birds",
      path.join("Birds", "broken.jpg"),
      "Unsure",
      path.join("Unsure", "squirrel.jpg"),
    ]);
    const failed = await db.query<{ status: string; error: string }>(
      `SELECT status, error FROM set_aside_files WHERE user_id = $1 AND path LIKE '%broken.jpg'`,
      [USER],
    );
    expect(failed.rows).toEqual([{ status: "unrecognized", error: "The disk said no" }]);
    const owl = await db.query<{ ref: string }>(
      `SELECT o.ref FROM originals o JOIN captures_all c ON c.id = o.capture_id WHERE c.user_id = $1 AND c.species_id = $2 AND o.ref LIKE '%owl.jpg'`,
      [USER, OWL],
    );
    expect(owl.rows[0].ref.startsWith(library + path.sep)).toBe(true);
    // The app's own folder is never touched.
    expect(readdirSync(path.join(appDir, "Birds")).sort()).toEqual([
      "._owl.jpg",
      "broken.jpg",
      "had.jpg",
      "had.xmp",
      "owl.jpg",
    ]);
  }, 60_000);

  it("clears a staged photo once it's imported from Review, and files a failed one on the next try", async () => {
    const [root] = stagingRoots();
    const row = await db.query<{ id: string }>(
      `SELECT id FROM set_aside_files WHERE user_id = $1 AND path LIKE '%squirrel.jpg'`,
      [USER],
    );
    const setAside = await import("./setAside.js");
    expect(await setAside.importAs(USER, [row.rows[0].id], ALPHA)).toEqual({ imported: 1, gone: 0 });
    expect(readdirSync(root, { recursive: true }).sort()).toEqual(["Birds", path.join("Birds", "broken.jpg")]);

    fake.failing = false;
    expect(await setAside.retrySetAside()).toEqual({ imported: 1 });
    expect((await refsOf("broken.jpg"))[0].startsWith(library + path.sep)).toBe(true);
    expect(stagingRoots()).toEqual([]);
  }, 60_000);

  it("sweeps day-old leftovers only when Lifer has their bytes, never trashing one it doesn't", async () => {
    const dir = path.join(staging.APP_IMPORTS_DIR, "Cut short 1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "stray.jpg"), "a photo Lifer never got");
    copyFileSync((await refsOf("owl.jpg"))[0], path.join(dir, "copy.jpg"));
    await staging.sweepAppImports();
    expect(readdirSync(dir).sort()).toEqual(["copy.jpg", "stray.jpg"]);
    await staging.sweepAppImports(0);
    expect(readdirSync(dir)).toEqual(["stray.jpg"]);
    expect(readdirSync(trash.dir)).toEqual([]);
    rmSync(dir, { recursive: true });
  });

  it("holds an app's photos on this computer while a library drive it has seen is unplugged", async () => {
    const { writeLocalSettings } = await import("@lifer/core/localSettings.js");
    const { setMountParentCheck } = await import("@lifer/core/lib/libraryFolder.js");
    const { LOCAL_HOLD_DIR } = await import("../uploads/managedFolders.js");
    const { processFilingQueue } = await import("../uploads/filingQueue.js");
    // The folder above the library stands in for where its drive mounted.
    setMountParentCheck((d) => d === dataDir);
    writeLocalSettings({ librarySeen: library });
    const later = path.join(dataDir, "Later");
    await photo(path.join(later, "heron.jpg"), 50, ["Staging Test Owl"]);
    renameSync(library, `${library}-off`);
    try {
      expect(routes.startFolderImport(USER, later, true, null)).not.toBeNull();
      await idle();
      expect(routes.folderImportProgress(USER)).toMatchObject({ imported: 1, needReview: 0 });
      expect((await refsOf("heron.jpg"))[0].startsWith(LOCAL_HOLD_DIR + path.sep)).toBe(true);
      expect(existsSync(library)).toBe(false);
      expect(stagingRoots()).toEqual([]);
    } finally {
      renameSync(`${library}-off`, library);
      setMountParentCheck(null);
      writeLocalSettings({ librarySeen: undefined });
    }
    await processFilingQueue();
    expect((await refsOf("heron.jpg"))[0].startsWith(library + path.sep)).toBe(true);
  }, 60_000);

  it("tidies the old staging folder in the library once: only copies Lifer has and empty folders", async () => {
    const legacy = path.join(library, "Imported by apps");
    const filed = await db.query<{ ref: string }>(
      `SELECT o.ref FROM originals o JOIN captures_all c ON c.id = o.capture_id WHERE c.species_id = $1 AND c.user_id = $2`,
      [ALPHA, USER],
    );
    mkdirSync(path.join(legacy, "Old 1"), { recursive: true });
    copyFileSync(filed.rows[0].ref, path.join(legacy, "Old 1", "copy.jpg"));
    writeFileSync(path.join(legacy, "Old 1", "copy.xmp"), "<x/>");
    await photo(path.join(legacy, "Old 2", "unknown.jpg"), 40, []);
    mkdirSync(path.join(legacy, "Old 3", "Empty"), { recursive: true });

    await staging.tidyLegacyAppImports();
    expect(existsSync(path.join(trash.dir, "copy.jpg"))).toBe(true);
    expect(readdirSync(legacy, { recursive: true }).sort()).toEqual([
      "Old 1",
      path.join("Old 1", "copy.xmp"),
      "Old 2",
      path.join("Old 2", "unknown.jpg"),
    ]);
    // Once only.
    copyFileSync(filed.rows[0].ref, path.join(legacy, "Old 1", "again.jpg"));
    await staging.tidyLegacyAppImports();
    expect(existsSync(path.join(legacy, "Old 1", "again.jpg"))).toBe(true);
  }, 60_000);
});
