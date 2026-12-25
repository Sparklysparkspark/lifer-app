// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// A folder import files vehicle photos as vehicles only with Vehicles on: named by their folder,
// or read as a vehicle from the picture. With it off nothing changes, and no catalog is read.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ExifTool, type WriteTags } from "exiftool-vendored";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// No models in tests: the photo's colour stands in for what CLIP would see. Red under 100 reads as
// not wildlife; green over 200 reads as a vehicle, a train when red is 50 to 99, else a car.
const held = vi.hoisted(() => ({ f40: "" }));
const channels = async (image: Buffer) => [...(await sharp(image).raw().toBuffer()).subarray(0, 2)].map((c) => c / 255);
vi.mock("@lifer/core/species/textEmbedding.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isTextModelDownloaded: () => true,
}));
vi.mock("@lifer/core/species/embeddings.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  computeEmbedding: channels,
  photoVector: async (_kind: string, image: Buffer | { path: string }) =>
    channels(Buffer.isBuffer(image) ? image : readFileSync(image.path)),
  storeCaptureEmbedding: async () => {},
}));
vi.mock("../species/wildlifeCheck.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkSubject: async (_bytes: Buffer, embedding: number[]) =>
    embedding[0] < 100 / 255
      ? { notWildlife: { looksLike: "a car" }, invertebrate: null }
      : { notWildlife: null, invertebrate: null, animalEvidence: true },
}));
vi.mock("./picture.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readVehicleKind: async (image: number[]) =>
    image[1] > 0.8 ? { kind: image[0] >= 50 / 255 ? "train" : "car", share: 0.9 } : null,
  suggestFromPicture: async () => ({ subjectId: held.f40, confidence: 0.55 }),
}));

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000263";

