// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Photos a folder import can't settle are kept, tried again when matching changes, listed for the
// user, and imported as the species picked; a deleted file drops off and an unplugged one waits.
import { mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import { ExifTool, type WriteTags } from "exiftool-vendored";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { wildlifeOn } from "../testSupport/testModes.js";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000214";
const TOKEN = "lifer_test_set_aside_214";
const ALPHA = "eeeeeeee-0000-4000-8000-0000000002a1";
const BETA = "eeeeeeee-0000-4000-8000-0000000002b1";
const GAMMA = "eeeeeeee-0000-4000-8000-0000000002c1";
const DELTA = "eeeeeeee-0000-4000-8000-0000000002d1";
const SPECIES = [ALPHA, BETA, GAMMA, DELTA];
const SQUIRREL = "Setaside Test Squirrel";
const FINCH = "Setaside Twin Finch";

describe.skipIf(!url || !wildlifeOn)("set-aside photos", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let cookieName: string;
  let exiftool: ExifTool;
  let routes: typeof import("./routes.js");
  let setAside: typeof import("./setAside.js");
  const files: Record<string, string> = {};

  const call = (method: "GET" | "POST", route: string, payload?: unknown) =>
    app.inject({ method, url: route, payload: payload as object, cookies: { [cookieName]: TOKEN } });

  const rows = async () =>
    (
      await db.query<{ path: string; status: string; scientific_names: string[]; matcher_version: number }>(
        `SELECT path, status, scientific_names, matcher_version FROM set_aside_files WHERE user_id = $1 ORDER BY path`,
        [USER],
      )
    ).rows;
  const capturesOf = async (speciesId: string) =>
    (await db.query(`SELECT 1 FROM captures_all WHERE user_id = $1 AND species_id = $2`, [USER, speciesId])).rows
      .length;

  async function photo(file: string, shade: number, tags: string[]) {
    mkdirSync(path.dirname(file), { recursive: true });
    await sharp({ create: { width: 48, height: 32, channels: 3, background: { r: shade, g: 90, b: 60 } } })
      .jpeg()
      .toFile(file);
    if (tags.length)
      await exiftool.write(file, { "XMP-dc:Subject": tags } as WriteTags, { writeArgs: ["-overwrite_original"] });
    return file;
  }

  async function walk(folder: string) {
    expect(routes.startWatchedFolderScan(USER, folder)).toBe(true);
    while (routes.folderImportProgress(USER).running) await new Promise((r) => setTimeout(r, 50));
  }

  // A matcher bump: every row was tried with the version before this one.
  const bumpMatcher = () => db.query(`UPDATE set_aside_files SET matcher_version = matcher_version - 1`);

  async function cleanup() {
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [SPECIES]);
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-set-aside-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = path.join(dataDir, "library");
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    exiftool = new ExifTool();
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    routes = await import("./routes.js");
    setAside = await import("./setAside.js");
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'set-aside@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    // Two pairs of species sharing a common name: a photo tagged with it could be either.
    for (const [id, gbif, name, common] of [
      [ALPHA, 921401, "Testus alphus", SQUIRREL],
      [BETA, 921402, "Testus betus", SQUIRREL],
      [GAMMA, 921403, "Testus gammus", FINCH],
      [DELTA, 921404, "Testus deltus", FINCH],
    ])
      await db.query(
        `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, $2, $3, $4, 'aves')`,
        [id, gbif, name, common],
      );

    files.squirrel = await photo(path.join(dataDir, "Trip", "squirrel.jpg"), 10, [SQUIRREL]);
    files.deleted = await photo(path.join(dataDir, "Trip", "deleted.jpg"), 20, [SQUIRREL]);
    files.finch = await photo(path.join(dataDir, "Trip", "finch.jpg"), 30, [FINCH]);
    files.untagged = await photo(path.join(dataDir, "Trip", "untagged.jpg"), 40, []);
    files.onDrive = await photo(path.join(dataDir, "Drive", "Cards", "drive.jpg"), 50, [SQUIRREL]);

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
    await exiftool?.end();
    const { closeExiftool } = await import("../uploads/exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("keeps the photos an import couldn't settle", async () => {
    await walk(path.join(dataDir, "Trip"));
    await walk(path.join(dataDir, "Drive"));
    expect((await rows()).map((r) => [path.basename(r.path), r.status, r.scientific_names.sort()])).toEqual([
      ["drive.jpg", "ambiguous", ["Testus alphus", "Testus betus"]],
      ["deleted.jpg", "ambiguous", ["Testus alphus", "Testus betus"]],
      ["finch.jpg", "ambiguous", ["Testus deltus", "Testus gammus"]],
      ["squirrel.jpg", "ambiguous", ["Testus alphus", "Testus betus"]],
      ["untagged.jpg", "unrecognized", []],
    ]);
  }, 60_000);

  it("lists them with the species each could be", async () => {
    const res = await call("GET", "/api/library/set-aside");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(5);
    const finch = body.files.find((f: { path: string }) => f.path === files.finch);
    expect(finch).toMatchObject({ status: "ambiguous", keywords: [FINCH], matchedTags: [FINCH] });
    expect(finch.candidates.map((c: { id: string }) => c.id).sort()).toEqual([DELTA, GAMMA].sort());
    expect(await setAside.setAsideCount(USER)).toBe(5);
    // The next page by path, whatever was settled before it.
    const next = (await call("GET", `/api/library/set-aside?after=${encodeURIComponent(files.finch)}`)).json();
    expect(next.files.map((f: { path: string }) => f.path)).toEqual([files.squirrel, files.untagged]);
  });

  it("tries them again after a matcher change: imports what settles, drops what's gone, waits for unplugged drives", async () => {
    rmSync(files.deleted);
    renameSync(path.join(dataDir, "Drive"), path.join(dataDir, "Drive unplugged"));
    // An unmounted Linux mount point: the root is still there, empty.
    mkdirSync(path.join(dataDir, "Drive"));
    // Only one squirrel now goes by that name, as a rules change would settle it.
    await db.query(`UPDATE species SET common_name = 'Setaside Other Squirrel' WHERE id = $1`, [BETA]);

    // Tried with the current rules already: nothing to do.
    expect(await setAside.retrySetAside()).toEqual({ imported: 0 });
    expect(await capturesOf(ALPHA)).toBe(0);

    await bumpMatcher();
    expect(await setAside.retrySetAside()).toEqual({ imported: 1 });
    expect(await capturesOf(ALPHA)).toBe(1);
    const { MATCHER_VERSION } = await import("../species/matchByKeywords.js");
    expect((await rows()).map((r) => [path.basename(r.path), r.matcher_version])).toEqual([
      ["drive.jpg", MATCHER_VERSION - 1],
      ["finch.jpg", MATCHER_VERSION],
      ["untagged.jpg", MATCHER_VERSION],
    ]);

    // The drive is back: its photo is tried then.
    rmdirSync(path.join(dataDir, "Drive"));
    renameSync(path.join(dataDir, "Drive unplugged"), path.join(dataDir, "Drive"));
    expect(await setAside.retrySetAside()).toEqual({ imported: 1 });
    expect(await capturesOf(ALPHA)).toBe(2);
    expect((await rows()).map((r) => path.basename(r.path))).toEqual(["finch.jpg", "untagged.jpg"]);
  }, 60_000);

  it("imports a photo as the species picked, and hides one ignored", async () => {
    const list = (await call("GET", "/api/library/set-aside")).json();
    expect(list.total).toBe(2);
    const finch = list.files.find((f: { path: string }) => f.path === files.finch);
    const picked = await call("POST", "/api/library/set-aside/import", { ids: [finch.id], speciesId: GAMMA });
    expect([picked.statusCode, picked.json()]).toEqual([200, { imported: 1, gone: 0 }]);
    expect(await capturesOf(GAMMA)).toBe(1);
    // One deleted since it was listed is counted apart: it drops off rather than coming back.
    const deleted = path.join(dataDir, "Trip", "deleted-since.jpg");
    const ctx = {
      root: path.join(dataDir, "Trip"),
      volumeContext: null,
      organize: false,
      foreign: true,
      cullOption: "skip" as const,
    };
    await setAside.noteOutcome(
      USER,
      deleted,
      { status: "unrecognized", candidates: [], contentHash: "gone-since" },
      ctx,
      await setAside.currentVersions(),
    );
    const goneRow = await db.query<{ id: string }>(`SELECT id FROM set_aside_files WHERE path = $1`, [deleted]);
    const gone = await call("POST", "/api/library/set-aside/import", { ids: [goneRow.rows[0].id], speciesId: GAMMA });
    expect(gone.json()).toEqual({ imported: 0, gone: 1 });

    const untagged = list.files.find((f: { path: string }) => f.path === files.untagged);
    const ignored = await call("POST", "/api/library/ignore", { contentHash: untagged.contentHash });
    expect(ignored.statusCode).toBe(200);
    expect((await call("GET", "/api/library/set-aside")).json()).toEqual({
      total: 0,
      files: [],
      leftOut: { notWildlife: 0, maybeWildlife: 0 },
      ignored: 1,
      ignoredFolders: 0,
    });
    // Listed apart, and neither a scan nor a retry brings it back.
    await walk(path.join(dataDir, "Trip"));
    await bumpMatcher();
    await setAside.retrySetAside();
    expect(await setAside.setAsideCount(USER)).toBe(0);
    const hidden = (await call("GET", "/api/library/set-aside?kind=ignored")).json();
    expect(hidden.files.map((f: { path: string }) => f.path)).toEqual([files.untagged]);
  }, 60_000);

  it("brings an ignored photo back with Stop ignoring", async () => {
    const bad = await call("POST", "/api/library/set-aside/unignore", {});
    expect(bad.statusCode).toBe(400);
    const [hidden] = (await call("GET", "/api/library/set-aside?kind=ignored")).json().files;
    const res = await call("POST", "/api/library/set-aside/unignore", { ids: [hidden.id] });
    expect([res.statusCode, res.json()]).toEqual([200, { ok: true }]);
    const back = (await call("GET", "/api/library/set-aside")).json();
    expect([back.ignored, back.files.map((f: { path: string }) => f.path)]).toEqual([0, [files.untagged]]);

    // All matching a filter.
    await call("POST", "/api/library/ignore", { contentHash: hidden.contentHash });
    await call("POST", "/api/library/set-aside/unignore", { all: true, q: "Elsewhere" });
    expect((await call("GET", "/api/library/set-aside")).json().ignored).toBe(1);
    await call("POST", "/api/library/set-aside/unignore", { all: true, q: "untagged" });
    expect((await call("GET", "/api/library/set-aside")).json().ignored).toBe(0);

    // All clears ignored files Lifer has no row for too, so a scan offers them again.
    await call("POST", "/api/library/ignore", { contentHash: "no-row-hash" });
    await call("POST", "/api/library/set-aside/unignore", { all: true });
    const left = await db.query(`SELECT 1 FROM ignored_library_files WHERE user_id = $1`, [USER]);
    expect(left.rows).toEqual([]);
  });

  it("acts on every photo like one in its folder, past the first page: imports in the background, or ignores", async () => {
    const root = path.join(dataDir, "Big");
    const ctx = { root, volumeContext: null, organize: false, foreign: true, cullOption: "skip" as const };
    const versions = await setAside.currentVersions();
    const note = async (name: string, shade: number, scientificNames: string[]) => {
      const file = path.join(root, name);
      mkdirSync(root, { recursive: true });
      // Noise, so no two look alike and none is taken for another's copy.
      await sharp({
        create: {
          width: 48,
          height: 32,
          channels: 3,
          background: "#000",
          noise: { type: "gaussian", mean: shade, sigma: 60 },
        },
      })
        .jpeg()
        .toFile(file);
      const outcome = { status: "ambiguous" as const, scientificNames, candidates: [], contentHash: `big-${name}` };
      await setAside.noteOutcome(USER, file, outcome, ctx, versions);
    };
    for (let i = 0; i < 60; i++)
      await note(`a${String(i).padStart(2, "0")}.jpg`, i, ["Testus gammus", "Testus deltus"]);
    // Another answer in the same folder: not like them.
    await note("b1.jpg", 200, ["Testus alphus", "Testus betus"]);
    await note("b2.jpg", 201, ["Testus betus", "Testus alphus"]);

    const list = (await call("GET", "/api/library/set-aside?q=Big")).json();
    expect(list.files).toHaveLength(50);
    expect(list.files[0].groupSize).toBe(60);
    expect(new Set(list.files.map((f: { groupKey: string }) => f.groupKey)).size).toBe(1);
    const before = await capturesOf(GAMMA);
    const waiting = await setAside.setAsideCount(USER);
    const res = await call("POST", "/api/library/set-aside/import", { like: list.files[0].id, speciesId: GAMMA });
    expect([res.statusCode, res.json()]).toEqual([200, { imported: 0, gone: 0, queued: 60 }]);
    // No scan starts under the background import, which would race it for the same files.
    expect(setAside.setAsideImporting()).toBe(true);
    expect(routes.startWatchedFolderScan(USER, root)).toBe(false);
    // Gone from the list and the count at once, while they import.
    const after = (await call("GET", "/api/library/set-aside?q=Big")).json();
    expect(after.files.map((f: { path: string }) => path.basename(f.path))).toEqual(["b1.jpg", "b2.jpg"]);
    expect(after.files[0].groupSize).toBe(2);
    // The same species named in another order is still one group, and not the first one.
    expect(after.files[0].groupKey).toBe(after.files[1].groupKey);
    expect(after.files[0].groupKey).not.toBe(list.files[0].groupKey);
    expect(await setAside.setAsideCount(USER)).toBe(waiting - 60);
    const filed = async () =>
      (await db.query(`SELECT 1 FROM originals WHERE user_id = $1 AND ref LIKE $2`, [USER, `${root}/a%`])).rows.length;
    await vi.waitFor(async () => expect(await filed()).toBe(60), { timeout: 90_000, interval: 250 });
    expect(await capturesOf(GAMMA)).toBe(before + 60);
    await vi.waitFor(() => expect(setAside.setAsideImporting()).toBe(false), { timeout: 10_000 });

    const ignored = await call("POST", "/api/library/ignore", { like: after.files[0].id });
    expect(ignored.statusCode).toBe(200);
    expect(await setAside.setAsideCount(USER)).toBe(waiting - 62);
    expect((await call("POST", "/api/library/ignore", {})).statusCode).toBe(400);
  }, 120_000);

  it("imports the rest when one picked photo fails", async () => {
    const root = path.join(dataDir, "Mixed");
    mkdirSync(root, { recursive: true });
    const ctx = { root, volumeContext: null, organize: false, foreign: true, cullOption: "skip" as const };
    const versions = await setAside.currentVersions();
    const good = await photo(path.join(root, "good.jpg"), 77, []);
    const bad = path.join(root, "bad.jpg");
    writeFileSync(bad, "not a jpeg");
    for (const file of [bad, good])
      await setAside.noteOutcome(
        USER,
        file,
        { status: "unrecognized", candidates: [], contentHash: `mixed-${path.basename(file)}` },
        ctx,
        versions,
      );
    const ids = (
      await db.query<{ id: string }>(`SELECT id FROM set_aside_files WHERE path LIKE $1`, [`${root}/%`])
    ).rows.map((r) => r.id);
    expect(await setAside.importAs(USER, ids, GAMMA)).toEqual({ imported: 1, gone: 0 });
    // Scans wait from the moment All like this starts looking for the photos, not only once they import.
    const looking = setAside.importLike(USER, "eeeeeeee-0000-4000-8000-0000000002ff", GAMMA);
    expect(setAside.setAsideImporting()).toBe(true);
    expect(await looking).toBe(0);
    expect(setAside.setAsideImporting()).toBe(false);
  }, 60_000);
});
