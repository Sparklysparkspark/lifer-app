// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database:
//   TEST_DATABASE_URL=postgres://lifer:lifer@localhost:5432/lifer_test npx vitest run reimportRaw
// Importing a folder in place: a RAW with no edited copy comes in as its own photo, named by its
// species folder and shown from its embedded preview; a RAW with an edited copy joins that photo.
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ExifTool } from "exiftool-vendored";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { wildlifeOn } from "../testSupport/testModes.js";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000881";
const SPECIES = "eeeeeeee-0000-4000-8000-000000000882";
const COMMON = "Rawonly Testing Kiskadee";
const TOKEN = "lifer_test_reimport_raw_token_881";
// A RAW in one species folder and its edited copy in another's.
const HAWK = { id: "eeeeeeee-0000-4000-8000-000000000883", name: "Rawfolder Testing Hawk" };
const KINGFISHER = { id: "eeeeeeee-0000-4000-8000-000000000884", name: "Rawfolder Testing Kingfisher" };

describe.skipIf(!url || !wildlifeOn)("folder import of RAWs with and without an edited copy", () => {
  let db: pg.Pool;
  let dir: string;
  let speciesDir: string;
  let app: FastifyInstance;
  let cookies: Record<string, string>;
  const writer = new ExifTool();

  async function cleanup() {
    await db.query(`DELETE FROM set_aside_files WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [[SPECIES, HAWK.id, KINGFISHER.id]]);
  }

  // A JPEG standing in for a CR3: only its metadata and embedded preview are read.
  async function fakeRaw(file: string, taken: string): Promise<void> {
    const jpeg = `${file}.tmp.jpg`;
    const preview = `${file}.preview.jpg`;
    const img = (w: number, h: number) =>
      sharp({ create: { width: w, height: h, channels: 3, background: { r: 30, g: 90, b: 40 } } }).jpeg();
    await img(64, 48).toFile(jpeg);
    await img(32, 24).toFile(preview);
    await writer.write(jpeg, { DateTimeOriginal: taken } as never, {
      writeArgs: ["-overwrite_original", `-ThumbnailImage<=${preview}`],
    });
    rmSync(preview);
    renameSync(jpeg, file);
  }

  async function runImport(): Promise<Record<string, unknown>> {
    const start = await app.inject({ method: "POST", url: "/api/library/reimport", payload: { path: dir }, cookies });
    expect([start.statusCode, start.json()]).toEqual([200, { started: true }]);
    let status: Record<string, unknown> = {};
    for (let i = 0; i < 300; i++) {
      status = (await app.inject({ method: "GET", url: "/api/library/reimport/status", cookies })).json();
      if (!status.running) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return status;
  }

  const filesOf = async () =>
    (
      await db.query<{ capture_id: string; kind: string; name: string; species_id: string; photo: string | null }>(
        `SELECT o.capture_id, o.kind, regexp_replace(o.ref, '^.*/', '') AS name, c.species_id,
                c.current_photo_id AS photo
           FROM originals o JOIN captures_all c ON c.id = o.capture_id
          WHERE o.user_id = $1 ORDER BY name`,
        [USER],
      )
    ).rows;

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-reimport-raw-")));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dir;
    process.env.APP_DATA_DIR = path.join(dir, "app");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'reimport-raw@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, 915881, 'Pitangus rawonlyensis', $2, 'aves')`,
      [SPECIES, COMMON],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 915883, 'Buteo rawfolderensis', $2, 'aves'), ($3, 915884, 'Chloroceryle rawfolderensis', $4, 'aves')`,
      [HAWK.id, HAWK.name, KINGFISHER.id, KINGFISHER.name],
    );
    const { hashToken } = await import("../auth/session.js");
    const { SESSION_COOKIE_NAME } = await import("@lifer/core/config.js");
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    cookies = { [SESSION_COOKIE_NAME]: TOKEN };

    // The layout people keep: Wildlife/<Group>/<Species>/RAW and .../Adjusted.
    speciesDir = path.join(dir, "Belize", "Wildlife", "Birds", COMMON);
    mkdirSync(path.join(speciesDir, "RAW"), { recursive: true });
    mkdirSync(path.join(speciesDir, "Adjusted"), { recursive: true });
    // Only a RAW and its sidecar: one photo.
    await fakeRaw(path.join(speciesDir, "RAW", "IMG_0100.CR3"), "2026:01:10 07:00:00");
    writeFileSync(
      path.join(speciesDir, "RAW", "IMG_0100.xmp"),
      // Lightroom keeps a RAW's location in its sidecar, not in the RAW.
      `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
        <rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/"
          exif:GPSLatitude="17,44.94N" exif:GPSLongitude="88,31.30W"/></rdf:RDF></x:xmpmeta>`,
    );
    // A RAW with its edited copy.
    await fakeRaw(path.join(speciesDir, "RAW", "IMG_0200.CR3"), "2026:01:10 08:00:00");
    const edited = path.join(speciesDir, "Adjusted", "IMG_0200.jpg");
    await sharp({ create: { width: 48, height: 32, channels: 3, background: "#468" } })
      .jpeg()
      .toFile(edited);
    await writer.write(edited, { DateTimeOriginal: "2026:01:10 08:00:00" } as never, {
      writeArgs: ["-overwrite_original"],
    });

    const { libraryRoutes } = await import("./routes.js");
    const { speciesSuggestRoutes } = await import("../captures/suggest.js");
    app = Fastify();
    await app.register(cookie);
    await app.register(libraryRoutes, { prefix: "/api" });
    await app.register(speciesSuggestRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await writer.end();
    await cleanup();
    await db.end();
    const { closeExiftool } = await import("../uploads/exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("brings in a lone RAW as its own photo and joins a RAW to its edited copy", async () => {
    const status = await runImport();
    expect(status).toMatchObject({
      running: false,
      error: null,
      jpegsRecovered: 2,
      rawsRecovered: 1,
      rawsUnmatched: 0,
      unmatched: [],
    });

    const files = await filesOf();
    expect(files.map((f) => [f.name, f.kind])).toEqual([
      ["IMG_0100.CR3", "raw"],
      ["IMG_0200.CR3", "raw"],
      ["IMG_0200.jpg", "jpeg"],
    ]);
    const [lone, pairedRaw, pairedJpeg] = files;
    expect(lone.species_id).toBe(SPECIES);
    expect(pairedRaw.capture_id).toBe(pairedJpeg.capture_id);
    expect(lone.capture_id).not.toBe(pairedJpeg.capture_id);
    // Both files in the same species folder: nothing to review.
    const state = await db.query(`SELECT identification_state FROM captures WHERE id = $1`, [pairedJpeg.capture_id]);
    expect(state.rows[0].identification_state).toBe("confirmed");

    const place = await db.query<{ lat: number; lon: number }>(`SELECT lat, lon FROM captures WHERE id = $1`, [
      lone.capture_id,
    ]);
    expect(place.rows[0].lat).toBeCloseTo(17.749, 2);
    expect(place.rows[0].lon).toBeCloseTo(-88.522, 2);

    // Shown from the RAW's embedded preview.
    const photo = await db.query<{ width: number; height: number }>(`SELECT width, height FROM photos WHERE id = $1`, [
      lone.photo,
    ]);
    expect(photo.rows[0]).toMatchObject({ width: 32, height: 24 });
  }, 60_000);

  it("adds nothing when the same folder is imported again", async () => {
    const before = await filesOf();
    const status = await runImport();
    expect(status).toMatchObject({ running: false, error: null, jpegsRecovered: 0, rawsRecovered: 0 });
    expect(await filesOf()).toEqual(before);
  }, 60_000);

  it("waits with a RAW whose edited copy couldn't be filed instead of making a second photo", async () => {
    const misc = path.join(dir, "Belize", "Misc");
    mkdirSync(misc, { recursive: true });
    await fakeRaw(path.join(misc, "IMG_0300.CR3"), "2026:01:11 09:00:00");
    await sharp({ create: { width: 48, height: 32, channels: 3, background: "#864" } })
      .jpeg()
      .toFile(path.join(misc, "IMG_0300.jpg"));
    const status = await runImport();
    expect(status).toMatchObject({ running: false, error: null, jpegsRecovered: 0, rawsUnmatched: 1 });
    expect((await filesOf()).map((f) => f.name)).not.toContain("IMG_0300.CR3");
  }, 60_000);

  it("pairs a RAW by time when another card has a photo of the same name, and lists one that doesn't fit", async () => {
    const edited = async (file: string, taken: string) => {
      mkdirSync(path.dirname(file), { recursive: true });
      await sharp({ create: { width: 48, height: 32, channels: 3, background: { r: taken.length * 9, g: 1, b: 2 } } })
        .jpeg()
        .toFile(file);
      await writer.write(file, { DateTimeOriginal: taken, "XMP-dc:Subject": [COMMON] } as never, {
        writeArgs: ["-overwrite_original"],
      });
    };
    const day = (n: number) => path.join(speciesDir, `Day ${n}`);
    mkdirSync(path.join(day(1), "RAW"), { recursive: true });
    mkdirSync(path.join(day(3), "RAW"), { recursive: true });
    await fakeRaw(path.join(day(1), "RAW", "IMG_0500.CR3"), "2026:01:13 11:00:00");
    await edited(path.join(day(1), "Adjusted", "IMG_0500.jpg"), "2026:01:13 11:00:00");
    // Another card's photo of the same name, later.
    await edited(path.join(day(2), "Adjusted", "IMG_0500.jpg"), "2026:01:14 12:00:00");
    // Its edited copy's time was changed: it doesn't pair, so it waits in Review.
    await fakeRaw(path.join(day(3), "RAW", "IMG_0600.CR3"), "2026:01:15 13:00:00");
    await edited(path.join(day(3), "Adjusted", "IMG_0600.jpg"), "2026:01:15 13:05:00");

    const status = await runImport();
    // IMG_0300's edited copy was never filed: that RAW still waits for it.
    expect(status).toMatchObject({ error: null, jpegsRecovered: 3, rawsRecovered: 1, rawsUnmatched: 1 });
    expect((status.unmatched as { relativePath: string }[]).map((f) => f.relativePath)).toContain(
      path.join("Belize", "Wildlife", "Birds", COMMON, "Day 3", "RAW", "IMG_0600.CR3"),
    );
    const pair = (await filesOf()).filter((f) => f.name === "IMG_0500.CR3" || f.name === "IMG_0500.jpg");
    const raw = pair.find((f) => f.kind === "raw")!;
    const day1 = await db.query(`SELECT capture_id FROM originals WHERE ref = $1`, [
      path.join(day(1), "Adjusted", "IMG_0500.jpg"),
    ]);
    expect(raw.capture_id).toBe(day1.rows[0].capture_id);
    const waiting = await db.query(
      `SELECT status FROM set_aside_files WHERE user_id = $1 AND path LIKE '%IMG_0600.CR3'`,
      [USER],
    );
    expect(waiting.rows).toEqual([{ status: "unrecognized" }]);
  }, 60_000);

  it("sends a photo to Review with both species when its RAW's folder names another", async () => {
    const birds = path.join(dir, "Mixup", "Birds");
    mkdirSync(path.join(birds, HAWK.name, "Adjusted"), { recursive: true });
    mkdirSync(path.join(birds, KINGFISHER.name, "RAW"), { recursive: true });
    await fakeRaw(path.join(birds, KINGFISHER.name, "RAW", "IMG_0400.CR3"), "2026:01:12 10:00:00");
    const edited = path.join(birds, HAWK.name, "Adjusted", "IMG_0400.jpg");
    await sharp({ create: { width: 48, height: 32, channels: 3, background: "#357" } })
      .jpeg()
      .toFile(edited);
    await writer.write(edited, { DateTimeOriginal: "2026:01:12 10:00:00" } as never, {
      writeArgs: ["-overwrite_original"],
    });

    const status = await runImport();
    expect(status).toMatchObject({ running: false, error: null, jpegsRecovered: 1, rawsRecovered: 1 });
    const pair = (await filesOf()).filter((f) => f.name.startsWith("IMG_0400"));
    expect(pair.map((f) => f.kind)).toEqual(["raw", "jpeg"]);
    expect(pair[0].capture_id).toBe(pair[1].capture_id);
    const capture = await db.query(
      `SELECT species_id, identification_state, suggestion_percent FROM captures WHERE id = $1`,
      [pair[0].capture_id],
    );
    expect(capture.rows[0]).toEqual({ species_id: HAWK.id, identification_state: "suggested", suggestion_percent: 50 });

    const res = await app.inject({ method: "GET", url: `/api/captures/${pair[0].capture_id}/suggestions`, cookies });
    expect(res.statusCode).toBe(200);
    expect(res.json().suggestions[0]).toMatchObject({ id: KINGFISHER.id, source: "file_name" });
  }, 60_000);
});
