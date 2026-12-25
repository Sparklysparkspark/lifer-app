// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// A folder import leaves out photos with no wildlife: not filed, not set aside for review, kept
// quietly so a rescan doesn't check them again, and imported anyway when the person asks.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import { ExifTool, type WriteTags } from "exiftool-vendored";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { wildlifeAlone } from "../testSupport/testModes.js";

// No models in tests: the photo's red channel stands in for what the check would see.
const checks = vi.hoisted(() => ({ count: 0 }));
vi.mock("@lifer/core/species/textEmbedding.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isTextModelDownloaded: () => true,
}));
vi.mock("@lifer/core/species/embeddings.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  computeEmbedding: async () => [1, 0, 0],
}));
vi.mock("../species/wildlifeCheck.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkSubject: async (bytes: Buffer) => {
    checks.count++;
    const red = (await sharp(bytes).raw().toBuffer())[0];
    if (red < 100) return { notWildlife: { looksLike: "a landscape" }, invertebrate: null };
    if (red < 200)
      return { notWildlife: null, invertebrate: null, maybeNotWildlife: { looksLike: "a landscape", share: 0.6 } };
    return { notWildlife: null, invertebrate: null, animalEvidence: true };
  },
}));

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000216";
const TOKEN = "lifer_test_not_wildlife_216";
const SPECIES = "eeeeeeee-0000-4000-8000-0000000216a1";

