// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Folder imports land in the right mode: with only General on nothing is matched; with Wildlife
// and General on a photo the check is sure has no wildlife is General and an unsure one waits in
// Review; photos already left out become General only when the user asks, undoably.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import { ExifTool, type WriteTags } from "exiftool-vendored";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// No models in tests: the photo's red channel stands in for what the check would see.
const calls = vi.hoisted(() => ({ checks: 0, matches: 0 }));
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
    calls.checks++;
    const red = (await sharp(bytes).raw().toBuffer())[0];
    if (red < 100) return { notWildlife: { looksLike: "a landscape" }, invertebrate: null };
    if (red < 200)
      return { notWildlife: null, invertebrate: null, maybeNotWildlife: { looksLike: "a landscape", share: 0.6 } };
    return { notWildlife: null, invertebrate: null, animalEvidence: true };
  },
}));
// No vehicle is read from these pictures: a photo is a vehicle only when the user adds it as one.
vi.mock("../vehicles/picture.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readVehicleKind: async () => null,
  suggestFromPicture: async () => null,
}));
vi.mock("../species/matchByKeywords.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../species/matchByKeywords.js")>();
  return {
    ...real,
    matchSpeciesByKeywords: (...args: Parameters<typeof real.matchSpeciesByKeywords>) => {
      calls.matches++;
      return real.matchSpeciesByKeywords(...args);
    },
  };
});

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000002111";
const TOKEN = "lifer_test_import_modes_2111";
const SPECIES = "eeeeeeee-0000-4000-8000-0000000211a1";
const OTHER = "eeeeeeee-0000-4000-8000-000000002112";
const OTHER_TOKEN = "lifer_test_import_modes_2112";

