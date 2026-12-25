// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Folder imports for connected apps, through the desktop gate as the app runs it.
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const PLUGIN = "com.example.folder-import";
const HOST = { host: "127.0.0.1:4310", "x-lifer-client": "1" };

describe.skipIf(!url)("folder imports for connected apps", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let outside: string;
  let userId: string;
  let writeKey: string;
  let readKey: string;
  let otherWriteKey: string;

  const post = (payload: object, key = writeKey) =>
    app.inject({ method: "POST", url: "/api/imports/v1/folders", payload, headers: { ...HOST, "x-api-key": key } });
  const job = (id: string, key = writeKey) =>
    app.inject({ method: "GET", url: `/api/imports/v1/jobs/${id}`, headers: { ...HOST, "x-api-key": key } });

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-folder-import-"));
    outside = mkdtempSync(path.join(tmpdir(), "lifer-folder-outside-"));
    writeFileSync(path.join(outside, "notes.txt"), "not a photo");
    mkdirSync(path.join(outside, "empty"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_LAUNCH_TOKEN = "folder-import-test-launch-token";
    db = new pg.Pool({ connectionString: url });
    const { getOrCreateLocalUser } = await import("../auth/session.js");
    userId = (await getOrCreateLocalUser()).id;
    const { issuePluginKey } = await import("../plugins/pairing.js");
    writeKey = await issuePluginKey(userId, PLUGIN, "Folder App", ["imports.write"]);
    otherWriteKey = await issuePluginKey(userId, `${PLUGIN}.other`, "Other App", ["imports.write"]);
    readKey = await issuePluginKey(userId, `${PLUGIN}.read`, "Reader", ["userdata.read"]);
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
    await db?.query(`DELETE FROM api_keys WHERE plugin_id LIKE $1`, [`${PLUGIN}%`]);
    await db?.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it("refuses a key without imports.write and bad paths", async () => {
    expect((await post({ path: outside, mode: "copy" }, readKey)).statusCode).toBe(401);
    expect((await post({ path: "relative/dir", mode: "copy" })).statusCode).toBe(400);
    expect((await post({ path: path.join(outside, "missing"), mode: "copy" })).statusCode).toBe(400);
    expect((await post({ path: outside, mode: "move" })).statusCode).toBe(400);
  });

  it("refuses the home folder, a folder holding it, and the Desktop, Documents or Downloads in it", async () => {
    const { personalFolderRefusal } = await import("./folderRoutes.js");
    const home = path.join(outside, "home");
    for (const n of ["Desktop", "Documents", "Downloads", "Pictures", "Desktop/Birds"])
      mkdirSync(path.join(home, n), { recursive: true });
    expect(personalFolderRefusal(home, home)).toMatch(/whole home folder/);
    expect(personalFolderRefusal(outside, home)).toMatch(/whole home folder/);
    expect(personalFolderRefusal(path.join(home, "Desktop"), home)).toMatch(/whole Desktop folder/);
    expect(personalFolderRefusal(path.join(home, "downloads"), home)).toMatch(/whole Downloads folder/);
    expect(personalFolderRefusal(path.join(home, "Documents"), home)).toMatch(/whole Documents folder/);
    expect(personalFolderRefusal(path.join(home, "Desktop", "Birds"), home)).toBeNull();
    expect(personalFolderRefusal(path.join(home, "Pictures"), home)).toBeNull();

    const res = await post({ path: os.homedir(), mode: "copy" });
    expect([res.statusCode, res.json()]).toEqual([
      400,
      { error: "Lifer doesn't import your whole home folder. Choose a folder with just the photos." },
    ]);
  });

  it("copies a folder Lifer doesn't know, even when in-place was asked, and reports progress", async () => {
    const res = await post({ path: path.join(outside, "empty"), mode: "in-place" });
    expect(res.statusCode).toBe(202);
    const { id, mode } = res.json() as { id: string; mode: string };
    expect(mode).toBe("copy");
    let status = (await job(id)).json() as { running: boolean; total: number; error?: string | null };
    for (let i = 0; i < 100 && status.running; i++) {
      await new Promise((r) => setTimeout(r, 50));
      status = (await job(id)).json();
    }
    expect(status).toMatchObject({ running: false, total: 0, imported: 0, files: [] });
    expect((await job("0")).statusCode).toBe(404);
    expect((await job(id, otherWriteKey)).statusCode).toBe(404);

    // A scan started after it ends never shows as this import's progress.
    const { startWatchedFolderScan } = await import("../library/routes.js");
    expect(startWatchedFolderScan(userId, outside)).toBe(true);
    expect((await job(id)).json()).toEqual(status);
  });

  it("answers 404 once another scan started before the app saw its import end", async () => {
    const { startWatchedFolderScan, folderImportProgress } = await import("../library/routes.js");
    while (folderImportProgress(userId).running) await new Promise((r) => setTimeout(r, 50));
    const res = await post({ path: path.join(outside, "empty"), mode: "copy" });
    expect(res.statusCode).toBe(202);
    const { id } = res.json() as { id: string };
    while (folderImportProgress(userId).running) await new Promise((r) => setTimeout(r, 50));
    expect(startWatchedFolderScan(userId, outside)).toBe(true);
    expect((await job(id)).statusCode).toBe(404);
    while (folderImportProgress(userId).running) await new Promise((r) => setTimeout(r, 50));
  });

  it("waits for a library move to finish", async () => {
    const { runningJobNames } = await import("../lib/job.js");
    runningJobNames.add("storage-move");
    try {
      const res = await post({ path: path.join(outside, "empty"), mode: "copy" });
      expect([res.statusCode, res.json()]).toEqual([409, { error: "Wait for the library move to finish." }]);
    } finally {
      runningJobNames.delete("storage-move");
    }
  });

  it("refuses a copy while the library folder is missing and isn't a drive it has seen", async () => {
    const { writeLocalSettings } = await import("@lifer/core/localSettings.js");
    writeLocalSettings({ librarySeen: undefined });
    renameSync(dataDir, `${dataDir}-off`);
    try {
      const res = await post({ path: path.join(outside, "empty"), mode: "copy" });
      expect(res.statusCode).toBe(503);
    } finally {
      renameSync(`${dataDir}-off`, dataDir);
    }
  });

  it("leaves files in place inside the Lifer library", async () => {
    const inside = path.join(dataDir, "Photos from a card");
    mkdirSync(inside, { recursive: true });
    const res = await post({ path: inside, mode: "in-place" });
    expect(res.statusCode === 202 || res.statusCode === 409).toBe(true);
    if (res.statusCode === 202) expect(res.json()).toMatchObject({ mode: "in-place" });
  });

  it("leaves an ignored folder holding the chosen one alone when another scan is running", async () => {
    const routes = await import("../library/routes.js");
    const busy = path.join(outside, "busy");
    mkdirSync(busy, { recursive: true });
    for (let i = 0; i < 20; i++) writeFileSync(path.join(busy, `b${i}.jpg`), `not really a jpeg ${i}`);
    const inside = path.join(dataDir, "Cards", "Day 1");
    mkdirSync(inside, { recursive: true });
    const holding = path.join(dataDir, "Cards");
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2)`, [userId, holding]);
    try {
      expect(routes.startWatchedFolderScan(userId, busy)).toBe(true);
      expect((await post({ path: inside, mode: "in-place" })).statusCode).toBe(409);
      const rules = await db.query(`SELECT path FROM ignored_library_folders WHERE user_id = $1`, [userId]);
      expect(rules.rows.map((r) => r.path)).toContain(holding);
    } finally {
      while (routes.folderImportProgress(userId).running) await new Promise((r) => setTimeout(r, 50));
      await db.query(`DELETE FROM set_aside_files WHERE user_id = $1 AND path LIKE $2`, [userId, `${busy}%`]);
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path = $2`, [userId, holding]);
    }
  }, 60_000);

  it("copies none of a folder ignored in Review, as an in-place import reads none of it", async () => {
    const routes = await import("../library/routes.js");
    const trip = path.join(outside, "trip");
    mkdirSync(path.join(trip, "keep"), { recursive: true });
    mkdirSync(path.join(trip, "blurry"), { recursive: true });
    writeFileSync(path.join(trip, "keep", "a.jpg"), "kept");
    writeFileSync(path.join(trip, "blurry", "b.jpg"), "ignored");
    const blurry = path.join(trip, "blurry");
    await db.query(`INSERT INTO ignored_library_folders (user_id, path) VALUES ($1, $2)`, [userId, blurry]);
    try {
      while (routes.folderImportProgress(userId).running) await new Promise((r) => setTimeout(r, 50));
      const res = await post({ path: trip, mode: "copy" });
      expect(res.statusCode).toBe(202);
      const { id } = res.json() as { id: string };
      let status = (await job(id)).json() as { running: boolean; total: number };
      for (let i = 0; i < 200 && status.running; i++) {
        await new Promise((r) => setTimeout(r, 50));
        status = (await job(id)).json();
      }
      expect(status).toMatchObject({ running: false, total: 1 });
    } finally {
      await db.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path = $2`, [userId, blurry]);
      await db.query(`DELETE FROM set_aside_files WHERE user_id = $1 AND path LIKE $2`, [userId, `${dataDir}%`]);
    }
  }, 60_000);

  it("files a folder in the mode sent and tags each filed photo, refusing Wildlife and a mode that's off", async () => {
    const routes = await import("../library/routes.js");
    const card = path.join(outside, "game");
    mkdirSync(path.join(card, "half 2"), { recursive: true });
    for (const [i, name] of ["a.jpg", "half 2/b.jpg"].entries())
      await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 200, g: 20 * i, b: 90 } } })
        .jpeg()
        .toFile(path.join(card, name));
    const lions = [{ facet: "Team", value: "Riverside Lions", state: "confirmed" }];
    const tags = {
      "a.jpg": lions,
      "half 2/b.jpg": [{ facet: "Player", value: "Sam Lee", state: "suggested" }],
      "gone.jpg": lions,
    };
    const before = await db.query<{ modes: string[] }>(`SELECT modes FROM users WHERE id = $1`, [userId]);
    const { forgetModes } = await import("../lib/modes.js");
    const setModes = async (modes: string[]) => {
      await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [userId, modes]);
      forgetModes();
    };
    let ids: string[] = [];
    try {
      await setModes(["wildlife"]);
      expect((await post({ path: card, mode: "copy", domain: "sports", tags })).json()).toMatchObject({
        code: "mode_off",
      });
      await setModes(["wildlife", "sports"]);
      expect((await post({ path: card, mode: "copy", domain: "wildlife" })).statusCode).toBe(400);
      while (routes.folderImportProgress(userId).running) await new Promise((r) => setTimeout(r, 50));
      const res = await post({ path: card, mode: "copy", domain: "sports", tags });
      expect(res.statusCode, res.body).toBe(202);
      const { id } = res.json() as { id: string };
      let status = (await job(id)).json() as { running: boolean; files?: { path: string; captureId: string }[] };
      for (let i = 0; i < 400 && status.running; i++) {
        await new Promise((r) => setTimeout(r, 50));
        status = (await job(id)).json();
      }
      const files = [...(status.files ?? [])].sort((x, y) => x.path.localeCompare(y.path));
      expect(files.map((f) => f.path)).toEqual([path.join(card, "a.jpg"), path.join(card, "half 2", "b.jpg")]);
      ids = files.map((f) => f.captureId);
      const rows = await db.query(
        `SELECT c.id, c.domain, c.tags, (SELECT array_agg(s.tag || ':' || s.state) FROM capture_tag_sources s WHERE s.capture_id = c.id) AS sources
           FROM captures_all c WHERE c.id = ANY($1)`,
        [ids],
      );
      const byId = new Map(rows.rows.map((r) => [r.id, r]));
      expect(byId.get(ids[0])).toMatchObject({
        domain: "sports",
        tags: ["Team|Riverside Lions"],
        sources: ["Team|Riverside Lions:confirmed"],
      });
      expect(byId.get(ids[1])).toMatchObject({ domain: "sports", tags: [], sources: ["Player|Sam Lee:suggested"] });
    } finally {
      await setModes(before.rows[0].modes);
      await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE id = ANY($1)`, [ids]);
      await db.query(`DELETE FROM originals WHERE capture_id = ANY($1)`, [ids]);
      await db.query(`DELETE FROM captures_all WHERE id = ANY($1)`, [ids]);
    }
  }, 120_000);

  it("files each file in its own mode, a mode that's off and an unlisted file as the import's", async () => {
    const routes = await import("../library/routes.js");
    const card = path.join(outside, "mixed");
    mkdirSync(card, { recursive: true });
    for (const [i, name] of ["match.jpg", "car.jpg", "other.jpg"].entries())
      await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 30, g: 60 * i, b: 150 } } })
        .jpeg()
        .toFile(path.join(card, name));
    // A bare RAW, with no edited copy to join.
    await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 90, g: 10, b: 10 } } })
      .jpeg()
      .toFile(path.join(card, "keeper.CR3"));
    const domains = {
      "match.jpg": "sports",
      "./car.jpg": "vehicles",
      "keeper.CR3": "sports",
      "gone.jpg": "sports",
    };
    const before = await db.query<{ modes: string[] }>(`SELECT modes FROM users WHERE id = $1`, [userId]);
    const { forgetModes } = await import("../lib/modes.js");
    const setModes = async (modes: string[]) => {
      await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [userId, modes]);
      forgetModes();
    };
    let ids: string[] = [];
    try {
      await setModes(["wildlife", "sports", "general"]);
      expect((await post({ path: card, mode: "copy", domains: { "car.jpg": "boats" } })).statusCode).toBe(400);
      while (routes.folderImportProgress(userId).running) await new Promise((r) => setTimeout(r, 50));
      const res = await post({ path: card, mode: "copy", domain: "general", domains });
      expect(res.statusCode, res.body).toBe(202);
      const { id } = res.json() as { id: string };
      type File = { path: string; captureId: string; domainSkipped?: string };
      let status = (await job(id)).json() as { running: boolean; files?: File[] };
      for (let i = 0; i < 400 && status.running; i++) {
        await new Promise((r) => setTimeout(r, 50));
        status = (await job(id)).json();
      }
      const files = new Map((status.files ?? []).map((f) => [path.basename(f.path), f]));
      expect(files.get("car.jpg")?.domainSkipped).toBe("mode_off");
      expect(files.get("match.jpg")).not.toHaveProperty("domainSkipped");
      expect(files.get("other.jpg")).not.toHaveProperty("domainSkipped");
      ids = [...files.values()].map((f) => f.captureId);
      const rows = await db.query<{ id: string; domain: string }>(
        `SELECT id, domain FROM captures_all WHERE id = ANY($1)`,
        [ids],
      );
      const domainOf = (name: string) => rows.rows.find((r) => r.id === files.get(name)?.captureId)?.domain;
      expect(["match.jpg", "car.jpg", "other.jpg", "keeper.CR3"].map(domainOf)).toEqual([
        "sports",
        "general",
        "general",
        "sports",
      ]);
    } finally {
      await setModes(before.rows[0].modes);
      await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE id = ANY($1)`, [ids]);
      await db.query(`DELETE FROM originals WHERE capture_id = ANY($1)`, [ids]);
      await db.query(`DELETE FROM captures_all WHERE id = ANY($1)`, [ids]);
    }
  }, 120_000);

  it("lets the app that sends a facet tag the file already held take it off the photo and the file again", async () => {
    const routes = await import("../library/routes.js");
    const { forgetModes } = await import("../lib/modes.js");
    const { exiftool } = await import("exiftool-vendored");
    const { readExifTags } = await import("../uploads/exif.js");
    const card = path.join(outside, "tagged game");
    mkdirSync(card, { recursive: true });
    const shot = path.join(card, "c.jpg");
    await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 30, g: 160, b: 90 } } })
      .jpeg()
      .toFile(shot);
    // As a culling app writes it: the value as a plain keyword, the tag as a top-level hierarchy.
    await exiftool.write(shot, { "XMP-dc:Subject": ["Lions"], "XMP-lr:HierarchicalSubject": ["Team|Lions"] } as never, {
      writeArgs: ["-overwrite_original"],
    });
    const before = await db.query<{ modes: string[] }>(`SELECT modes FROM users WHERE id = $1`, [userId]);
    const setModes = async (modes: string[]) => {
      await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [userId, modes]);
      forgetModes();
    };
    const tagsCall = (tags: object[], captureId: string) =>
      app.inject({
        method: "POST",
        url: "/api/imports/v1/tags",
        payload: { photos: [{ captureId, tags }] },
        headers: { ...HOST, "x-api-key": writeKey },
      });
    let id = "";
    try {
      await setModes(["wildlife", "sports"]);
      while (routes.folderImportProgress(userId).running) await new Promise((r) => setTimeout(r, 50));
      const res = await post({ path: card, mode: "copy", domain: "sports" });
      expect(res.statusCode, res.body).toBe(202);
      let status = (await job(res.json().id)).json() as { running: boolean; files?: { captureId: string }[] };
      for (let i = 0; i < 400 && status.running; i++) {
        await new Promise((r) => setTimeout(r, 50));
        status = (await job(res.json().id)).json();
      }
      id = status.files![0].captureId;
      const tagsOf = async () => (await db.query(`SELECT tags FROM captures_all WHERE id = $1`, [id])).rows[0].tags;
      expect(await tagsOf()).toEqual(["Team|Lions"]);

      const sent = await tagsCall([{ facet: "Team", value: "Lions", state: "confirmed" }], id);
      expect(sent.json().results[0].tags[0].result).toBe("already");
      await tagsCall([], id);
      expect(await tagsOf()).toEqual([]);
      const ref = (await db.query(`SELECT ref FROM originals WHERE capture_id = $1`, [id])).rows[0].ref as string;
      const file = (await readExifTags(ref)) as unknown as Record<string, unknown>;
      expect(file.HierarchicalSubject ?? []).not.toContain("Team|Lions");
      expect(file.Subject ?? []).not.toContain("Lions");
    } finally {
      await setModes(before.rows[0].modes);
      await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE id = $1`, [id || null]);
      await db.query(`DELETE FROM originals WHERE capture_id = $1`, [id || null]);
      await db.query(`DELETE FROM captures_all WHERE id = $1`, [id || null]);
    }
  }, 120_000);
});