describe.skipIf(!url || !wildlifeAlone)("photos without wildlife", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let cookieName: string;
  let exiftool: ExifTool;
  let routes: typeof import("./routes.js");
  let setAside: typeof import("./setAside.js");

  const call = (method: "GET" | "POST", route: string, payload?: unknown) =>
    app.inject({ method, url: route, payload: payload as object, cookies: { [cookieName]: TOKEN } });
  const rows = async () =>
    (
      await db.query<{ name: string; status: string; looks_like: string | null; wildlife_checked: boolean }>(
        `SELECT regexp_replace(path, '^.*/', '') AS name, status, looks_like, wildlife_checked
           FROM set_aside_files WHERE user_id = $1 ORDER BY path`,
        [USER],
      )
    ).rows;

  async function photo(name: string, red: number, tags: string[] = []) {
    const file = path.join(dataDir, "Card", name);
    mkdirSync(path.dirname(file), { recursive: true });
    await sharp({ create: { width: 48, height: 32, channels: 3, background: { r: red, g: 90, b: 60 } } })
      .jpeg()
      .toFile(file);
    if (tags.length)
      await exiftool.write(file, { "XMP-dc:Subject": tags } as WriteTags, { writeArgs: ["-overwrite_original"] });
  }

  async function walk() {
    expect(routes.startWatchedFolderScan(USER, path.join(dataDir, "Card"))).toBe(true);
    while (routes.folderImportProgress(USER).running) await new Promise((r) => setTimeout(r, 50));
    return routes.folderImportProgress(USER);
  }

  async function cleanup() {
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-not-wildlife-"));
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
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'not-wildlife@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 921601, 'Testus silvestris', 'Notwild Test Heron', 'aves')`,
      [SPECIES],
    );
    await photo("family.jpg", 10);
    await photo("distant-bird.jpg", 150);
    await photo("bird.jpg", 250);
    // Its tag names a species: never checked, whatever it looks like.
    await photo("tagged.jpg", 10, ["Notwild Test Heron"]);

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

  it("leaves them out of the import and the review list, and says how many", async () => {
    const progress = await walk();
    expect(progress).toMatchObject({ imported: 1, notWildlife: 2, needReview: 1 });
    expect(checks.count).toBe(3);
    expect(await rows()).toEqual([
      { name: "bird.jpg", status: "unrecognized", looks_like: null, wildlife_checked: true },
      { name: "distant-bird.jpg", status: "maybe_wildlife", looks_like: "a landscape", wildlife_checked: false },
      { name: "family.jpg", status: "not_wildlife", looks_like: "a landscape", wildlife_checked: false },
    ]);
    expect(await setAside.setAsideCount(USER)).toBe(1);

    const review = (await call("GET", "/api/library/set-aside")).json();
    expect(review.total).toBe(1);
    expect(review.leftOut).toEqual({ notWildlife: 1, maybeWildlife: 1 });
    const sure = (await call("GET", "/api/library/set-aside?kind=notWildlife")).json();
    expect(sure.files.map((f: { looksLike: string }) => f.looksLike)).toEqual(["a landscape"]);
    expect((await call("GET", "/api/library/set-aside?kind=notWildlife&q=nothing_100%25")).json().total).toBe(0);
    expect((await call("GET", "/api/library/set-aside?kind=notWildlife&q=FAMILY")).json().total).toBe(1);
  });

  it("doesn't check them again on a rescan or a retry", async () => {
    await walk();
    await db.query(`UPDATE set_aside_files SET matcher_version = 0 WHERE user_id = $1`, [USER]);
    await setAside.retrySetAside();
    expect(checks.count).toBe(3);
    expect((await rows()).map((r) => r.status)).toEqual(["unrecognized", "maybe_wildlife", "not_wildlife"]);
  });

  it("imports one anyway, or a whole group, without checking again", async () => {
    const one = (await call("GET", "/api/library/set-aside?kind=notWildlife")).json().files[0];
    expect((await call("POST", "/api/library/set-aside/import-anyway", { ids: [one.id] })).json()).toEqual({
      queued: 1,
      batchId: expect.any(String),
    });
    expect((await call("POST", "/api/library/set-aside/import-anyway", { kind: "maybeWildlife" })).json()).toEqual({
      queued: 1,
      batchId: expect.any(String),
    });
    await setAside.retrySetAside();
    expect(checks.count).toBe(3);
    // No species in their tags and no GPS to suggest one: they wait for the person to pick.
    expect((await rows()).map((r) => [r.name, r.status, r.wildlife_checked])).toEqual([
      ["bird.jpg", "unrecognized", true],
      ["distant-bird.jpg", "unrecognized", true],
      ["family.jpg", "unrecognized", true],
    ]);
    expect(await setAside.setAsideCount(USER)).toBe(3);
    expect((await call("POST", "/api/library/set-aside/import-anyway", {})).statusCode).toBe(400);
  });

  it("undoes an import anyway: its photos go to the Trash and are left out again", async () => {
    await photo("dusk.jpg", 40);
    await walk();
    const dusk = (await call("GET", "/api/library/set-aside?kind=notWildlife")).json().files[0];
    expect(dusk.path).toMatch(/dusk\.jpg$/);
    // Tagged since, so importing it now files it as the heron.
    await exiftool.write(dusk.path, { "XMP-dc:Subject": ["Notwild Test Heron"] } as WriteTags, {
      writeArgs: ["-overwrite_original"],
    });
    const captures = async () =>
      (
        await db.query<{ id: string; trashed: boolean }>(
          `SELECT c.id, c.deleted_at IS NOT NULL AS trashed FROM captures_all c JOIN originals o ON o.capture_id = c.id
            WHERE o.user_id = $1 AND o.ref = $2`,
          [USER, dusk.path],
        )
      ).rows;

    const { batchId } = (await call("POST", "/api/library/set-aside/import-anyway", { ids: [dusk.id] })).json();
    await setAside.retrySetAside();
    const [made] = await captures();
    expect(made).toMatchObject({ trashed: false });

    expect((await call("POST", `/api/library/set-aside/import-anyway/${batchId}/undo`)).json()).toEqual({
      restored: 1,
      trashed: 1,
    });
    expect(await captures()).toEqual([{ id: made.id, trashed: true }]);
    expect(existsSync(dusk.path)).toBe(true);
    const leftOut = (await call("GET", "/api/library/set-aside?kind=notWildlife")).json();
    expect(leftOut.files.map((f: { id: string }) => f.id)).toEqual([dusk.id]);
    expect((await call("POST", `/api/library/set-aside/import-anyway/${batchId}/undo`)).statusCode).toBe(404);

    // Undone before its import ran: nothing is imported later. Several times, as the import starts in
    // the background and the undo can land at any point of that.
    for (let i = 0; i < 15; i++) {
      const again = (await call("POST", "/api/library/set-aside/import-anyway", { kind: "notWildlife" })).json();
      await new Promise((r) => setTimeout(r, i % 5));
      expect((await call("POST", `/api/library/set-aside/import-anyway/${again.batchId}/undo`)).json()).toMatchObject({
        restored: 1,
      });
      await setAside.retrySetAside();
      expect(await captures()).toEqual([{ id: made.id, trashed: true }]);
    }

    // Imported once more: the same photo comes back from the Trash.
    await call("POST", "/api/library/set-aside/import-anyway", { ids: [dusk.id] });
    await setAside.retrySetAside();
    expect(await captures()).toEqual([{ id: made.id, trashed: false }]);
    expect((await call("GET", "/api/library/set-aside?kind=notWildlife")).json().total).toBe(0);
  });

  it("undoing an import that moved a photo into the library puts the file back", async () => {
    await photo("moved.jpg", 30);
    await walk();
    const moved = (await call("GET", "/api/library/set-aside?kind=notWildlife")).json().files[0];
    expect(moved.path).toMatch(/moved\.jpg$/);
    await exiftool.write(moved.path, { "XMP-dc:Subject": ["Notwild Test Heron"] } as WriteTags, {
      writeArgs: ["-overwrite_original"],
    });
    // As if found by an import set to move photos into the library.
    await db.query(`UPDATE set_aside_files SET organize = true WHERE id = $1`, [moved.id]);
    const original = async () =>
      (
        await db.query<{ ref: string; managed: boolean }>(
          `SELECT o.ref, o.managed FROM originals o JOIN set_aside_import_batch_files b ON b.capture_id = o.capture_id
            WHERE b.set_aside_id = $1`,
          [moved.id],
        )
      ).rows[0];

    const { batchId } = (await call("POST", "/api/library/set-aside/import-anyway", { ids: [moved.id] })).json();
    await setAside.retrySetAside();
    const filed = await original();
    expect(filed).toMatchObject({ managed: true });
    expect(filed.ref.startsWith(process.env.DATA_DIR!)).toBe(true);
    expect(existsSync(moved.path)).toBe(false);

    await call("POST", `/api/library/set-aside/import-anyway/${batchId}/undo`);
    // Back where it was, and no longer Lifer's to delete when the Trash is emptied.
    expect(existsSync(moved.path)).toBe(true);
    expect(existsSync(filed.ref)).toBe(false);
    const [row] = (
      await db.query<{ ref: string; managed: boolean }>(
        `SELECT ref, managed FROM originals WHERE user_id = $1 AND ref = $2`,
        [USER, moved.path],
      )
    ).rows;
    expect(row).toEqual({ ref: moved.path, managed: false });
    const leftOut = (await call("GET", "/api/library/set-aside?kind=notWildlife")).json();
    expect(leftOut.files.map((f: { path: string }) => f.path)).toContain(moved.path);
  });
  it("leaves a photo already in Lifer out of Import all, so its undo can't trash it", async () => {
    const known = await db.query<{ id: string; content_hash: string }>(
      `SELECT c.id, o.content_hash FROM originals o JOIN captures c ON c.id = o.capture_id
        WHERE o.user_id = $1 AND o.ref LIKE '%tagged.jpg'`,
      [USER],
    );
    const left = await db.query<{ id: string }>(
      `SELECT id FROM set_aside_files WHERE user_id = $1 AND status = 'not_wildlife' LIMIT 1`,
      [USER],
    );
    // The same bytes as a photo in Lifer, left out from another folder.
    const copy = await db.query<{ id: string }>(
      `INSERT INTO set_aside_files SELECT (jsonb_populate_record(NULL::set_aside_files, to_jsonb(f) ||
         jsonb_build_object('id', gen_random_uuid(), 'path', f.path || '.copy', 'content_hash', $2::text))).*
         FROM set_aside_files f WHERE f.id = $1 RETURNING id`,
      [left.rows[0].id, known.rows[0].content_hash],
    );
    await call("POST", "/api/library/set-aside/import-anyway", { kind: "notWildlife" });
    const row = await db.query(`SELECT status, import_batch_id FROM set_aside_files WHERE id = $1`, [copy.rows[0].id]);
    expect(row.rows).toEqual([{ status: "not_wildlife", import_batch_id: null }]);
  });

  it("imports the same file once when two imports reach it at once", async () => {
    await photo("twice.jpg", 250, ["Notwild Test Heron"]);
    const { recoverJpeg } = await import("./reimport.js");
    const file = path.join(dataDir, "Card", "twice.jpg");
    const outcomes = await Promise.all([recoverJpeg(USER, file), recoverJpeg(USER, file)]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(["already-known", "recovered"]);
  });
});