describe.skipIf(!url)("importing vehicle photos", () => {
  let db: pg.Pool;
  let dataDir: string;
  let exiftool: ExifTool;
  let routes: typeof import("../library/routes.js");
  let modes: typeof import("../lib/modes.js");

  async function setModes(m: string[]) {
    await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [USER, m]);
    modes.forgetModes();
  }

  // Every photo different bytes (its path as title), so none is already known from another test.
  async function photo(file: string, red: number, green: number, tags: WriteTags = {}) {
    mkdirSync(path.dirname(file), { recursive: true });
    await sharp({ create: { width: 48, height: 32, channels: 3, background: { r: red, g: green, b: 60 } } })
      .jpeg()
      .toFile(file);
    await exiftool.write(file, { "XMP-dc:Title": file, ...tags } as WriteTags, { writeArgs: ["-overwrite_original"] });
  }

  async function walk(folder: string) {
    expect(routes.startWatchedFolderScan(USER, folder)).toBe(true);
    while (routes.folderImportProgress(USER).running) await new Promise((r) => setTimeout(r, 50));
  }

  /** Every photo under `folder` by file name: its mode and what Lifer suggests it shows. */
  async function imported(folder: string) {
    const res = await db.query<{ name: string; domain: string; subjects: string[] }>(
      `SELECT regexp_replace(o.ref, '^.*/', '') AS name, c.domain,
              ARRAY(SELECT s.name || ':' || v.source FROM capture_vehicle_subjects v
                    JOIN vehicle_subjects s ON s.id = v.subject_id WHERE v.capture_id = c.id ORDER BY s.name) AS subjects
         FROM captures_all c JOIN originals o ON o.capture_id = c.id WHERE c.user_id = $1 AND o.ref LIKE $2`,
      [USER, `${folder}/%`],
    );
    return Object.fromEntries(res.rows.map(({ name, ...rest }) => [name, rest]));
  }
  const leftOut = async (folder: string) =>
    Object.fromEntries(
      (
        await db.query<{ name: string; status: string }>(
          `SELECT regexp_replace(path, '^.*/', '') AS name, status FROM set_aside_files
            WHERE user_id = $1 AND path LIKE $2`,
          [USER, `${folder}/%`],
        )
      ).rows.map((r) => [r.name, r.status]),
    );

  async function cleanup() {
    await db.query(`DELETE FROM set_aside_files WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-vehicles-import-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = path.join(dataDir, "library");
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    exiftool = new ExifTool();
    routes = await import("../library/routes.js");
    modes = await import("../lib/modes.js");
    await cleanup();
    held.f40 = (
      await db.query(`SELECT id FROM vehicle_subjects WHERE name = 'F40' AND owner_user_id IS NULL`)
    ).rows[0].id;
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'vehicles-import@test', 'x')`, [USER]);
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

  it("leaves a car out as not wildlife while Vehicles is off, as before", async () => {
    await setModes(["wildlife"]);
    const card = path.join(dataDir, "Off");
    await photo(path.join(card, "car.jpg"), 10, 250);
    await photo(path.join(card, "Porsche 911", "porsche.jpg"), 250, 90);
    await walk(card);
    expect(await imported(card)).toEqual({});
    expect(await leftOut(card)).toEqual({ "car.jpg": "not_wildlife", "porsche.jpg": "unrecognized" });
  });

  it("with Wildlife and Vehicles on, files vehicles as vehicles and leaves wildlife and scenery as they were", async () => {
    await setModes(["wildlife", "vehicles"]);
    const card = path.join(dataDir, "WildlifeVehicles");
    await photo(path.join(card, "car.jpg"), 10, 250, {
      "XMP-lr:HierarchicalSubject": ["Event|Le Mans 2026"],
      "XMP-dc:Subject": ["G-EUPT"],
    } as WriteTags);
    await photo(path.join(card, "train.jpg"), 70, 250);
    await photo(path.join(card, "scenery.jpg"), 10, 90);
    await photo(path.join(card, "bird.jpg"), 240, 80);
    // The folder names the model: filed without looking at the picture.
    await photo(path.join(card, "Porsche 911", "porsche.jpg"), 250, 90);
    // Only the make: the picture has to agree it's a car, and its guess under another make is dropped.
    await photo(path.join(card, "Porsche", "make.jpg"), 20, 240);
    await walk(card);

    expect(await imported(card)).toEqual({
      "car.jpg": { domain: "vehicles", subjects: ["F40:picture"] },
      "train.jpg": { domain: "vehicles", subjects: ["F40:picture"] },
      "porsche.jpg": { domain: "vehicles", subjects: ["911:folder"] },
      "make.jpg": { domain: "vehicles", subjects: ["Porsche:folder"] },
    });
    const tags = (
      await db.query(
        `SELECT tags FROM captures_all c JOIN originals o ON o.capture_id = c.id WHERE o.ref LIKE '%/WildlifeVehicles/car.jpg'`,
      )
    ).rows[0].tags;
    expect(tags).toEqual(expect.arrayContaining(["Event|Le Mans 2026", "Registration|G-EUPT"]));
    expect(await leftOut(card)).toEqual({ "bird.jpg": "unrecognized", "scenery.jpg": "not_wildlife" });
  });

  it("with Vehicles and General on, reads the picture: a car is a vehicle and a landscape General", async () => {
    await setModes(["vehicles", "general"]);
    const card = path.join(dataDir, "VehiclesGeneral");
    await photo(path.join(card, "car.jpg"), 10, 250);
    await photo(path.join(card, "landscape.jpg"), 10, 90);
    await walk(card);
    expect(await imported(card)).toEqual({
      "car.jpg": { domain: "vehicles", subjects: ["F40:picture"] },
      "landscape.jpg": { domain: "general", subjects: [] },
    });
  });

  it("with Vehicles alone, files everything as Vehicles", async () => {
    await setModes(["vehicles"]);
    const card = path.join(dataDir, "VehiclesOnly");
    await photo(path.join(card, "car.jpg"), 10, 250);
    await photo(path.join(card, "landscape.jpg"), 10, 90);
    await walk(card);
    const got = await imported(card);
    expect(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.domain]))).toEqual({
      "car.jpg": "vehicles",
      "landscape.jpg": "vehicles",
    });
  });

  it("with General alone, never reads the vehicle catalog", async () => {
    await setModes(["general"]);
    const { pool } = await import("@lifer/core/db.js");
    const spy = vi.spyOn(pool, "query");
    const card = path.join(dataDir, "GeneralOnly");
    await photo(path.join(card, "Porsche 911", "car.jpg"), 10, 250);
    await walk(card);
    const sql = spy.mock.calls.map((c) => String(typeof c[0] === "string" ? c[0] : (c[0] as { text?: string }).text));
    spy.mockRestore();
    expect(sql.some((q) => /vehicle_subjects|vehicle_kinds/.test(q))).toBe(false);
    expect(await imported(card)).toEqual({ "car.jpg": { domain: "general", subjects: [] } });
  });
});
