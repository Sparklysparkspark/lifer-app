// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database:
//   TEST_DATABASE_URL=postgres://lifer@127.0.0.1:55432/lifer npx vitest run captures
// Batch trash, emptying the trash (covers repointed, derivative files removed) and a species
// correction that carries the card framing and leaves the old species with nothing behind it.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { wildlifeOn } from "../testSupport/testModes.js";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000201";
const SPECIES_A = "eeeeeeee-0000-4000-8000-00000000000a";
const SPECIES_B = "eeeeeeee-0000-4000-8000-00000000000b";
// Photographed once, for collected status following the Trash.
const SPECIES_C = "eeeeeeee-0000-4000-8000-00000000000c";
const TOKEN = "lifer_test_trash_session_201";

describe.skipIf(!url || !wildlifeOn)("captures trash and reassign", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let appDataDir: string;
  let cookieName: string;
  const captures: string[] = [];
  const photos: string[] = [];
  let albumId: string;
  let linkedFile: string;

  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) =>
    app.inject({ method, url, payload: payload as object, cookies: { [cookieName]: TOKEN } });

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-trash-"));
    appDataDir = path.join(dataDir, "app-data");
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = appDataDir;
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { captureRoutes } = await import("./routes.js");

    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM albums WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'trash@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES
         ($1, 920101, 'Testus trashus', 'Trash Bird', 'aves'), ($2, 920102, 'Testus fixus', 'Fixed Bird', 'aves'),
         ($3, 920103, 'Testus solus', 'Lone Bird', 'aves')
       ON CONFLICT (id) DO NOTHING`,
      [SPECIES_A, SPECIES_B, SPECIES_C],
    );
    mkdirSync(path.join(appDataDir, "medium"), { recursive: true });
    for (let i = 0; i < 3; i++) {
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures (user_id, species_id, fingerprint, taken_at) VALUES ($1, $2, $3, now() - ($4 || ' days')::interval) RETURNING id`,
        [USER, SPECIES_A, `trash-${i}`, String(3 - i)],
      );
      const display = path.join(dataDir, `d${i}.webp`);
      writeFileSync(display, "x");
      const p = await db.query<{ id: string }>(
        `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, $2, '/nowhere/t.webp') RETURNING id`,
        [c.rows[0].id, display],
      );
      writeFileSync(path.join(appDataDir, "medium", `${p.rows[0].id}.webp`), "x");
      await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, c.rows[0].id]);
      captures.push(c.rows[0].id);
      photos.push(p.rows[0].id);
    }
    await db.query(
      `INSERT INTO user_species (user_id, species_id, state, cover_photo_id, first_collected) VALUES ($1, $2, 'collected', $3, CURRENT_DATE)`,
      [USER, SPECIES_A, photos[0]],
    );
    // Capture 0 has a JPEG Lifer stored in the library; capture 1 links a file it doesn't own.
    const storedDir = path.join(dataDir, "Birds", "Trash Bird");
    mkdirSync(storedDir, { recursive: true });
    writeFileSync(path.join(storedDir, "stored.jpg"), "x");
    const linkedDir = mkdtempSync(path.join(tmpdir(), "lifer-linked-"));
    writeFileSync(path.join(linkedDir, "linked.jpg"), "x");
    await db.query(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size) VALUES
         ($1, 'jpeg', 'path', $2, true, $5, 'trash-stored', 1), ($3, 'jpeg', 'path', $4, false, $5, 'trash-linked', 1)`,
      [captures[0], path.join(storedDir, "stored.jpg"), captures[1], path.join(linkedDir, "linked.jpg"), USER],
    );
    linkedFile = path.join(linkedDir, "linked.jpg");

    const album = await db.query<{ id: string }>(
      `INSERT INTO albums (user_id, name, cover_photo_id) VALUES ($1, 'Test', $2) RETURNING id`,
      [USER, photos[0]],
    );
    albumId = album.rows[0].id;
    await db.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2), ($1, $3)`, [
      albumId,
      captures[0],
      captures[2],
    ]);

    app = Fastify();
    await app.register(cookie);
    await app.register(captureRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM albums WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [[SPECIES_A, SPECIES_B, SPECIES_C]]);
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("rejects an oversized batch and trashes a batch in one go", async () => {
    const tooMany = Array.from({ length: 5001 }, () => captures[0]);
    expect((await call("POST", "/api/captures/batch-delete", { captureIds: tooMany })).statusCode).toBe(400);

    // A malformed id fails the whole batch; an unknown one only counts as not found.
    const malformed = await call("POST", "/api/captures/batch-delete", { captureIds: [captures[0], "not-a-uuid"] });
    expect([malformed.statusCode, malformed.json().code]).toEqual([400, "invalid_request"]);
    const unknownId = "eeeeeeee-0000-4000-8000-0000000002ff";
    const res = await call("POST", "/api/captures/batch-delete", { captureIds: [captures[0], captures[1], unknownId] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ deleted: 2, notFound: 1 });
    expect(res.json().trashedIds).toHaveLength(2);
  });

  it("empties the trash, repoints covers and removes derivative files", async () => {
    const res = await call("POST", "/api/trash/empty", {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ purged: 2 });

    const left = await db.query(`SELECT id FROM captures_all WHERE user_id = $1`, [USER]);
    expect(left.rows.map((r) => r.id)).toEqual([captures[2]]);
    const us = await db.query(`SELECT cover_photo_id FROM user_species WHERE user_id = $1 AND species_id = $2`, [
      USER,
      SPECIES_A,
    ]);
    expect(us.rows[0].cover_photo_id).toBe(photos[2]);
    const album = await db.query(`SELECT cover_photo_id FROM albums WHERE id = $1`, [albumId]);
    expect(album.rows[0].cover_photo_id).toBe(photos[2]);
    expect(existsSync(path.join(dataDir, "d0.webp"))).toBe(false);
    expect(existsSync(path.join(appDataDir, "medium", `${photos[0]}.webp`))).toBe(false);
    expect(existsSync(path.join(appDataDir, "medium", `${photos[2]}.webp`))).toBe(true);
    // The stored JPEG and its now-empty species folder are gone; a linked file is never touched.
    expect(existsSync(path.join(dataDir, "Birds", "Trash Bird", "stored.jpg"))).toBe(false);
    expect(existsSync(path.join(dataDir, "Birds", "Trash Bird"))).toBe(false);
    expect(existsSync(linkedFile)).toBe(true);
    rmSync(path.dirname(linkedFile), { recursive: true, force: true });
  });

  it("moves the last capture to another species, carrying its card framing, and drops the empty old one", async () => {
    await db.query(
      `UPDATE user_species SET card_crop_x = 10, card_crop_y = 20, card_crop_size = 30 WHERE user_id = $1 AND species_id = $2`,
      [USER, SPECIES_A],
    );
    const res = await call("PATCH", `/api/captures/${captures[2]}/reassign`, { speciesId: SPECIES_B });
    expect(res.statusCode, res.body).toBe(200);
    const rows = await db.query<{
      species_id: string;
      state: string;
      cover_photo_id: string;
      card_crop_x: number;
      card_crop_y: number;
      card_crop_size: number;
    }>(
      `SELECT species_id, state, cover_photo_id, card_crop_x::float AS card_crop_x, card_crop_y::float AS card_crop_y, card_crop_size::float AS card_crop_size FROM user_species WHERE user_id = $1 ORDER BY species_id`,
      [USER],
    );
    expect(rows.rows).toEqual([
      {
        species_id: SPECIES_B,
        state: "collected",
        cover_photo_id: photos[2],
        card_crop_x: 10,
        card_crop_y: 20,
        card_crop_size: 30,
      },
    ]);
  });

  it("answers 404 for a malformed capture id", async () => {
    expect((await call("PATCH", "/api/captures/nope/tags", { tags: ["a"] })).statusCode).toBe(404);
    expect((await call("PATCH", "/api/captures/nope/rating", { rating: 3 })).statusCode).toBe(404);
    expect((await call("POST", "/api/trash/nope/restore", {})).statusCode).toBe(404);
  });

  it("refuses a malformed species or region id in the body", async () => {
    const tag = await call("POST", `/api/captures/${captures[2]}/species`, { speciesId: "nope" });
    expect(tag.statusCode).toBe(400);
    expect(tag.json()).toEqual({
      error: expect.stringMatching(/^Invalid body: speciesId must be an id/),
      code: "invalid_request",
    });
    expect((await call("PATCH", `/api/captures/${captures[2]}/reassign`, { speciesId: "nope" })).statusCode).toBe(400);
    expect((await call("PATCH", `/api/captures/${captures[2]}/region`, { regionId: "nope" })).statusCode).toBe(400);
  });

  it("validates trash and tag input", async () => {
    const invalid = (res: { statusCode: number; json: () => { code?: string; error?: string } }) => [
      res.statusCode,
      res.json().code,
    ];
    const batch = (body: unknown) => call("POST", "/api/captures/batch-delete", body);
    expect(invalid(await batch({}))).toEqual([400, "invalid_request"]);
    expect(invalid(await batch({ captureIds: [] }))).toEqual([400, "invalid_request"]);
    expect(invalid(await batch({ captureIds: captures[2] }))).toEqual([400, "invalid_request"]);
    expect(invalid(await batch({ captureIds: [captures[2]], deleteRaw: "yes" }))).toEqual([400, "invalid_request"]);
    expect((await batch({ captureIds: [captures[2]], extra: 1 })).json().error).toBe(
      "Invalid body: unexpected field extra",
    );
    // A malformed id is a 404 like an unknown one; deleteRaw only takes "1".
    expect((await call("DELETE", "/api/captures/nope")).json()).toEqual({ error: "Capture not found" });
    expect(invalid(await call("DELETE", `/api/captures/${captures[2]}?deleteRaw=yes`))).toEqual([
      400,
      "invalid_request",
    ]);

    const tagsUrl = `/api/captures/${captures[2]}/tags`;
    expect(invalid(await call("PATCH", tagsUrl, { tags: "flight" }))).toEqual([400, "invalid_request"]);
    expect(invalid(await call("PATCH", tagsUrl, { tags: [1] }))).toEqual([400, "invalid_request"]);
    expect(invalid(await call("PATCH", tagsUrl, {}))).toEqual([400, "invalid_request"]);
    const tagged = await call("PATCH", tagsUrl, { tags: [" flight ", "flight", ""] });
    expect([tagged.statusCode, tagged.json()]).toEqual([200, { tags: ["flight"] }]);

    const bulk = (body: unknown) => call("PATCH", "/api/captures/tags", body);
    expect(invalid(await bulk({ captureIds: ["nope"], tags: ["a"] }))).toEqual([400, "invalid_request"]);
    expect(invalid(await bulk({ captureIds: [], tags: ["a"] }))).toEqual([400, "invalid_request"]);
    expect((await bulk({ captureIds: [captures[2]], tags: ["perched"] })).json()).toEqual({
      ok: true,
      updated: 1,
      added: [captures[2]],
    });
    expect(invalid(await call("PATCH", "/api/captures/tags/rename", { from: "perched" }))).toEqual([
      400,
      "invalid_request",
    ]);
    expect((await call("PATCH", "/api/captures/tags/rename", { from: " ", to: "x" })).statusCode).toBe(400);
    const renamed = await call("PATCH", "/api/captures/tags/rename", { from: "perched", to: "sitting" });
    expect(renamed.json()).toEqual({ ok: true, updated: 1 });
    expect(invalid(await call("DELETE", "/api/captures/tags", { tag: 3 }))).toEqual([400, "invalid_request"]);
    expect((await call("DELETE", "/api/captures/tags", { tag: "sitting" })).json()).toEqual({ ok: true, updated: 1 });
  });

  it("renames and deletes a tag on hidden photos too, never on trashed ones", async () => {
    const ids: Record<"hidden" | "trashed", string> = { hidden: "", trashed: "" };
    for (const kind of ["hidden", "trashed"] as const) {
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, tags, hidden_at, deleted_at)
         VALUES ($1, $2, $3, '{dusk}', $4, $5) RETURNING id`,
        [
          USER,
          SPECIES_B,
          `trash-tag-${kind}`,
          kind === "hidden" ? new Date() : null,
          kind === "trashed" ? new Date() : null,
        ],
      );
      ids[kind] = c.rows[0].id;
    }
    const tagsOf = async (id: string) =>
      (await db.query<{ tags: string[] }>(`SELECT tags FROM captures_all WHERE id = $1`, [id])).rows[0].tags;
    const renamed = await call("PATCH", "/api/captures/tags/rename", { from: "dusk", to: "twilight" });
    expect(renamed.json()).toEqual({ ok: true, updated: 1 });
    expect([await tagsOf(ids.hidden), await tagsOf(ids.trashed)]).toEqual([["twilight"], ["dusk"]]);
    expect((await call("DELETE", "/api/captures/tags", { tag: "twilight" })).json()).toEqual({ ok: true, updated: 1 });
    expect((await call("DELETE", "/api/captures/tags", { tag: "dusk" })).json()).toEqual({ ok: true, updated: 0 });
    expect([await tagsOf(ids.hidden), await tagsOf(ids.trashed)]).toEqual([[], ["dusk"]]);
    await db.query(`DELETE FROM captures_all WHERE id = ANY($1)`, [Object.values(ids)]);
  });

  it("removes a RAW-only photo's RAW with it, and keeps a RAW beside an edited photo unless asked", async () => {
    const dir = path.join(dataDir, "Birds", "Raw Bird");
    mkdirSync(dir, { recursive: true });
    const files = {
      rawOnly: path.join(dir, "only.cr3"),
      edited: path.join(dir, "edited.jpg"),
      companion: path.join(dir, "edited.cr3"),
    };
    for (const f of Object.values(files)) writeFileSync(f, "x");
    const ids: string[] = [];
    for (const name of ["raw-only", "with-raw"]) {
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures (user_id, species_id, fingerprint) VALUES ($1, $2, $3) RETURNING id`,
        [USER, SPECIES_B, `trash-${name}`],
      );
      ids.push(c.rows[0].id);
    }
    await db.query(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size) VALUES
         ($1, 'raw', 'path', $3, true, $6, 'trash-raw-only', 1),
         ($2, 'jpeg', 'path', $4, true, $6, 'trash-edited', 1),
         ($2, 'raw', 'path', $5, true, $6, 'trash-companion', 1)`,
      [ids[0], ids[1], files.rawOnly, files.edited, files.companion, USER],
    );

    // Trashed without "also delete the RAW", then emptied.
    expect((await call("POST", "/api/captures/batch-delete", { captureIds: ids })).statusCode).toBe(200);
    expect((await call("POST", "/api/trash/empty", {})).json()).toEqual({ purged: 2 });
    expect(existsSync(files.rawOnly)).toBe(false);
    expect(existsSync(files.edited)).toBe(false);
    expect(existsSync(files.companion)).toBe(true);
  });

  it("removes a photo's copies on other drives only once the Trash is emptied", async () => {
    const { hashFile } = await import("@lifer/core/lib/verifiedCopy.js");
    const { processFilingQueue } = await import("../uploads/filingQueue.js");
    const DRIVE = "eeeeeeee-0000-4000-8000-0000000002d1";
    const drive = mkdtempSync(path.join(tmpdir(), "lifer-trash-copies-"));
    const file = path.join(dataDir, "Birds", "Copy Bird", "copied.jpg");
    const copy = path.join(drive, "Lifer Originals", "Birds", "Copy Bird", "copied.jpg");
    for (const f of [file, copy]) {
      mkdirSync(path.dirname(f), { recursive: true });
      writeFileSync(f, "copied");
    }
    await db.query(
      `INSERT INTO storage_volumes (id, kind, label, root_path, last_known_mount_path) VALUES ($1, 'root', 'External SSD', $2, $2)`,
      [DRIVE, drive],
    );
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures (user_id, species_id, fingerprint) VALUES ($1, $2, 'trash-copies') RETURNING id`,
      [USER, SPECIES_B],
    );
    const o = await db.query<{ id: string }>(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size)
       VALUES ($1, 'jpeg', 'path', $2, true, $3, 'trash-copies', 6) RETURNING id`,
      [c.rows[0].id, file, USER],
    );
    await db.query(
      `INSERT INTO original_copies (original_id, volume_id, volume_relative_path, content_hash) VALUES ($1, $2, $3, $4)`,
      [o.rows[0].id, DRIVE, copy.slice(drive.length), await hashFile(copy)],
    );
    try {
      // In the Trash, the photo can still come back: its copy stays.
      expect((await call("POST", "/api/captures/batch-delete", { captureIds: [c.rows[0].id] })).statusCode).toBe(200);
      await processFilingQueue();
      expect(existsSync(copy)).toBe(true);
      expect((await call("POST", "/api/trash/empty", {})).json()).toEqual({ purged: 1 });
      expect(existsSync(file)).toBe(false);
      await processFilingQueue();
      expect(existsSync(copy)).toBe(false);
    } finally {
      await db.query(`DELETE FROM storage_volumes WHERE id = $1`, [DRIVE]);
      rmSync(drive, { recursive: true, force: true });
    }
  });

  it("deletes only the edit shown over a RAW, leaving the RAW as the photo, unless asked to delete the RAW", async () => {
    const dir = path.join(dataDir, "Birds", "Version Bird");
    mkdirSync(dir, { recursive: true });
    const raw = path.join(dir, "shot.cr3");
    const edit = path.join(dir, "shot.jpg");
    for (const f of [raw, edit]) writeFileSync(f, "x");
    const [group, version] = await Promise.all(
      ["raw-group", "jpeg-version"].map(
        async (name) =>
          (
            await db.query<{ id: string }>(
              `INSERT INTO captures (user_id, species_id, fingerprint) VALUES ($1, $2, $3) RETURNING id`,
              [USER, SPECIES_B, `trash-${name}`],
            )
          ).rows[0].id,
      ),
    );
    await db.query(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size) VALUES
         ($1, 'raw', 'path', $3, true, $5, 'trash-group-raw', 1), ($2, 'jpeg', 'path', $4, true, $5, 'trash-version-jpeg', 1)`,
      [group, version, raw, edit, USER],
    );
    await db.query(`UPDATE captures_all SET hidden_at = now() WHERE id = $1`, [version]);
    await db.query(
      `INSERT INTO capture_versions (capture_id, group_capture_id, user_id, evidence, state, hid_capture, displayed)
       VALUES ($1, $2, $3, 'document_id', 'linked', true, true)`,
      [version, group, USER],
    );
    const trashedNow = async () =>
      (
        await db.query<{ id: string }>(`SELECT id FROM captures_all WHERE id = ANY($1) AND deleted_at IS NOT NULL`, [
          [group, version],
        ])
      ).rows.map((r) => r.id);

    // Plain Delete: the edit goes, the RAW is the photo again.
    const plain = (await call("POST", "/api/captures/batch-delete", { captureIds: [group] })).json();
    expect(plain).toEqual({ deleted: 1, notFound: 0, trashedIds: [version] });
    expect(await trashedNow()).toEqual([version]);
    const link = await db.query(`SELECT displayed FROM capture_versions WHERE capture_id = $1`, [version]);
    expect(link.rows[0].displayed).toBe(false);
    // Undo puts back exactly what went, the edit shown again.
    expect((await call("POST", "/api/trash/restore", { captureIds: plain.trashedIds })).json()).toEqual({
      restored: 1,
      skipped: 0,
    });
    expect(await trashedNow()).toEqual([]);
    expect(
      (await db.query(`SELECT displayed FROM capture_versions WHERE capture_id = $1`, [version])).rows[0].displayed,
    ).toBe(true);

    // Not wildlife: the RAW goes too, its file kept, and both files are left out of later imports.
    const notWild = (
      await call("POST", "/api/captures/batch-delete", { captureIds: [group], notWildlife: true })
    ).json();
    expect(notWild.trashedIds.sort()).toEqual([group, version].sort());
    const pendingRaw = await db.query(
      `SELECT bool_or(pending_delete_raw) AS any FROM captures_all WHERE id = ANY($1)`,
      [[group, version]],
    );
    expect(pendingRaw.rows[0].any).toBe(false);
    const ignoredHashes = async () =>
      (
        await db.query(
          `SELECT content_hash FROM ignored_library_files WHERE user_id = $1 AND content_hash IN ('trash-group-raw', 'trash-version-jpeg') ORDER BY 1`,
          [USER],
        )
      ).rows.map((r) => r.content_hash);
    expect(await ignoredHashes()).toEqual(["trash-group-raw", "trash-version-jpeg"]);
    await call("POST", "/api/trash/restore", { captureIds: notWild.trashedIds });
    expect(await trashedNow()).toEqual([]);
    expect(await ignoredHashes()).toEqual([]);

    // With RAW files: the whole photo goes, and restoring it brings its versions back too.
    const all = (await call("POST", "/api/captures/batch-delete", { captureIds: [group], deleteRaw: true })).json();
    expect(all.trashedIds.sort()).toEqual([group, version].sort());
    // One tile in the Trash: the version comes back with its photo.
    const tiles = (await call("GET", "/api/trash")).json().items.map((i: { captureId: string }) => i.captureId);
    expect([tiles.includes(group), tiles.includes(version)]).toEqual([true, false]);
    expect((await call("POST", "/api/trash/restore", { captureIds: [group] })).json()).toEqual({
      restored: 1,
      skipped: 0,
    });
    expect(await trashedNow()).toEqual([]);
    // Restoring only the version from the Trash brings back its photo with it.
    await call("POST", "/api/captures/batch-delete", { captureIds: [group], deleteRaw: true });
    expect((await call("POST", "/api/trash/restore", { captureIds: [version] })).json()).toEqual({
      restored: 1,
      skipped: 0,
    });
    expect(await trashedNow()).toEqual([]);

    // Deleting the photo and its edit together takes the whole photo, and Undo brings both back.
    const both = (await call("POST", "/api/captures/batch-delete", { captureIds: [version, group] })).json();
    expect(both.trashedIds.sort()).toEqual([group, version].sort());
    expect((await call("POST", "/api/trash/restore", { captureIds: both.trashedIds })).json()).toEqual({
      restored: 2,
      skipped: 0,
    });
    expect(await trashedNow()).toEqual([]);

    // Emptied after a plain Delete: the edit's file goes, the RAW's stays.
    await call("POST", "/api/captures/batch-delete", { captureIds: [group] });
    await call("POST", "/api/trash/empty", {});
    expect(existsSync(edit)).toBe(false);
    expect(existsSync(raw)).toBe(true);
  });

  it("keeps a file another photo still uses when the Trash is emptied", async () => {
    const dir = path.join(dataDir, "Birds", "Shared Bird");
    mkdirSync(dir, { recursive: true });
    const shared = path.join(dir, "shared.jpg");
    writeFileSync(shared, "x");
    const [gone, kept] = await Promise.all(
      ["shared-gone", "shared-kept"].map(
        async (name) =>
          (
            await db.query<{ id: string }>(
              `INSERT INTO captures (user_id, species_id, fingerprint) VALUES ($1, $2, $3) RETURNING id`,
              [USER, SPECIES_B, `trash-${name}`],
            )
          ).rows[0].id,
      ),
    );
    await db.query(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size) VALUES
         ($1, 'jpeg', 'path', $3, true, $4, 'trash-shared-1', 1), ($2, 'jpeg', 'path', $3, true, $4, 'trash-shared-2', 1)`,
      [gone, kept, shared, USER],
    );
    await call("POST", "/api/captures/batch-delete", { captureIds: [gone] });
    await call("POST", "/api/trash/empty", {});
    expect(existsSync(shared)).toBe(true);
  });

  it("stops counting a species as collected while its only photo is in the Trash", async () => {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures (user_id, species_id, fingerprint) VALUES ($1, $2, 'trash-lone') RETURNING id`,
      [USER, SPECIES_C],
    );
    const captureId = c.rows[0].id;
    const p = await db.query<{ id: string }>(
      `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp') RETURNING id`,
      [captureId],
    );
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, captureId]);
    await db.query(
      `INSERT INTO user_species (user_id, species_id, state, cover_photo_id, first_collected) VALUES ($1, $2, 'collected', $3, CURRENT_DATE)`,
      [USER, SPECIES_C, p.rows[0].id],
    );
    const state = async () =>
      (await db.query(`SELECT state FROM user_species WHERE user_id = $1 AND species_id = $2`, [USER, SPECIES_C]))
        .rows[0]?.state ?? null;

    expect((await call("POST", "/api/captures/batch-delete", { captureIds: [captureId] })).statusCode).toBe(200);
    expect(await state()).toBeNull();
    expect((await call("POST", `/api/trash/${captureId}/restore`)).statusCode).toBe(200);
    expect(await state()).toBe("collected");
  });

  it("trashes a photo marked not wildlife, leaves its file out of later imports and scans, and Undo takes back only what it added", async () => {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures (user_id, species_id, fingerprint) VALUES ($1, $2, 'trash-not-wildlife') RETURNING id`,
      [USER, SPECIES_C],
    );
    const fingerprint = "a".repeat(40);
    // Its RAW was ignored before: Undo leaves that as it was.
    await db.query(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size, source_quick_hash) VALUES
         ($1, 'jpeg', 'path', '/nowhere/Cars/CAR_1.jpg', false, $2, 'trash-not-wildlife', 7, $3),
         ($1, 'raw', 'path', '/nowhere/Cars/CAR_1.CR3', false, $2, 'trash-already-ignored', 9, NULL)`,
      [c.rows[0].id, USER, fingerprint],
    );
    await db.query(`INSERT INTO ignored_library_files (user_id, content_hash) VALUES ($1, 'trash-already-ignored')`, [
      USER,
    ]);
    const res = await call("POST", "/api/captures/batch-delete", { captureIds: [c.rows[0].id], notWildlife: true });
    expect([res.statusCode, res.json().deleted]).toEqual([200, 1]);
    const { trashedIds } = res.json();
    const ignored = async () =>
      (await db.query(`SELECT content_hash FROM ignored_library_files WHERE user_id = $1 ORDER BY 1`, [USER])).rows.map(
        (r) => r.content_hash,
      );
    expect(await ignored()).toEqual(["trash-already-ignored", "trash-not-wildlife"]);
    const skipped = await db.query(
      `SELECT fingerprint, reason, name, size::int FROM import_skipped_files WHERE user_id = $1`,
      [USER],
    );
    expect(skipped.rows).toEqual([{ fingerprint, reason: "no_animal", name: "CAR_1.jpg", size: 7 }]);

    const undo = await call("POST", "/api/trash/restore", { captureIds: trashedIds });
    expect(undo.json()).toEqual({ restored: 1, skipped: 0 });
    expect(await ignored()).toEqual(["trash-already-ignored"]);
    expect((await db.query(`SELECT 1 FROM import_skipped_files WHERE user_id = $1`, [USER])).rows).toEqual([]);
  });

  it("forgets what Not wildlife recorded when the photo comes back from the Trash page", async () => {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures (user_id, species_id, fingerprint) VALUES ($1, $2, 'trash-page-restore') RETURNING id`,
      [USER, SPECIES_C],
    );
    const fingerprint = "b".repeat(40);
    await db.query(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size, source_quick_hash) VALUES
         ($1, 'jpeg', 'path', '/nowhere/Cars/CAR_3.jpg', false, $2, 'trash-page-restore', 7, $3)`,
      [c.rows[0].id, USER, fingerprint],
    );
    await call("POST", "/api/captures/batch-delete", { captureIds: [c.rows[0].id], notWildlife: true });
    const left = async () => [
      ...(
        await db.query(
          `SELECT 1 FROM ignored_library_files WHERE user_id = $1 AND content_hash = 'trash-page-restore'`,
          [USER],
        )
      ).rows,
      ...(
        await db.query(`SELECT 1 FROM import_skipped_files WHERE user_id = $1 AND fingerprint = $2`, [
          USER,
          fingerprint,
        ])
      ).rows,
    ];
    expect(await left()).toHaveLength(2);
    expect((await call("POST", `/api/trash/${c.rows[0].id}/restore`)).statusCode).toBe(200);
    expect(await left()).toEqual([]);
  });

  it("still answers with what went to Trash when recording not wildlife fails", async () => {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures (user_id, species_id, fingerprint) VALUES ($1, $2, 'trash-record-fails') RETURNING id`,
      [USER, SPECIES_C],
    );
    await db.query(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size) VALUES
         ($1, 'jpeg', 'path', '/nowhere/Cars/CAR_2.jpg', false, $2, 'trash-record-fails', 7)`,
      [c.rows[0].id, USER],
    );
    await db.query(`CREATE OR REPLACE FUNCTION trash_test_fail() RETURNS trigger AS $$
      BEGIN IF NEW.content_hash = 'trash-record-fails' THEN RAISE EXCEPTION 'nope'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await db.query(`CREATE TRIGGER trash_test_fail BEFORE INSERT ON ignored_library_files
      FOR EACH ROW EXECUTE FUNCTION trash_test_fail()`);
    try {
      const res = await call("POST", "/api/captures/batch-delete", { captureIds: [c.rows[0].id], notWildlife: true });
      expect([res.statusCode, res.json()]).toEqual([200, { deleted: 1, notFound: 0, trashedIds: [c.rows[0].id] }]);
    } finally {
      await db.query(`DROP TRIGGER trash_test_fail ON ignored_library_files`);
      await db.query(`DROP FUNCTION trash_test_fail()`);
    }
  });
});
