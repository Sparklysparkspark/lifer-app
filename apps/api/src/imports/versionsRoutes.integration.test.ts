// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Versions Lightroom's publish service renders, linked where they are.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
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
// Stands in for an edits drive that isn't connected: the rule's folder is then the holding folder.
const driveAway = vi.hoisted(() => ({ on: false }));
vi.mock("../uploads/managedFolders.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../uploads/managedFolders.js")>();
  const { join } = await import("node:path");
  return {
    ...real,
    filingFolderForCapture: (id: string, kind: Parameters<typeof real.filingFolderForCapture>[1]) =>
      driveAway.on
        ? Promise.resolve(join(real.LOCAL_HOLD_DIR, "edit", "Family Trips"))
        : real.filingFolderForCapture(id, kind),
  };
});

const url = process.env.TEST_DATABASE_URL;
const PLUGIN = "com.example.publish-versions";
const HOST = { host: "127.0.0.1:4310", "x-lifer-client": "1" };

describe.skipIf(!url)("published versions", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let outside: string;
  let userId: string;
  let key: string;
  let modesBefore: string[];
  let source: string;
  let sourceId: string;
  let folder: string;
  let versionId: string;
  const ids: string[] = [];

  const headers = () => ({ ...HOST, "x-api-key": key });
  const post = (payload: object) =>
    app.inject({ method: "POST", url: "/api/imports/v1/versions", payload, headers: headers() });
  const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
  const jpeg = (file: string, r: number) =>
    sharp({ create: { width: 40, height: 30, channels: 3, background: { r, g: 90, b: 200 - r } } })
      .jpeg()
      .toFile(file);

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-versions-"));
    outside = mkdtempSync(path.join(tmpdir(), "lifer-versions-outside-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_LAUNCH_TOKEN = "versions-test-launch-token";
    db = new pg.Pool({ connectionString: url });
    const { getOrCreateLocalUser } = await import("../auth/session.js");
    userId = (await getOrCreateLocalUser()).id;
    const { issuePluginKey } = await import("../plugins/pairing.js");
    key = await issuePluginKey(userId, PLUGIN, "Publish App", ["imports.write"]);
    modesBefore = (await db.query<{ modes: string[] }>(`SELECT modes FROM users WHERE id = $1`, [userId])).rows[0]
      .modes;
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

    // The photo Lightroom publishes from, held where it is.
    const dir = path.join(outside, "2024 Pictures", "Family Trips");
    mkdirSync(dir, { recursive: true });
    source = path.join(dir, "IMG_2000.jpg");
    await jpeg(source, 10);
    const sent = await app.inject({
      method: "POST",
      url: "/api/imports/v1/files",
      payload: { paths: [source], mode: "in-place" },
      headers: headers(),
    });
    expect(sent.statusCode, sent.body).toBe(202);
    let status: { running: boolean; files?: { captureId: string }[] } = { running: true };
    for (let i = 0; i < 1200 && status.running; i++) {
      await new Promise((r) => setTimeout(r, 50));
      status = (
        await app.inject({ method: "GET", url: `/api/imports/v1/jobs/${sent.json().id}`, headers: headers() })
      ).json();
    }
    sourceId = status.files![0].captureId;
    ids.push(sourceId);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [userId, modesBefore]);
      await db.query(`DELETE FROM capture_versions WHERE capture_id = ANY($1) OR group_capture_id = ANY($1)`, [ids]);
      await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE id = ANY($1)`, [ids]);
      await db.query(`DELETE FROM originals WHERE capture_id = ANY($1)`, [ids]);
      await db.query(`DELETE FROM photos WHERE capture_id = ANY($1)`, [ids]);
      await db.query(`DELETE FROM captures_all WHERE id = ANY($1)`, [ids]);
      await db.query(`DELETE FROM api_keys WHERE plugin_id = $1`, [PLUGIN]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it("answers 400 on a server", async () => {
    desktop.on = false;
    try {
      const res = await post({ exportPath: source, sourcePath: source });
      expect([res.statusCode, res.json()]).toEqual([
        400,
        { error: "Publishing to Lifer is for the Lifer desktop app." },
      ]);
    } finally {
      desktop.on = true;
    }
  });

  it("gives the edits rule's folder, and 404 for a photo Lifer doesn't hold", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/imports/v1/versions/destination?path=${encodeURIComponent(source)}`,
      headers: headers(),
    });
    expect(res.statusCode, res.body).toBe(200);
    const { filingFolderForCapture } = await import("../uploads/managedFolders.js");
    expect(res.json()).toEqual({
      folder: await filingFolderForCapture(sourceId, "edit"),
      file: null,
      captureId: sourceId,
    });
    folder = res.json().folder;
    const missing = await app.inject({
      method: "GET",
      url: `/api/imports/v1/versions/destination?path=${encodeURIComponent(path.join(outside, "none.jpg"))}`,
      headers: headers(),
    });
    expect([missing.statusCode, missing.json().code]).toEqual([404, "not_in_lifer"]);
  });

  it("answers drive_missing instead of the holding folder while the edits drive is away", async () => {
    driveAway.on = true;
    try {
      const res = await app.inject({
        method: "GET",
        url: `/api/imports/v1/versions/destination?path=${encodeURIComponent(source)}`,
        headers: headers(),
      });
      expect([res.statusCode, res.json().code]).toEqual([409, "drive_missing"]);
      expect(res.json().error).toBe("The drive Lifer keeps edits on isn't connected. Connect it, then publish again.");
    } finally {
      driveAway.on = false;
    }
  });

  it("links an export as a version, never touching the photo's own file", async () => {
    const before = { ino: statSync(source).ino, sha: sha(source) };
    mkdirSync(folder, { recursive: true });
    const exported = path.join(folder, "IMG_2000-Edit.jpg");
    await jpeg(exported, 120);
    const res = await post({ exportPath: exported, sourcePath: source });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ republished: false });
    versionId = res.json().versionId;
    ids.push(versionId);
    const link = await db.query(
      `SELECT group_capture_id, evidence, state FROM capture_versions WHERE capture_id = $1`,
      [versionId],
    );
    expect(link.rows).toEqual([{ group_capture_id: sourceId, evidence: "lightroom_publish", state: "linked" }]);
    const file = await db.query(`SELECT ref, managed FROM originals WHERE capture_id = $1`, [versionId]);
    expect(file.rows).toEqual([{ ref: exported, managed: false }]);
    expect({ ino: statSync(source).ino, sha: sha(source) }).toEqual(before);

    const { runVersionGroupingPass } = await import("../uploads/versionGrouping.js");
    await runVersionGroupingPass();
    expect((await db.query(`SELECT evidence FROM capture_versions WHERE capture_id = $1`, [versionId])).rows).toEqual([
      { evidence: "lightroom_publish" },
    ]);
  }, 60_000);

  it("reads a republished file into the same version", async () => {
    const exported = path.join(folder, "IMG_2000-Edit.jpg");
    const hashBefore = (await db.query(`SELECT content_hash FROM originals WHERE capture_id = $1`, [versionId])).rows[0]
      .content_hash;
    await jpeg(exported, 240);
    const res = await post({ exportPath: exported, sourcePath: source });
    expect([res.statusCode, res.json()]).toEqual([200, { versionId, republished: true }]);
    const after = await db.query(`SELECT content_hash FROM originals WHERE capture_id = $1`, [versionId]);
    expect(after.rows[0].content_hash).toBe(sha(exported));
    expect(after.rows[0].content_hash).not.toBe(hashBefore);
    const again = await app.inject({
      method: "GET",
      url: `/api/imports/v1/versions/destination?path=${encodeURIComponent(source)}&versionId=${versionId}`,
      headers: headers(),
    });
    expect(again.json()).toMatchObject({ folder, file: exported });
  }, 60_000);

  it("refuses a file that is already another photo's version", async () => {
    const other = path.join(outside, "2024 Pictures", "Family Trips", "IMG_2001.jpg");
    await jpeg(other, 200);
    const sent = await app.inject({
      method: "POST",
      url: "/api/imports/v1/files",
      payload: { paths: [other], mode: "in-place" },
      headers: headers(),
    });
    let status: { running: boolean; files?: { captureId: string }[] } = { running: true };
    for (let i = 0; i < 1200 && status.running; i++) {
      await new Promise((r) => setTimeout(r, 50));
      status = (
        await app.inject({ method: "GET", url: `/api/imports/v1/jobs/${sent.json().id}`, headers: headers() })
      ).json();
    }
    ids.push(status.files![0].captureId);
    const res = await post({ exportPath: path.join(folder, "IMG_2000-Edit.jpg"), sourcePath: other });
    expect([res.statusCode, res.json().code]).toEqual([409, "other_photo"]);
  }, 60_000);

  it("names a virtual copy's version with its copy name", async () => {
    const exported = path.join(folder, "IMG_2000-Black and White.jpg");
    await jpeg(exported, 60);
    const res = await post({ exportPath: exported, sourcePath: source, copyName: "Black and White" });
    expect(res.statusCode, res.body).toBe(200);
    ids.push(res.json().versionId);
    expect(res.json().versionId).not.toBe(versionId);
    const label = await db.query(`SELECT label FROM capture_version_labels WHERE capture_id = $1`, [
      res.json().versionId,
    ]);
    expect(label.rows).toEqual([{ label: "Black and White" }]);
  }, 60_000);

  it("sends a removed version to the Trash, never the photo, and Undo brings it back", async () => {
    const res = await app.inject({
      method: "DELETE",
      url: "/api/imports/v1/versions",
      payload: { ids: [versionId, sourceId] },
      headers: headers(),
    });
    expect([res.statusCode, res.json()]).toEqual([200, { trashed: [versionId] }]);
    const gone = await db.query(`SELECT id, deleted_at IS NOT NULL AS trashed FROM captures_all WHERE id = ANY($1)`, [
      [versionId, sourceId],
    ]);
    expect(Object.fromEntries(gone.rows.map((r) => [r.id, r.trashed]))).toEqual({
      [versionId]: true,
      [sourceId]: false,
    });
    const { restoreCaptures } = await import("../captures/trash.js");
    expect(await restoreCaptures(userId, [versionId])).toEqual([versionId]);
    expect((await db.query(`SELECT state FROM capture_versions WHERE capture_id = $1`, [versionId])).rows).toEqual([
      { state: "linked" },
    ]);
  });
});
