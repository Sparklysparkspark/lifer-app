// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Uploads take a mode: a General photo, its RAW, a RAW on its own, a video and its frame file by
// General's rules with no species; an edit joins a General RAW, never a head in another mode;
// a species or a mode that's off is refused.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import pg from "pg";
import sharp from "sharp";
import { ExifTool } from "exiftool-vendored";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Spied, so a test can tell whether any species model ran.
vi.mock("@lifer/core/species/embeddings.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("@lifer/core/species/embeddings.js")>();
  return {
    ...real,
    photoVectors: vi.fn(real.photoVectors),
    storeIdCaptureEmbedding: vi.fn(real.storeIdCaptureEmbedding),
    suggestionVectorKind: vi.fn(real.suggestionVectorKind),
  };
});

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000001001";
const WILD_ONLY = "eeeeeeee-0000-4000-8000-000000001002";
const GENERAL_ONLY = "eeeeeeee-0000-4000-8000-000000001003";
const SPECIES = "eeeeeeee-0000-4000-8000-00000000100a";
const DRIVE = "eeeeeeee-0000-4000-8000-00000000100d";
const TOKEN = "lifer_test_general_uploads_1001";
const WILD_TOKEN = "lifer_test_general_uploads_1002";
const GENERAL_TOKEN = "lifer_test_general_uploads_1003";
const SYNC_KEY = "lifer_test_general_uploads_sync_1002";

type Tags = Record<string, string>;
const press = (taken: string, serial: string): Tags => ({
  DateTimeOriginal: taken,
  SubSecTimeOriginal: "45",
  SerialNumber: serial,
  Model: "Canon EOS R5",
});