describe.skipIf(!url)("imports land in the right mode", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let cookieName: string;
  let exiftool: ExifTool;
  let routes: typeof import("./routes.js");
  let setAside: typeof import("./setAside.js");
  let modes: typeof import("../lib/modes.js");

  const call = (method: "GET" | "POST", route: string, payload?: unknown) =>
    app.inject({ method, url: route, payload: payload as object, cookies: { [cookieName]: TOKEN } });

  async function setModes(m: string[]) {
    await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [USER, m]);
    modes.forgetModes();
  }

  // Every photo different bytes (its title), so none is already known from an earlier test.
  async function photo(folder: string, name: string, red: number, tags: string[] = []) {
    const file = path.join(dataDir, folder, name);
    mkdirSync(path.dirname(file), { recursive: true });
    await sharp({ create: { width: 48, height: 32, channels: 3, background: { r: red, g: 90, b: 60 } } })
      .jpeg()
      .toFile(file);
    await exiftool.write(
      file,
      { DateTimeOriginal: "2026:01:10 08:00:00", "XMP-dc:Subject": tags, "XMP-dc:Title": file } as WriteTags,
      {
        writeArgs: ["-overwrite_original"],
      },
    );
    return file;
  }

  // A JPEG standing in for a CR3: only its metadata and embedded preview are read.
  async function fakeRaw(file: string) {
    const jpeg = `${file}.tmp.jpg`;
    const preview = `${file}.preview.jpg`;
    const img = (w: number, h: number) =>
      sharp({ create: { width: w, height: h, channels: 3, background: { r: 10, g: 90, b: 40 } } }).jpeg();
    await img(64, 48).toFile(jpeg);
    await img(32, 24).toFile(preview);
    await exiftool.write(jpeg, { DateTimeOriginal: "2026:01:10 08:00:00" } as never, {
      writeArgs: ["-overwrite_original", `-ThumbnailImage<=${preview}`],
    });
    rmSync(preview);
    renameSync(jpeg, file);
  }

  async function walk(folder: string) {
    expect(routes.startWatchedFolderScan(USER, path.join(dataDir, folder))).toBe(true);
    while (routes.folderImportProgress(USER).running) await new Promise((r) => setTimeout(r, 50));
    return routes.folderImportProgress(USER);
  }

  const capturesIn = async (folder: string) =>
    (
      await db.query<{ name: string; kind: string; domain: string; species_id: string | null; trip_id: string | null }>(
        `SELECT regexp_replace(o.ref, '^.*/', '') AS name, o.kind, c.domain, c.species_id, c.trip_id
           FROM originals o JOIN captures_all c ON c.id = o.capture_id
          WHERE o.user_id = $1 AND o.ref LIKE $2 AND c.deleted_at IS NULL ORDER BY name`,
        [USER, `${path.join(dataDir, folder)}/%`],
      )
    ).rows;
  const setAsideIn = async (folder: string) =>
    (
      await db.query<{ name: string; status: string }>(
        `SELECT regexp_replace(path, '^.*/', '') AS name, status FROM set_aside_files
          WHERE user_id = $1 AND path LIKE $2 ORDER BY path`,
        [USER, `${path.join(dataDir, folder)}/%`],
      )
    ).rows;

  async function cleanup() {
    await db.query(`DELETE FROM set_aside_files WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
  }

  beforeAll(async () => {
    dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-import-modes-")));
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
    modes = await import("../lib/modes.js");
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'import-modes@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'import-modes-2@test', 'x')`, [OTHER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(OTHER_TOKEN),
      OTHER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 921611, 'Testus modalis', 'Modal Test Heron', 'aves')`,
      [SPECIES],
    );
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

  it("with only General on, imports every photo as General and matches nothing", async () => {
    await setModes(["general"]);
    await photo("OnlyGeneral", "family.jpg", 10);
    await photo("OnlyGeneral", "bird.jpg", 250);
    await photo("OnlyGeneral", "tagged.jpg", 250, ["Modal Test Heron"]);
    calls.checks = 0;
    calls.matches = 0;
    expect(await walk("OnlyGeneral")).toMatchObject({ imported: 3, notWildlife: 0, needReview: 0 });
    expect(calls).toEqual({ checks: 0, matches: 0 });
    expect((await capturesIn("OnlyGeneral")).map((c) => [c.name, c.domain, c.species_id])).toEqual([
      ["bird.jpg", "general", null],
      ["family.jpg", "general", null],
      ["tagged.jpg", "general", null],
    ]);
  });

  it("with Wildlife and General on, a sure not-wildlife photo is General and an unsure one waits in Review", async () => {
    await setModes(["wildlife", "general"]);
    await photo("Both", "family.jpg", 10);
    await photo("Both", "distant-bird.jpg", 150);
    await photo("Both", "bird.jpg", 250);
    await photo("Both", "tagged.jpg", 10, ["Modal Test Heron"]);
    const progress = await walk("Both");
    expect(progress).toMatchObject({ imported: 2, notWildlife: 1, needReview: 1 });
    const made = await capturesIn("Both");
    expect(made.map((c) => [c.name, c.domain, c.species_id])).toEqual([
      ["family.jpg", "general", null],
      ["tagged.jpg", "wildlife", SPECIES],
    ]);
    expect(await setAsideIn("Both")).toEqual([
      { name: "bird.jpg", status: "unrecognized" },
      { name: "distant-bird.jpg", status: "maybe_wildlife" },
    ]);
    // The summary lists the General photo for Move to Wildlife.
    const status = (await call("GET", "/api/library/reimport/status")).json();
    expect(status.generalCount).toBe(1);
    expect(status).not.toHaveProperty("generalCaptureIds");
    const ids = (await call("GET", "/api/library/reimport/general-ids")).json();
    const general = await db.query(`SELECT domain FROM captures_all WHERE id = ANY($1::uuid[])`, [ids.captureIds]);
    expect(general.rows).toEqual([{ domain: "general" }]);
  });

  it("an in-place import moves nothing and puts each General photo in its folder's trip", async () => {
    await setModes(["general"]);
    const christmas = await photo("Events/Christmas 2012", "tree.jpg", 10);
    const loose = await photo("Events", "loose.jpg", 10);
    const before = [christmas, loose].map((f) => [f, existsSync(f)]);
    const trip = await db.query<{ id: string }>(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind)
       VALUES ($1, 'Christmas 2012', $2, $2, 'event') RETURNING id`,
      [USER, path.dirname(christmas)],
    );
    await walk("Events");
    expect([christmas, loose].map((f) => [f, existsSync(f)])).toEqual(before);
    const refs = await db.query<{ ref: string; managed: boolean; trip_id: string | null }>(
      `SELECT o.ref, o.managed, c.trip_id FROM originals o JOIN captures_all c ON c.id = o.capture_id
        WHERE o.user_id = $1 AND o.ref = ANY($2) ORDER BY o.ref`,
      [USER, [christmas, loose]],
    );
    expect(refs.rows).toEqual([
      { ref: christmas, managed: false, trip_id: trip.rows[0].id },
      { ref: loose, managed: false, trip_id: null },
    ]);
  });

  it("pairs a RAW with a General photo, with no species check", async () => {
    await setModes(["general"]);
    await photo("Pair", "IMG_0300.jpg", 10);
    await fakeRaw(path.join(dataDir, "Pair", "IMG_0300.CR3"));
    await walk("Pair");
    const made = await capturesIn("Pair");
    expect(made.map((c) => [c.name, c.kind, c.domain])).toEqual([
      ["IMG_0300.CR3", "raw", "general"],
      ["IMG_0300.jpg", "jpeg", "general"],
    ]);
  });

  it("a trip folder import with no species brings the photo in as General, filed in the trip's folder", async () => {
    await setModes(["wildlife", "general"]);
    const source = await photo("TripSource", "party.jpg", 10);
    const dest = path.join(dataDir, "TripDest");
    const trip = await db.query<{ id: string }>(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind)
       VALUES ($1, 'Party', $2, $3, 'event') RETURNING id`,
      [USER, path.dirname(source), dest],
    );
    const { importInboxFile } = await import("../trips/import.js");
    const result = await importInboxFile(trip.rows[0].id, USER, null, source, dest, null, [], "ignore");
    expect(result).toMatchObject({ captureId: expect.any(String) });
    const row = await db.query<{ domain: string; species_id: string | null; trip_id: string; ref: string }>(
      `SELECT c.domain, c.species_id, c.trip_id, o.ref FROM captures_all c JOIN originals o ON o.capture_id = c.id
        WHERE c.id = $1`,
      [(result as { captureId: string }).captureId],
    );
    expect(row.rows[0]).toMatchObject({ domain: "general", species_id: null, trip_id: trip.rows[0].id });
    expect(row.rows[0].ref.startsWith(dest)).toBe(true);
    expect(existsSync(source)).toBe(true);
  });

  it("adds photos already left out as General only when asked, as a job that resumes and undoes in one step", async () => {
    await setModes(["wildlife"]);
    await photo("Earlier", "lake.jpg", 20);
    await photo("Earlier", "hills.jpg", 30);
    await photo("Earlier", "field.jpg", 40);
    await walk("Earlier");
    expect((await setAsideIn("Earlier")).map((r) => r.status)).toEqual([
      "not_wildlife",
      "not_wildlife",
      "not_wildlife",
    ]);

    // Off: no General to add to. On: still left out until the user presses the button.
    expect((await call("POST", "/api/library/set-aside/add-as-general", { kind: "notWildlife" })).statusCode).toBe(400);
    await setModes(["wildlife", "general"]);
    await walk("Earlier");
    expect(await capturesIn("Earlier")).toEqual([]);

    const { queued, batchId } = (
      await call("POST", "/api/library/set-aside/add-as-general", { kind: "notWildlife" })
    ).json();
    expect(queued).toBeGreaterThanOrEqual(3);
    while ((await call("GET", "/api/library/set-aside/add-as-general/status")).json().running)
      await new Promise((r) => setTimeout(r, 50));
    expect((await capturesIn("Earlier")).map((c) => [c.name, c.domain])).toEqual([
      ["field.jpg", "general"],
      ["hills.jpg", "general"],
      ["lake.jpg", "general"],
    ]);
    expect(await setAsideIn("Earlier")).toEqual([]);
    expect((await call("GET", "/api/library/set-aside/add-as-general/status")).json()).toMatchObject({ added: 3 });
    // Another user on the server sees none of it.
    const theirs = await app.inject({
      method: "GET",
      url: "/api/library/set-aside/add-as-general/status",
      cookies: { [cookieName]: OTHER_TOKEN },
    });
    expect(theirs.json()).toEqual({ running: false, left: 0, added: 0, error: null });

    // Undo: the photos go to the Trash, their files stay, and they're left out again as before.
    const undone = (await call("POST", `/api/library/set-aside/import-anyway/${batchId}/undo`)).json();
    expect(undone).toMatchObject({ trashed: 3 });
    expect(await capturesIn("Earlier")).toEqual([]);
    expect((await setAsideIn("Earlier")).map((r) => r.status)).toEqual([
      "not_wildlife",
      "not_wildlife",
      "not_wildlife",
    ]);
    expect(existsSync(path.join(dataDir, "Earlier", "lake.jpg"))).toBe(true);

    // A restart mid-job: the batch is still recorded, so the next look picks it up.
    const pending = await db.query<{ id: string }>(
      `INSERT INTO set_aside_import_batches (user_id, mode) VALUES ($1, 'general') RETURNING id`,
      [USER],
    );
    await db.query(`UPDATE set_aside_files SET import_batch_id = $2 WHERE user_id = $1 AND path LIKE $3`, [
      USER,
      pending.rows[0].id,
      `${path.join(dataDir, "Earlier")}/%`,
    ]);
    setAside.startSetAsideRetries();
    for (let i = 0; i < 200 && (await capturesIn("Earlier")).length < 3; i++)
      await new Promise((r) => setTimeout(r, 50));
    expect((await capturesIn("Earlier")).map((c) => c.domain)).toEqual(["general", "general", "general"]);
  }, 60_000);

  it("adds a photo waiting in Review as General by id, and Undo puts it back in Review", async () => {
    await setModes(["wildlife", "general"]);
    await photo("Unsure", "owl.jpg", 250);
    await walk("Unsure");
    const [row] = (
      await db.query<{ id: string; status: string }>(`SELECT id, status FROM set_aside_files WHERE path LIKE $1`, [
        `${path.join(dataDir, "Unsure")}/%`,
      ])
    ).rows;
    expect(row.status).toBe("unrecognized");

    const { queued, batchId } = (await call("POST", "/api/library/set-aside/add-as-general", { ids: [row.id] })).json();
    expect(queued).toBe(1);
    while ((await call("GET", "/api/library/set-aside/add-as-general/status")).json().running)
      await new Promise((r) => setTimeout(r, 50));
    expect((await capturesIn("Unsure")).map((c) => [c.name, c.domain, c.species_id])).toEqual([
      ["owl.jpg", "general", null],
    ]);

    await call("POST", `/api/library/set-aside/import-anyway/${batchId}/undo`);
    expect(await setAsideIn("Unsure")).toEqual([{ name: "owl.jpg", status: "unrecognized" }]);
  });

  it("Cancel leaves photos not yet added out again as before, with nothing left to resume", async () => {
    await setModes(["wildlife", "general"]);
    await photo("Stopped", "heron.jpg", 251);
    await walk("Stopped");
    // Queued as addAsGeneral does, but not started, so Cancel finds it still waiting.
    const batch = await db.query<{ id: string }>(
      `INSERT INTO set_aside_import_batches (user_id, mode) VALUES ($1, 'general') RETURNING id`,
      [USER],
    );
    const like = `${path.join(dataDir, "Stopped")}/%`;
    await db.query(
      `INSERT INTO set_aside_import_batch_files (batch_id, set_aside_id, snapshot)
       SELECT $1, id, to_jsonb(f) FROM set_aside_files f WHERE path LIKE $2`,
      [batch.rows[0].id, like],
    );
    await db.query(`UPDATE set_aside_files SET import_batch_id = $1, status = 'not_wildlife' WHERE path LIKE $2`, [
      batch.rows[0].id,
      like,
    ]);

    expect((await call("POST", "/api/library/set-aside/add-as-general/cancel")).json()).toEqual({ ok: true });
    expect(await setAsideIn("Stopped")).toEqual([{ name: "heron.jpg", status: "unrecognized" }]);
    expect(await capturesIn("Stopped")).toEqual([]);
    expect((await call("GET", "/api/library/set-aside/add-as-general/status")).json()).toMatchObject({
      running: false,
      left: 0,
    });
  });

  it("adds left-out photos, an Immich one too, as Vehicles only with Vehicles on, and resumes a Vehicles batch as Vehicles", async () => {
    await setModes(["wildlife"]);
    for (const [name, red] of [
      ["kart.jpg", 21],
      ["bike.jpg", 22],
      ["truck.jpg", 23],
    ] as const)
      await photo("Paddock", name, red);
    await photo("Pits", "van.jpg", 24);
    await photo("Pits", "bus.jpg", 26);
    await walk("Paddock");
    await walk("Pits");
    // An Immich photo left out as not wildlife; the fake server answers only for this test.
    const { saveLink } = await import("../integrations/immich/sync.js");
    await saveLink(USER, { serverUrl: "http://192.168.1.51:2283", apiKey: "immich-key", serverVersion: "1.130.0" });
    const hangar = await sharp({ create: { width: 52, height: 30, channels: 3, background: { r: 25, g: 90, b: 60 } } })
      .jpeg()
      .toBuffer();
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL) => {
      const u = new URL(String(input));
      if (u.pathname.endsWith("/original")) return new Response(new Uint8Array(hangar));
      return Response.json({ major: 1, minor: 130, patch: 0 });
    });
    const immich = await db.query<{ id: string }>(
      `INSERT INTO set_aside_files (user_id, path, root, content_hash, status, organize, foreign_folder, cull_option,
         matcher_version, immich_asset_id)
       VALUES ($1, 'Immich/hangar.jpg', $2, 'immich-hangar', 'not_wildlife', false, true, 'skip', 1, 'immich-hangar-1')
       RETURNING id`,
      [USER, `immich:${USER}`],
    );
    const paddock = await db.query<{ id: string }>(`SELECT id FROM set_aside_files WHERE path LIKE $1`, [
      `${path.join(dataDir, "Paddock")}/%`,
    ]);
    const ids = [...paddock.rows.map((r) => r.id), immich.rows[0].id];
    const vehicles = async () =>
      (
        await db.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM captures_all WHERE user_id = $1 AND domain = 'vehicles' AND deleted_at IS NULL`,
          [USER],
        )
      ).rows[0].n;

    try {
      // Off: no Vehicles to add to.
      const off = await call("POST", "/api/library/set-aside/add-as-general", { ids, mode: "vehicles" });
      expect(off.statusCode).toBe(400);
      await setModes(["wildlife", "general", "vehicles"]);

      const { queued } = (
        await call("POST", "/api/library/set-aside/add-as-general", { ids, mode: "vehicles" })
      ).json();
      expect(queued).toBe(4);
      while ((await call("GET", "/api/library/set-aside/add-as-general/status")).json().running)
        await new Promise((r) => setTimeout(r, 50));
      expect((await capturesIn("Paddock")).map((c) => c.domain)).toEqual(["vehicles", "vehicles", "vehicles"]);
      expect(await vehicles()).toBe(4);
      expect(await db.query(`SELECT 1 FROM set_aside_files WHERE id = ANY($1)`, [ids])).toMatchObject({ rowCount: 0 });

      // A restart mid-job: the Vehicles batch is still recorded, and its photos resume as Vehicles.
      const pending = await db.query<{ id: string }>(
        `INSERT INTO set_aside_import_batches (user_id, mode) VALUES ($1, 'vehicles') RETURNING id`,
        [USER],
      );
      await db.query(`UPDATE set_aside_files SET import_batch_id = $2 WHERE user_id = $1 AND path LIKE $3`, [
        USER,
        pending.rows[0].id,
        `${path.join(dataDir, "Pits")}/%`,
      ]);
      setAside.startSetAsideRetries();
      for (let i = 0; i < 200 && (await capturesIn("Pits")).length < 2; i++)
        await new Promise((r) => setTimeout(r, 50));
      expect((await capturesIn("Pits")).map((c) => c.domain)).toEqual(["vehicles", "vehicles"]);
    } finally {
      vi.stubGlobal("fetch", realFetch);
    }
  }, 60_000);
});
