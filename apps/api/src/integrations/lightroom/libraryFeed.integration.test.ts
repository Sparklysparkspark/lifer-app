// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// New photos into Lightroom: which photos the plugin adds, rejects and files into picked albums'
// collections, and that each list empties once what was written is posted back.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const desktop = vi.hoisted(() => ({ on: true }));
vi.mock("@lifer/core/config.js", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return Object.defineProperty({ ...real }, "SINGLE_USER_MODE", { get: () => desktop.on });
});

const url = process.env.TEST_DATABASE_URL;
const USER = "abcdabcd-0000-4000-8000-0000000f4e01";
const STRANGER = "abcdabcd-0000-4000-8000-0000000f4e02";
const PLUGIN = "com.example.lrm4-01-library";
const HOST = { host: "127.0.0.1:4310", "x-lifer-client": "1" };
const CATALOG = "/Volumes/Archive A/Family Trips.lrcat";
const ROOT = "/Volumes/Archive A/2024 Pictures";

type Library = {
  keepInStep: boolean;
  added: { captureId: string; path: string; collections: number[] }[];
  trashed: { captureId: string; path: string }[];
  restored: { captureId: string; path: string; prior: number | null }[];
  deletedCollection: string;
  albumSet: string;
  albumSetCollection: number | null;
  albumAdds: { captureId: string; albumId: string; name: string; collection: number | null }[];
  albumRemoves: { captureId: string; albumId: string; name: string }[];
};