describe.skipIf(!url)("uploads take a mode", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let cookieName = "";
  let exiftool: ExifTool;

  async function file(rel: string, tags: Tags, shade = 120): Promise<Buffer> {
    const out = path.join(dir, "files", rel);
    mkdirSync(path.dirname(out), { recursive: true });
    // A JPEG body stands in for a RAW too: exiftool reads by content.
    const jpeg = `${out}.tmp.jpg`;
    await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: shade, g: 90, b: 40 } } })
      .jpeg()
      .toFile(jpeg);
    await exiftool.write(jpeg, tags as never, { writeArgs: ["-overwrite_original"] });
    renameSync(jpeg, out);
    return readFileSync(out);
  }

  async function post(
    route: string,
    fields: Record<string, string>,
    field: string,
    name: string,
    bytes: Buffer,
    type: string,
    token = TOKEN,
    apiKey?: string,
  ) {
    const body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.append(k, v);
    body.append(field, new Blob([new Uint8Array(bytes)], { type }), name);
    const res = new Response(body);
    return app.inject({
      method: "POST",
      url: `/api${route}`,
      payload: Buffer.from(await res.arrayBuffer()),
      headers: { "content-type": res.headers.get("content-type")!, ...(apiKey && { "x-api-key": apiKey }) },
      cookies: apiKey ? {} : { [cookieName]: token },
    });
  }

  const captureOf = async (id: string) =>
    (
      await db.query<{ domain: string; species_id: string | null; current_photo_id: string | null }>(
        `SELECT domain, species_id, current_photo_id FROM captures_all WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const refs = async (captureId: string) =>
    Object.fromEntries(
      (
        await db.query<{ kind: string; ref: string }>(`SELECT kind, ref FROM originals WHERE capture_id = $1`, [
          captureId,
        ])
      ).rows.map((r) => [r.kind, r.ref]),
    );
  /** Where General's rules put a file of this kind and date. */
  async function generalFolder(kind: "raw" | "edit", subfolder: "RAW" | "Adjusted" | "Video", takenAt: Date | null) {
    const { filingFolder, filingTarget } = await import("./managedFolders.js");
    const { getUserFileSettings } = await import("../lib/userFileSettings.js");
    const settings = await getUserFileSettings(USER, "general");
    const base = (await filingTarget(USER, kind, {}, settings)).base;
    return filingFolder(USER, { mode: "general" }, base, { subfolder, takenAt }, settings);
  }

  async function cleanup() {
    for (const u of [USER, WILD_ONLY, GENERAL_ONLY]) {
      await db.query(`DELETE FROM user_species WHERE user_id = $1`, [u]);
      await db.query(`DELETE FROM capture_versions WHERE user_id = $1`, [u]);
      await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE user_id = $1`, [u]);
      await db.query(`DELETE FROM filing_queue WHERE user_id = $1`, [u]);
      await db.query(`DELETE FROM originals WHERE user_id = $1`, [u]);
      await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [u]);
      await db.query(`DELETE FROM sessions WHERE user_id = $1`, [u]);
      await db.query(`DELETE FROM api_keys WHERE user_id = $1`, [u]);
      await db.query(`DELETE FROM users WHERE id = $1`, [u]);
    }
    await db.query(`DELETE FROM trips WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM storage_volumes WHERE id = $1`, [DRIVE]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-general-uploads-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dir;
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    delete process.env.LIFER_LIBRARY_ROOTS;
    db = new pg.Pool({ connectionString: url });
    exiftool = new ExifTool();
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes)
       VALUES ($1, 'general-uploads@test', 'x', '{wildlife,general}'), ($2, 'general-uploads-wild@test', 'x', '{wildlife}'),
              ($3, 'general-uploads-general@test', 'x', '{general}')`,
      [USER, WILD_ONLY, GENERAL_ONLY],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 921001, 'Alcedo modalis', 'Mode Kingfisher', 'aves')`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO sessions (id, user_id, expires_at)
       VALUES ($1, $2, now() + interval '1 day'), ($3, $4, now() + interval '1 day'), ($5, $6, now() + interval '1 day')`,
      [hashToken(TOKEN), USER, hashToken(WILD_TOKEN), WILD_ONLY, hashToken(GENERAL_TOKEN), GENERAL_ONLY],
    );
    const { hashApiKey } = await import("../auth/apiKeys.js");
    await db.query(
      `INSERT INTO api_keys (user_id, name, key_hash, permissions) VALUES ($1, 'desktop', $2, '{sync,photos.read,photos.write}')`,
      [WILD_ONLY, hashApiKey(SYNC_KEY)],
    );
    const { forgetModes } = await import("../lib/modes.js");
    forgetModes();
    app = Fastify();
    await app.register(cookie);
    await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024 } });
    const { uploadRoutes } = await import("./routes.js");
    const { photoRoutes } = await import("../photos/routes.js");
    await app.register(uploadRoutes, { prefix: "/api" });
    await app.register(photoRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (db) {
      await cleanup();
      await db.end();
    }
    await exiftool?.end();
    const { closeExiftool } = await import("./exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("refuses a species with General, a mode that's off, and an unknown mode", async () => {
    const bytes = await file("refuse/IMG_0001.jpg", press("2026:05:01 10:00:00", "1"));
    const general = await post(
      "/uploads",
      { domain: "general", speciesId: SPECIES },
      "file",
      "IMG_0001.jpg",
      bytes,
      "image/jpeg",
    );
    expect(general.statusCode).toBe(400);
    expect(general.json().error).toMatch(/only for Wildlife/);
    const off = await post("/uploads", { domain: "general" }, "file", "IMG_0001.jpg", bytes, "image/jpeg", WILD_TOKEN);
    expect(off.statusCode).toBe(400);
    expect(off.json().error).toMatch(/off/);
    const unknown = await post("/uploads", { domain: "cars" }, "file", "IMG_0001.jpg", bytes, "image/jpeg");
    expect(unknown.statusCode).toBe(400);
    // Both modes on and neither sent: it can't tell, so the species is still asked for.
    const neither = await post("/uploads", {}, "file", "IMG_0001.jpg", bytes, "image/jpeg");
    expect(neither.json().error).toBe("speciesId field is required");
    const video = await post(
      "/uploads/video",
      { domain: "general", speciesId: SPECIES },
      "file",
      "c.mp4",
      bytes,
      "video/mp4",
    );
    expect(video.statusCode).toBe(400);
  });

  it("takes a linked desktop's upload in a mode that's off and keeps it out of sight", async () => {
    const bytes = await file("sync-off/IMG_0002.jpg", press("2026:05:02 10:00:00", "2"));
    const res = await post(
      "/uploads",
      { domain: "general" },
      "file",
      "IMG_0002.jpg",
      bytes,
      "image/jpeg",
      "",
      SYNC_KEY,
    );
    expect(res.statusCode).toBe(201);
    const id = res.json().captureId as string;
    expect(await captureOf(id)).toMatchObject({ domain: "general", species_id: null });
    const { capturesFor, userModes } = await import("../lib/modes.js");
    const seen = await db.query(`SELECT 1 FROM ${capturesFor(await userModes(WILD_ONLY))} c WHERE c.id = $1`, [id]);
    expect(seen.rowCount).toBe(0);
  });

  it("pairs a General JPEG and its RAW and files both by General's rules", async () => {
    const taken = "2026:05:02 10:00:00";
    const jpg = await post(
      "/uploads",
      { domain: "general" },
      "file",
      "IMG_0100.jpg",
      await file("pair/IMG_0100.jpg", press(taken, "2")),
      "image/jpeg",
    );
    expect(jpg.statusCode, jpg.body).toBe(201);
    const { captureId } = jpg.json();
    expect(await captureOf(captureId)).toMatchObject({ domain: "general", species_id: null });
    expect((await captureOf(captureId)).current_photo_id).not.toBeNull();
    expect((await db.query(`SELECT 1 FROM user_species WHERE user_id = $1`, [USER])).rowCount).toBe(0);

    const raw = await post(
      "/uploads/raw",
      {},
      "files",
      "IMG_0100.CR3",
      await file("pair/IMG_0100.CR3", press(taken, "2"), 121),
      "image/x-canon-cr3",
    );
    expect(raw.statusCode, raw.body).toBe(201);
    expect(raw.json().results[0]).toMatchObject({ linked: true, captureId });

    const at = new Date("2026-05-02T10:00:00Z");
    const filed = await refs(captureId);
    expect(path.dirname(filed.jpeg)).toBe(await generalFolder("edit", "Adjusted", at));
    expect(path.dirname(filed.raw)).toBe(await generalFolder("raw", "RAW", at));
    expect(filed.jpeg).not.toContain("Kingfisher");
  });

  it("leaves an imported General JPEG byte-identical with the same mtime", async () => {
    const bytes = await file("untouched/IMG_0150.jpg", press("2026:05:02 11:00:00", "15"));
    const res = await post("/uploads", { domain: "general" }, "file", "IMG_0150.jpg", bytes, "image/jpeg");
    expect(res.statusCode, res.body).toBe(201);
    const { captureId } = res.json();
    const ref = (await refs(captureId)).jpeg;
    const { syncCaptureXmpSidecars } = await import("./xmpSidecarSync.js");
    // Writes to one file run in order, so this waits out the import's own write too.
    const past = new Date("2020-01-01T00:00:00Z");
    utimesSync(ref, past, past);
    await syncCaptureXmpSidecars(USER, captureId);
    expect(readFileSync(ref).equals(bytes)).toBe(true);
    expect(statSync(ref).mtimeMs).toBe(past.getTime());
  });

  it("runs no species model for a General import, or on a General-only account's check", async () => {
    const embeddings = await import("@lifer/core/species/embeddings.js");
    const photoVectors = vi.mocked(embeddings.photoVectors);
    const idVectors = vi.mocked(embeddings.storeIdCaptureEmbedding);
    photoVectors.mockClear();
    idVectors.mockClear();
    const general = await post(
      "/uploads",
      { domain: "general" },
      "file",
      "IMG_0160.jpg",
      await file("models/IMG_0160.jpg", press("2026:05:02 12:00:00", "16")),
      "image/jpeg",
    );
    expect(general.statusCode, general.body).toBe(201);
    await vi.waitFor(() => expect(photoVectors).toHaveBeenCalled());
    for (const [, opts] of photoVectors.mock.calls) {
      expect(opts.kinds).toEqual(["clip"]);
      expect(opts.presence).toBeFalsy();
    }
    expect(idVectors).not.toHaveBeenCalled();

    // Wildlife's import still counts the animals.
    photoVectors.mockClear();
    const wild = await post(
      "/uploads",
      { speciesId: SPECIES },
      "file",
      "IMG_0161.jpg",
      await file("models/IMG_0161.jpg", press("2026:05:02 12:01:00", "16"), 125),
      "image/jpeg",
    );
    expect(wild.statusCode, wild.body).toBe(201);
    await vi.waitFor(() => expect(photoVectors).toHaveBeenCalled());
    expect(photoVectors.mock.calls[0][1].presence).toBe(true);

    const suggestionKind = vi.mocked(embeddings.suggestionVectorKind);
    suggestionKind.mockClear();
    const check = await post(
      "/uploads/inspect",
      {},
      "file",
      "IMG_0162.jpg",
      await file("models/IMG_0162.jpg", press("2026:05:02 12:02:00", "16"), 135),
      "image/jpeg",
      GENERAL_TOKEN,
    );
    expect(check.statusCode, check.body).toBe(200);
    expect(suggestionKind).not.toHaveBeenCalled();
    expect(check.json()).toMatchObject({ suggestions: [], notWildlife: null, waitingForSpecies: false });
  });

  it("files a General RAW sent on its own and shows it", async () => {
    const res = await post(
      "/uploads",
      { domain: "general" },
      "file",
      "IMG_0200.CR3",
      await file("solo/IMG_0200.CR3", press("2026:05:03 10:00:00", "3")),
      "image/x-canon-cr3",
    );
    expect(res.statusCode, res.body).toBe(201);
    const { captureId } = res.json();
    expect(await captureOf(captureId)).toMatchObject({ domain: "general", species_id: null });
    const shown = await db.query(`SELECT 1 FROM library_captures WHERE id = $1`, [captureId]);
    expect(shown.rowCount).toBe(1);
    expect(path.dirname((await refs(captureId)).raw)).toBe(
      await generalFolder("raw", "RAW", new Date("2026-05-03T10:00:00Z")),
    );
  });

  it("saves a frame of a General video as a General photo beside it", async () => {
    const ffmpeg = createRequire(import.meta.url)("ffmpeg-static") as string;
    const clip = path.join(dir, "clip.mp4");
    execFileSync(
      ffmpeg,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=2:size=64x48:rate=10",
        "-pix_fmt",
        "yuv420p",
        "-c:v",
        "libx264",
        clip,
      ],
      { stdio: "ignore" },
    );
    const video = await post(
      "/uploads/video",
      { domain: "general" },
      "file",
      "CLIP_0300.mp4",
      readFileSync(clip),
      "video/mp4",
    );
    expect(video.statusCode, video.body).toBe(201);
    const v = video.json() as { captureId: string; photoId: string };
    expect(await captureOf(v.captureId)).toMatchObject({ domain: "general", species_id: null });

    const frame = await app.inject({
      method: "POST",
      url: `/api/photos/${v.photoId}/frame`,
      payload: { atSeconds: 1 },
      cookies: { [cookieName]: TOKEN },
    });
    expect(frame.statusCode, frame.body).toBe(201);
    const f = frame.json() as { captureId: string };
    expect(await captureOf(f.captureId)).toMatchObject({ domain: "general", species_id: null });
    const taken = await db.query<{ taken_at: Date | null }>(`SELECT taken_at FROM captures_all WHERE id = $1`, [
      f.captureId,
    ]);
    expect(path.dirname((await refs(f.captureId)).jpeg)).toBe(
      await generalFolder("edit", "Adjusted", taken.rows[0].taken_at),
    );
  });

  it("joins an edited JPEG to its General RAW, and never a General export to a Wildlife RAW", async () => {
    const generalPress = press("2026:05:04 10:00:00", "4");
    const head = await post(
      "/uploads",
      { domain: "general" },
      "file",
      "IMG_0400.CR3",
      await file("ver/IMG_0400.CR3", generalPress),
      "image/x-canon-cr3",
    );
    expect(head.statusCode, head.body).toBe(201);
    const edit = await post(
      "/uploads",
      { domain: "general" },
      "file",
      "IMG_0400.jpg",
      await file("ver/IMG_0400.jpg", { ...generalPress, Software: "Adobe Lightroom 10.0 (Macintosh)" }, 140),
      "image/jpeg",
    );
    expect(edit.statusCode, edit.body).toBe(201);
    const linked = await db.query(`SELECT group_capture_id, state FROM capture_versions WHERE capture_id = $1`, [
      edit.json().captureId,
    ]);
    expect(linked.rows[0]).toEqual({ group_capture_id: head.json().captureId, state: "linked" });

    const wildPress = press("2026:05:05 10:00:00", "5");
    const wild = await post(
      "/uploads",
      { speciesId: SPECIES },
      "file",
      "IMG_0500.CR3",
      await file("ver/IMG_0500.CR3", wildPress),
      "image/x-canon-cr3",
    );
    expect(wild.statusCode, wild.body).toBe(201);
    const exported = await post(
      "/uploads",
      { domain: "general" },
      "file",
      "IMG_0500.jpg",
      await file("ver/IMG_0500.jpg", { ...wildPress, Software: "Adobe Lightroom 10.0 (Macintosh)" }, 150),
      "image/jpeg",
    );
    expect(exported.statusCode, exported.body).toBe(201);
    expect(await captureOf(exported.json().captureId)).toMatchObject({ domain: "general", species_id: null });
    const none = await db.query(`SELECT 1 FROM capture_versions WHERE capture_id = $1`, [exported.json().captureId]);
    expect(none.rowCount).toBe(0);
  });
  it("takes a loose RAW filed under a species onto a General photo and files it by General's rules", async () => {
    const taken = "2026:05:06 10:00:00";
    const loose = await post(
      "/uploads/raw",
      { speciesId: SPECIES, allowUnmatchedFallback: "1" },
      "files",
      "IMG_0600.CR3",
      await file("loose/IMG_0600.CR3", press(taken, "6")),
      "image/x-canon-cr3",
    );
    expect(loose.statusCode, loose.body).toBe(201);
    expect(loose.json().results[0]).toMatchObject({ filed: true });
    const raw = await db.query<{ id: string; ref: string }>(
      `SELECT id, ref FROM originals WHERE user_id = $1 AND capture_id IS NULL AND ref LIKE '%IMG_0600%'`,
      [USER],
    );
    expect(raw.rows[0].ref).toContain("Mode Kingfisher");

    const jpg = await post(
      "/uploads",
      { domain: "general" },
      "file",
      "IMG_0600.jpg",
      await file("loose/IMG_0600.jpg", press(taken, "6"), 130),
      "image/jpeg",
    );
    expect(jpg.statusCode, jpg.body).toBe(201);
    const { captureId } = jpg.json();
    expect(await captureOf(captureId)).toMatchObject({ domain: "general", species_id: null });
    const { processFilingQueue } = await import("./filingQueue.js");
    await processFilingQueue();
    const filed = await refs(captureId);
    expect(filed.raw).toBe(
      path.join(await generalFolder("raw", "RAW", new Date("2026-05-06T10:00:00Z")), "IMG_0600.cr3"),
    );
    expect(readFileSync(filed.raw).length).toBeGreaterThan(0);
    expect(raw.rows[0].ref).not.toBe(filed.raw);
  });

  it("files a General upload onto a chosen drive and into a trip's folder by General's layout", async () => {
    const drive = path.join(dir, "Card Drive");
    mkdirSync(drive, { recursive: true });
    await db.query(
      `INSERT INTO storage_volumes (id, kind, label, root_path, last_known_mount_path) VALUES ($1, 'root', 'Card Drive', $2, $2)`,
      [DRIVE, drive],
    );
    const onDrive = await post(
      "/uploads",
      { domain: "general", volumeId: DRIVE },
      "file",
      "IMG_0700.jpg",
      await file("drive/IMG_0700.jpg", press("2026:05:07 10:00:00", "7")),
      "image/jpeg",
    );
    expect(onDrive.statusCode, onDrive.body).toBe(201);
    const d = await db.query<{ ref: string; volume_id: string; volume_relative_path: string }>(
      `SELECT ref, volume_id, volume_relative_path FROM originals WHERE capture_id = $1`,
      [onDrive.json().captureId],
    );
    expect(d.rows[0]).toEqual({
      ref: path.join(drive, "Lifer Originals", "General", "2026", "2026-05-07", "Adjusted", "IMG_0700.jpg"),
      volume_id: DRIVE,
      volume_relative_path:
        "/" + path.join("Lifer Originals", "General", "2026", "2026-05-07", "Adjusted", "IMG_0700.jpg"),
    });

    const tripFolder = path.join(dir, "Trips", "Lake Week");
    const trip = await db.query<{ id: string }>(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder, start_date, end_date)
       VALUES ($1, 'Lake Week', $2, $2, '2026-05-08', '2026-05-10') RETURNING id`,
      [USER, tripFolder],
    );
    const tripId = trip.rows[0].id;
    const jpg = await post(
      "/uploads",
      { domain: "general", tripId },
      "file",
      "IMG_0800.jpg",
      await file("trip/IMG_0800.jpg", press("2026:05:08 10:00:00", "8")),
      "image/jpeg",
    );
    expect(jpg.statusCode, jpg.body).toBe(201);
    const rawOnly = await post(
      "/uploads",
      { domain: "general", tripId },
      "file",
      "IMG_0801.CR3",
      await file("trip/IMG_0801.CR3", press("2026:05:09 10:00:00", "9")),
      "image/x-canon-cr3",
    );
    expect(rawOnly.statusCode, rawOnly.body).toBe(201);
    for (const [res, kind] of [
      [jpg, "jpeg"],
      [rawOnly, "raw"],
    ] as const) {
      const { captureId } = res.json();
      expect(await captureOf(captureId)).toMatchObject({ domain: "general", species_id: null });
      const ref = (await refs(captureId))[kind];
      expect(ref.startsWith(tripFolder + path.sep), ref).toBe(true);
      expect(ref).not.toContain("Kingfisher");
    }
    expect(path.relative(tripFolder, (await refs(jpg.json().captureId)).jpeg)).toBe(
      path.join("Adjusted", "IMG_0800.jpg"),
    );
    expect(path.relative(tripFolder, (await refs(rawOnly.json().captureId)).raw)).toBe(
      path.join("RAW", "IMG_0801.cr3"),
    );
  });
});
