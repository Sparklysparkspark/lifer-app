// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database:
//   TEST_DATABASE_URL=postgres://lifer@127.0.0.1:55432/lifer npx vitest run reimport
// Reimporting a folder with an edited TIFF next to a sensor-data TIFF (a RAW) and a HEIC: each
// is sorted by content, matched by its keywords, and gets derivatives.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ExifTool, type WriteTags } from "exiftool-vendored";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setTiffPhotometric } from "@lifer/core/uploads/testImages.js";
import { wildlifeOn } from "../testSupport/testModes.js";

const url = process.env.TEST_DATABASE_URL;
const USER = "dddddddd-0000-4000-8000-000000000130";
const SPECIES = "dddddddd-0000-4000-8000-00000000000d";
const COMMON = "Reimport Test Plover";
const TAKEN = "2024:06:01 08:30:00";
const hasHeicEncoder =
  process.platform === "darwin"
    ? existsSync("/usr/bin/sips")
    : existsSync("/usr/bin/heif-enc") || existsSync("/opt/homebrew/bin/heif-enc");

describe.skipIf(!url || !wildlifeOn)("library reimport of TIFF, RAW and HEIC", () => {
  let db: pg.Pool;
  let dataDir: string;
  let exiftool: ExifTool;
  let reimport: typeof import("./reimport.js");
  let editedTiff: string;
  let rawTiff: string;
  let heic: string;
  let strayUpload: string;

  async function cleanup() {
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE capture_id IN (SELECT id FROM captures_all WHERE user_id = $1)`, [
      USER,
    ]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-reimport-formats-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    // Inside the library on purpose: the walk must skip its derivatives and upload scratch files.
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    exiftool = new ExifTool();
    reimport = await import("./reimport.js");
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'reimport-formats@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 910804, 'Testus reimportensis', $2, 'aves') ON CONFLICT (id) DO NOTHING`,
      [SPECIES, COMMON],
    );

    const species = path.join(dataDir, "Birds", COMMON);
    mkdirSync(path.join(species, "Adjusted"), { recursive: true });
    mkdirSync(path.join(species, "RAW"), { recursive: true });
    const img = (shade: number) =>
      sharp({ create: { width: 96, height: 64, channels: 3, background: { r: shade, g: 120, b: 60 } } });

    // Same name in both folders: only the content tells the edit from the sensor data.
    editedTiff = path.join(species, "Adjusted", "IMG_0001.tif");
    await img(40).tiff().toFile(editedTiff);
    // sharp writes no DateTimeOriginal into a TIFF, and RAW pairing needs the capture time.
    await exiftool.write(editedTiff, { "XMP-dc:Subject": [COMMON], DateTimeOriginal: TAKEN } as WriteTags, {
      writeArgs: ["-overwrite_original"],
    });
    rawTiff = path.join(species, "RAW", "IMG_0001.tif");
    writeFileSync(rawTiff, setTiffPhotometric(await img(41).tiff().toBuffer(), 32803));
    await exiftool.write(rawTiff, { DateTimeOriginal: TAKEN } as WriteTags, { writeArgs: ["-overwrite_original"] });

    heic = path.join(species, "Adjusted", "IMG_0002.HEIC");
    if (hasHeicEncoder) {
      const src = path.join(dataDir, "..", `${path.basename(dataDir)}-heic-src.jpg`);
      await img(200).jpeg().toFile(src);
      if (process.platform === "darwin")
        execFileSync("/usr/bin/sips", ["-s", "format", "heic", src, "--out", heic], { stdio: "ignore" });
      else
        execFileSync(
          existsSync("/usr/bin/heif-enc") ? "/usr/bin/heif-enc" : "/opt/homebrew/bin/heif-enc",
          [src, "-o", heic],
          { stdio: "ignore" },
        );
      rmSync(src, { force: true });
      await exiftool.write(heic, { "XMP-dc:Subject": [COMMON], DateTimeOriginal: "2024:06:01 09:00:00" } as WriteTags, {
        writeArgs: ["-overwrite_original"],
      });
    }

    const { uploadTempDir } = await import("../lib/uploadWorkDir.js");
    mkdirSync(uploadTempDir(), { recursive: true });
    strayUpload = path.join(uploadTempDir(), "stray.jpg");
    await img(90).jpeg().toFile(strayUpload);
  }, 60_000);

  afterAll(async () => {
    await cleanup();
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.end();
    await exiftool.end();
    const { closeExiftool } = await import("../uploads/exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("sorts files by content and recovers each with derivatives", async () => {
    const { jpegs, raws } = await reimport.listManagedFiles(dataDir);
    expect(raws).toEqual([rawTiff]);
    expect(jpegs.sort()).toEqual((hasHeicEncoder ? [editedTiff, heic] : [editedTiff]).sort());
    expect([...jpegs, ...raws]).not.toContain(strayUpload);

    const tiffOutcome = await reimport.recoverJpeg(USER, editedTiff);
    expect(tiffOutcome).toMatchObject({ status: "recovered", scientificName: "Testus reimportensis" });
    if (tiffOutcome.status !== "recovered") return;
    const photo = await db.query<{ width: number; height: number; display_path: string }>(
      `SELECT width, height, display_path FROM photos WHERE id = $1`,
      [tiffOutcome.photoId],
    );
    expect(photo.rows[0]).toMatchObject({ width: 96, height: 64 });
    expect(existsSync(photo.rows[0].display_path)).toBe(true);
    const original = await db.query<{ kind: string; ref: string; file_size: string }>(
      `SELECT kind, ref, file_size FROM originals WHERE capture_id = $1`,
      [tiffOutcome.captureId],
    );
    expect(original.rows[0]).toMatchObject({ kind: "jpeg", ref: editedTiff });
    expect(Number(original.rows[0].file_size)).toBe(statSync(editedTiff).size);

    // Derivatives landed under app-data inside the library; a second walk still ignores them.
    const again = await reimport.listManagedFiles(dataDir);
    expect(again.jpegs.length + again.raws.length).toBe(jpegs.length + raws.length);

    const rawOutcome = await reimport.recoverRaw(USER, rawTiff);
    expect(rawOutcome).toEqual({ status: "recovered", captureId: tiffOutcome.captureId });
  }, 60_000);

  it("pairs a RAW with the edited copy beside it when its stem is on other cards too", async () => {
    const capture = async (dir: string, n: number) => {
      mkdirSync(dir, { recursive: true });
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at) VALUES ($1, $2, $3, NULL) RETURNING id`,
        [USER, SPECIES, `stem-${n}`],
      );
      await db.query(
        `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
         VALUES ($1, $2, 'jpeg', 'path', $3, false, $4, 1)`,
        [USER, c.rows[0].id, path.join(dir, "DSC_0001.jpg"), `stem-hash-${n}`],
      );
      return c.rows[0].id;
    };
    const cardA = path.join(dataDir, "Cards", "A");
    const cardB = path.join(dataDir, "Cards", "B");
    const a = await capture(cardA, 1);
    const b = await capture(cardB, 2);
    // RAWs with no capture time, so only the folder tells the two DSC_0001s apart.
    const raw = async (dir: string, shade: number) => {
      const file = path.join(dir, "DSC_0001.tif");
      const tiff = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: shade, g: 0, b: 0 } } })
        .tiff()
        .toBuffer();
      writeFileSync(file, setTiffPhotometric(tiff, 32803));
      return file;
    };
    expect(await reimport.recoverRaw(USER, await raw(cardB, 150))).toEqual({ status: "recovered", captureId: b });

    // Set aside for Review, then given a species there: it joins its edited copy, not a new photo.
    const setAside = await import("./setAside.js");
    const rawA = await raw(cardA, 160);
    const { computeContentHash } = await import("../uploads/fileFingerprint.js");
    const ctx = { root: cardA, volumeContext: null, organize: false, foreign: true, cullOption: "skip" as const };
    const outcome = { status: "unrecognized" as const, candidates: [], contentHash: await computeContentHash(rawA) };
    await setAside.noteOutcome(USER, rawA, outcome, ctx, await setAside.currentVersions());
    const row = await db.query<{ id: string }>(`SELECT id FROM set_aside_files WHERE user_id = $1 AND path = $2`, [
      USER,
      rawA,
    ]);
    expect(await setAside.importAs(USER, [row.rows[0].id], SPECIES)).toEqual({ imported: 1, gone: 0 });
    const owners = await db.query<{ capture_id: string }>(`SELECT capture_id FROM originals WHERE ref = $1`, [rawA]);
    expect(owners.rows).toEqual([{ capture_id: a }]);
    await db.query(`DELETE FROM set_aside_files WHERE user_id = $1`, [USER]);
  }, 30_000);

  it("pairs a RAW with a same-name edit beside it only when their times agree", async () => {
    const dir = path.join(dataDir, "Cards", "C");
    mkdirSync(dir, { recursive: true });
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at)
       VALUES ($1, $2, 'stem-time', '2019-03-01T10:00:00Z') RETURNING id`,
      [USER, SPECIES],
    );
    await db.query(
      `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, 'jpeg', 'path', $3, false, 'stem-time-hash', 1)`,
      [USER, c.rows[0].id, path.join(dir, "DSC_0002.jpg")],
    );
    const file = path.join(dir, "DSC_0002.tif");
    const tiff = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 170, g: 0, b: 0 } } })
      .tiff()
      .toBuffer();
    writeFileSync(file, setTiffPhotometric(tiff, 32803));
    await exiftool.write(file, { DateTimeOriginal: TAKEN } as WriteTags, { writeArgs: ["-overwrite_original"] });
    // The same card name from another shoot: years apart.
    expect(await reimport.recoverRaw(USER, file)).toMatchObject({ status: "unmatched" });

    const { extractExif, readExifTags } = await import("../uploads/exif.js");
    const { takenAt } = await extractExif(file, await readExifTags(file));
    await db.query(`UPDATE captures_all SET taken_at = $2 WHERE id = $1`, [c.rows[0].id, takenAt]);
    expect(await reimport.recoverRaw(USER, file)).toEqual({ status: "recovered", captureId: c.rows[0].id });
  }, 30_000);

  it("leaves a known photo's record on its own file when a copy turns up elsewhere", async () => {
    const copy = path.join(dataDir, "Imports", "IMG_0001-copy.tif");
    mkdirSync(path.dirname(copy), { recursive: true });
    copyFileSync(editedTiff, copy);
    expect(await reimport.recoverJpeg(USER, copy)).toMatchObject({ status: "already-known" });
    const ref = async () =>
      (await db.query<{ ref: string }>(`SELECT ref FROM originals WHERE ref IN ($1, $2)`, [editedTiff, copy])).rows;
    expect(await ref()).toEqual([{ ref: editedTiff }]);

    // Once the recorded file is really gone, the copy takes over.
    const moved = `${editedTiff}.away`;
    renameSync(editedTiff, moved);
    try {
      expect(await reimport.recoverJpeg(USER, copy)).toMatchObject({ status: "relinked" });
      expect(await ref()).toEqual([{ ref: copy }]);
    } finally {
      renameSync(moved, editedTiff);
      await db.query(`UPDATE originals SET ref = $1 WHERE ref = $2`, [editedTiff, copy]);
      rmSync(copy, { force: true });
    }
  }, 60_000);

  it.skipIf(!hasHeicEncoder)(
    "recovers a HEIC from its keywords with upright derivatives",
    async () => {
      const outcome = await reimport.recoverJpeg(USER, heic);
      expect(outcome).toMatchObject({ status: "recovered", scientificName: "Testus reimportensis" });
      if (outcome.status !== "recovered") return;
      const photo = await db.query<{ width: number; height: number; display_path: string }>(
        `SELECT width, height, display_path FROM photos WHERE id = $1`,
        [outcome.photoId],
      );
      expect(photo.rows[0]).toMatchObject({ width: 96, height: 64 });
      const display = await sharp(photo.rows[0].display_path).metadata();
      expect(display.format).toBe("webp");
      const capture = await db.query<{ taken_at: Date | null }>(`SELECT taken_at FROM captures WHERE id = $1`, [
        outcome.captureId,
      ]);
      expect(capture.rows[0].taken_at).toBeTruthy();
    },
    60_000,
  );

  it("imports a photo nothing matched as the species the user confirmed", async () => {
    const untagged = path.join(dataDir, "Misc", "untagged.jpg");
    mkdirSync(path.dirname(untagged), { recursive: true });
    await sharp({ create: { width: 32, height: 32, channels: 3, background: "#456" } })
      .jpeg()
      .toFile(untagged);
    expect(await reimport.recoverJpeg(USER, untagged)).toMatchObject({ status: "unrecognized" });
    const outcome = await reimport.recoverJpeg(USER, untagged, null, false, true, { option: "ignore" }, SPECIES);
    expect(outcome).toMatchObject({ status: "recovered", scientificName: "Testus reimportensis" });
  }, 60_000);

  it("brings back the place name Lifer wrote into the file", async () => {
    const { writeCaptureMetadata } = await import("../uploads/exif.js");
    const labelled = path.join(dataDir, "Birds", COMMON, "Adjusted", "labelled.jpg");
    await sharp({ create: { width: 32, height: 32, channels: 3, background: "#654" } })
      .jpeg()
      .toFile(labelled);
    await writeCaptureMetadata(labelled, {
      species: [{ commonName: COMMON, scientificName: "Testus reimportensis", taxonClass: "aves", family: null }],
      namingStyles: [],
      rating: null,
      isCover: false,
      takenAt: null,
      lat: null,
      lon: null,
      cameraModel: null,
      lens: null,
      focalLengthMm: null,
      aperture: null,
      shutter: null,
      iso: null,
      locationLabel: "Pigeon Lake",
    });
    const outcome = await reimport.recoverJpeg(USER, labelled);
    expect(outcome).toMatchObject({ status: "recovered" });
    if (outcome.status !== "recovered") return;
    const capture = await db.query<{ location_label: string | null }>(
      `SELECT location_label FROM captures WHERE id = $1`,
      [outcome.captureId],
    );
    expect(capture.rows[0].location_label).toBe("Pigeon Lake");
  }, 60_000);

  it("puts a file moved into the library back where it was when its import fails", async () => {
    const card = mkdtempSync(path.join(tmpdir(), "lifer-reimport-card-"));
    const source = path.join(card, "DCIM", "lifer-fail-insert.jpg");
    mkdirSync(path.dirname(source), { recursive: true });
    await sharp({ create: { width: 32, height: 32, channels: 3, background: "#789" } })
      .jpeg()
      .toFile(source);
    await exiftool.write(source, { "XMP-dc:Subject": [COMMON] } as WriteTags, { writeArgs: ["-overwrite_original"] });
    // Only this file's original row fails to insert.
    await db.query(`CREATE OR REPLACE FUNCTION lifer_test_fail_insert() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN IF NEW.ref LIKE '%lifer-fail-insert%' THEN RAISE EXCEPTION 'forced'; END IF; RETURN NEW; END $$`);
    await db.query(`CREATE TRIGGER lifer_test_fail_insert BEFORE INSERT ON originals
      FOR EACH ROW EXECUTE FUNCTION lifer_test_fail_insert()`);
    try {
      await expect(reimport.recoverJpeg(USER, source, null, true, true)).rejects.toThrow("forced");
      expect(existsSync(source)).toBe(true);
      const { jpegs } = await reimport.listManagedFiles(dataDir);
      expect(jpegs.filter((f) => f.includes("lifer-fail-insert"))).toEqual([]);
    } finally {
      await db.query(`DROP TRIGGER IF EXISTS lifer_test_fail_insert ON originals`);
      await db.query(`DROP FUNCTION IF EXISTS lifer_test_fail_insert()`);
      rmSync(card, { recursive: true, force: true });
    }
  }, 60_000);
});