describe.skipIf(!url)("Lightroom library feed", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let key: string;
  const ids: Record<string, string> = {};

  const get = async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/lightroom/v1/library?catalog=${encodeURIComponent(CATALOG)}`,
      headers: { ...HOST, "x-api-key": key },
    });
    return { status: res.statusCode, body: res.json() as Library };
  };
  const applied = (payload: object) =>
    app.inject({
      method: "POST",
      url: "/api/lightroom/v1/library/applied",
      headers: { ...HOST, "x-api-key": key },
      payload: { catalog: CATALOG, ...payload },
    });

  async function cleanup() {
    await db.query(`DELETE FROM api_keys WHERE plugin_id = $1`, [PLUGIN]);
    await db.query(`DELETE FROM lightroom_catalogs WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM albums WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = ANY($1::uuid[])`, [[USER, STRANGER]]);
    await db.query(`DELETE FROM install_settings WHERE key LIKE '%:' || $1 || ':%'`, [USER]);
    await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[USER, STRANGER]]);
  }

  /** A photo with a file at `file`, made `ago` seconds back; linked to the catalogue when `linked`. */
  async function photo(name: string, file: string, ago: number, linked = false, user = USER) {
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, fingerprint, domain, created_at) VALUES ($1, $2, 'general', now() - make_interval(secs => $3)) RETURNING id`,
        [user, `lrm4-01-${name}`, ago],
      )
    ).rows[0].id;
    await db.query(
      `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, 'jpeg', 'path', $3, false, $4, 1)`,
      [user, id, file, `lrm4-01-${name}`],
    );
    if (linked)
      await db.query(
        `INSERT INTO lightroom_photos (user_id, catalog_uuid, capture_id, image_uuid, path) VALUES ($1, $2, $3, $4, $5)`,
        [USER, CATALOG, id, `img-${name}`, file],
      );
    ids[name] = id;
    return id;
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-lrm4-01-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_LAUNCH_TOKEN = "lrm4-01-library-test-launch-token";
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'lrm4-01@test', 'x', '{general}'), ($2, 'lrm4-01b@test', 'x', '{general}')`,
      [USER, STRANGER],
    );
    await db.query(
      `INSERT INTO lightroom_catalogs (user_id, catalog_uuid, path, keep_in_step, adds_since)
       VALUES ($1, $2, $2, false, now() - interval '1 hour')`,
      [USER, CATALOG],
    );
    // The catalogue reads only its "Animals" folder and below.
    const { setInstallSetting } = await import("../../lib/installSettings.js");
    const { scopeKey } = await import("./catalog.js");
    const { pool } = await import("@lifer/core/db.js");
    await setInstallSetting(pool, scopeKey(USER, CATALOG), {
      folders: [`${ROOT}/Animals/`],
      subfolders: true,
      collections: [],
    });
    await photo("before", `${ROOT}/Animals/Old/IMG_1.jpg`, 7200);
    await photo("new", `${ROOT}/Animals/Ducks/IMG_2.jpg`, 60);
    await photo("outside", `${ROOT}/Family/IMG_3.jpg`, 60);
    await photo("linked", `${ROOT}/Animals/Ducks/IMG_4.jpg`, 7200, true);
    const { issuePluginKey } = await import("../../plugins/pairing.js");
    key = await issuePluginKey(USER, PLUGIN, "Library App", ["userdata.read", "userdata.write"]);
    const { installSchemas } = await import("../../lib/schema.js");
    const { apiRoutes } = await import("../../apiRoutes.js");
    const { desktopRequestGate } = await import("../../auth/desktopGate.js");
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
      await cleanup();
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("sends nothing until Keep in step is on", async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({ keepInStep: false, added: [], trashed: [], albumAdds: [] });
    await db.query(`UPDATE lightroom_catalogs SET keep_in_step = true WHERE user_id = $1`, [USER]);
  });

  it("offers photos imported since it was agreed, inside the chosen folders, until written or skipped", async () => {
    const { body } = await get();
    expect(body.added).toEqual([{ captureId: ids.new, path: `${ROOT}/Animals/Ducks/IMG_2.jpg`, collections: [] }]);
    expect(body.deletedCollection).toMatch(/^Deleted in \w+$/);

    // Another user's photo is never recorded.
    const theirs = await photo("theirs", `${ROOT}/Animals/IMG_9.jpg`, 60, false, STRANGER);
    expect(
      (
        await applied({
          added: [
            { captureId: ids.new, path: `${ROOT}/Animals/Ducks/IMG_2.jpg`, imageUuid: "LR-2" },
            { captureId: theirs, path: "x", imageUuid: "LR-9" },
          ],
        })
      ).json(),
    ).toEqual({ ok: true });
    const linked = await db.query(
      `SELECT capture_id, image_uuid FROM lightroom_photos WHERE user_id = $1 ORDER BY image_uuid`,
      [USER],
    );
    expect(linked.rows).toEqual([
      { capture_id: ids.new, image_uuid: "LR-2" },
      { capture_id: ids.linked, image_uuid: "img-linked" },
    ]);
    expect((await get()).body.added).toEqual([]);

    // One the plugin found outside the catalogue's folders isn't offered again.
    await photo("later", `${ROOT}/Animals/Geese/IMG_5.jpg`, 10);
    expect((await get()).body.added.map((a) => a.captureId)).toEqual([ids.later]);
    await applied({ skipped: [ids.later] });
    expect((await get()).body.added).toEqual([]);
  });

  it("looks at a photo outside the catalogue's folders once, and again only when the folders change", async () => {
    const noted = async () =>
      (
        await db.query(`SELECT value FROM lightroom_sync_ledger WHERE user_id = $1 AND capture_id = $2`, [
          USER,
          ids.outside,
        ])
      ).rows.map((r) => r.value);
    await get();
    await get();
    expect(await noted()).toEqual([expect.stringMatching(/^outside:/)]);

    const { setInstallSetting } = await import("../../lib/installSettings.js");
    const { scopeKey } = await import("./catalog.js");
    const { pool } = await import("@lifer/core/db.js");
    const scope = { folders: [`${ROOT}/Animals/`], subfolders: true, collections: [] };
    await setInstallSetting(pool, scopeKey(USER, CATALOG), { ...scope, folders: [`${ROOT}/`] });
    expect((await get()).body.added.map((a) => a.captureId)).toEqual([ids.outside]);
    await setInstallSetting(pool, scopeKey(USER, CATALOG), scope);
    expect((await get()).body.added).toEqual([]);
    // Another scope that leaves it out replaces the note rather than adding one.
    await setInstallSetting(pool, scopeKey(USER, CATALOG), { ...scope, folders: [`${ROOT}/Animals/Ducks/`] });
    await get();
    await setInstallSetting(pool, scopeKey(USER, CATALOG), scope);
    expect(await noted()).toEqual([expect.stringMatching(/^outside:/)]);
  });

  it("rejects a trashed photo once, and puts it back on restore", async () => {
    await db.query(`UPDATE captures_all SET deleted_at = now() WHERE id = $1`, [ids.linked]);
    expect((await get()).body.trashed).toEqual([{ captureId: ids.linked, path: `${ROOT}/Animals/Ducks/IMG_4.jpg` }]);
    // It was picked in Lightroom before, so a restore puts the pick back.
    await applied({ trash: [{ captureId: ids.linked, trashed: true, prior: 1 }] });
    expect((await get()).body.trashed).toEqual([]);

    await db.query(`UPDATE captures_all SET deleted_at = NULL WHERE id = $1`, [ids.linked]);
    const { body } = await get();
    expect([body.trashed, body.restored]).toEqual([
      [],
      [{ captureId: ids.linked, path: `${ROOT}/Animals/Ducks/IMG_4.jpg`, prior: 1 }],
    ]);
    await applied({ trash: [{ captureId: ids.linked, trashed: false }] });
    expect((await get()).body.restored).toEqual([]);
  });

  it("never rejects what was in the Trash before Keep in step was agreed", async () => {
    const old = await photo("trashedBefore", `${ROOT}/Animals/Ducks/IMG_6.jpg`, 7200, true);
    await db.query(`UPDATE captures_all SET deleted_at = now() - interval '2 hours' WHERE id = $1`, [old]);
    expect((await get()).body.trashed).toEqual([]);
  });

  it("files photos into the picked albums' collections, adding and taking off", async () => {
    const album = async (name: string) =>
      (await db.query<{ id: string }>(`INSERT INTO albums (user_id, name) VALUES ($1, $2) RETURNING id`, [USER, name]))
        .rows[0].id;
    const picked = await album("Ducks of the Harbour");
    const unpicked = await album("Not mirrored");
    for (const a of [picked, unpicked])
      await db.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2)`, [a, ids.linked]);
    expect((await get()).body.albumAdds).toEqual([]);

    await db.query(`UPDATE lightroom_catalogs SET albums = $2, album_set = 'From the Archive' WHERE user_id = $1`, [
      USER,
      [picked],
    ]);
    const { body } = await get();
    expect(body.albumSet).toBe("From the Archive");
    expect(body.albumSetCollection).toBeNull();
    expect(body.albumAdds).toEqual([
      {
        captureId: ids.linked,
        path: `${ROOT}/Animals/Ducks/IMG_4.jpg`,
        albumId: picked,
        name: "Ducks of the Harbour",
        collection: null,
      },
    ]);
    await applied({
      albums: [{ captureId: ids.linked, albumId: picked, op: "add", collection: 42 }],
      albumSetCollection: 7,
    });
    expect((await get()).body).toMatchObject({ albumAdds: [], albumSetCollection: 7 });

    // A renamed album keeps its collection, found by Lightroom's id and renamed to match.
    await db.query(`UPDATE albums SET name = 'Harbour Ducks' WHERE id = $1`, [picked]);
    await db.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2)`, [picked, ids.new]);
    expect((await get()).body.albumAdds).toEqual([
      {
        captureId: ids.new,
        path: `${ROOT}/Animals/Ducks/IMG_2.jpg`,
        albumId: picked,
        name: "Harbour Ducks",
        collection: 42,
      },
    ]);
    await applied({ albums: [{ captureId: ids.new, albumId: picked, op: "add", collection: 42 }] });
    await db.query(`DELETE FROM album_captures WHERE album_id = $1 AND capture_id = $2`, [picked, ids.new]);
    await applied({ albums: [{ captureId: ids.new, albumId: picked, op: "remove", collection: 42 }] });

    await db.query(`DELETE FROM album_captures WHERE album_id = $1`, [picked]);
    expect((await get()).body.albumRemoves.map((r) => r.albumId)).toEqual([picked]);
    await applied({ albums: [{ captureId: ids.linked, albumId: picked, op: "remove" }] });
    expect((await get()).body.albumRemoves).toEqual([]);
  });

  it("refuses a server and an unknown catalogue", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/lightroom/v1/library?catalog=${encodeURIComponent("/nowhere.lrcat")}`,
      headers: { ...HOST, "x-api-key": key },
    });
    expect([res.statusCode, res.json().code]).toEqual([404, "not_read"]);
    desktop.on = false;
    try {
      expect((await get()).status).toBe(400);
      expect((await applied({})).statusCode).toBe(400);
    } finally {
      desktop.on = true;
    }
  });
});
