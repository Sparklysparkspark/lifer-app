// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Filing a General photo by General's rules: each preset's branches, a rule on a drive, a held
// file, a trip that becomes an event, and Reorganize limited to one mode.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000871";
const OWL = "eeeeeeee-0000-4000-8000-000000000872";
const DRIVE = "eeeeeeee-0000-4000-8000-000000000873";

describe.skipIf(!url)("filing per mode", () => {
  let db: pg.Pool;
  let dir: string;
  let lib: string;
  let drive: string;
  let tripId: string;

  const setGeneral = (rules: unknown) =>
    db.query(`UPDATE users SET mode_filing_rules = jsonb_build_object('general', $2::jsonb) WHERE id = $1`, [
      USER,
      JSON.stringify(rules),
    ]);
  const general = async () => (await import("../lib/userFileSettings.js")).getUserFileSettings(USER, "general");
  const preset = async (id: string) =>
    (await import("@lifer/shared")).MODE_FILING_PRESETS.general!.find((p) => p.id === id)!.rules;

  async function capture(mode: "general" | "wildlife", trip: string | null, takenAt: string | null = "2026-03-14") {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, domain, species_id, fingerprint, taken_at, trip_id, location_label)
       VALUES ($1, $2, $3, gen_random_uuid()::text, $4, $5, 'Nairobi') RETURNING id`,
      [USER, mode, mode === "wildlife" ? OWL : null, takenAt && `${takenAt}T12:00:00Z`, trip],
    );
    return c.rows[0].id;
  }
  async function original(captureId: string, file: string, kind = "jpeg", managed = true, transfers: unknown[] = []) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `bytes ${path.basename(file)}`);
    const { insertOriginal } = await import("./captureRows.js");
    const { pool } = await import("@lifer/core/db.js");
    return insertOriginal(pool, {
      userId: USER,
      captureId,
      kind: kind as "jpeg",
      ref: file,
      managed,
      contentHash: `h-${path.basename(file)}`,
      fileSize: 1,
      transfers: transfers as never,
    });
  }
  const refOf = async (id: string) =>
    (await db.query<{ ref: string }>(`SELECT ref FROM originals WHERE id = $1`, [id])).rows[0].ref;

  async function cleanup() {
    await db.query(`DELETE FROM filing_queue WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM trips WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM storage_volumes WHERE id = $1`, [DRIVE]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [OWL]);
  }

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-mode-filing-")));
    lib = path.join(dir, "lib");
    drive = path.join(dir, "Archive Drive");
    for (const d of [lib, drive]) mkdirSync(d, { recursive: true });
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = lib;
    process.env.APP_DATA_DIR = path.join(dir, "app");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'mode-filing@test', 'x', '{wildlife,general}')`,
      [USER],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 915871, 'Strix modalis', 'Mode Owl', 'aves')`,
      [OWL],
    );
    await db.query(
      `INSERT INTO storage_volumes (id, kind, label, root_path, last_known_mount_path) VALUES ($1, 'root', 'Archive Drive', $2, $2)`,
      [DRIVE, drive],
    );
    const t = await db.query<{ id: string }>(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind)
       VALUES ($1, 'Kenya', $2, $2, 'trip') RETURNING id`,
      [USER, path.join(dir, "Kenya trip folder")],
    );
    tripId = t.rows[0].id;
  });

  beforeEach(async () => {
    await db.query(`DELETE FROM filing_queue WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE trips SET kind = 'trip', name = 'Kenya' WHERE id = $1`, [tripId]);
    await db.query(`UPDATE users SET mode_filing_rules = '{}' WHERE id = $1`, [USER]);
    if (existsSync(`${drive}-off`)) renameSync(`${drive}-off`, drive);
  });

  afterAll(async () => {
    if (!db) return;
    await cleanup();
    await db.end();
    const { closeExiftool } = await import("./exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("files a General JPEG, RAW and video by each preset: event, trip, loose and undated photos", async () => {
    const { filingFolder } = await import("./managedFolders.js");
    const event = await db.query<{ id: string }>(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind)
       VALUES ($1, 'Christmas', $2, $2, 'event') RETURNING id`,
      [USER, path.join(dir, "Christmas folder")],
    );
    const at = async (sub: "Adjusted" | "RAW" | "Video", trip: string | null, day: string | null) =>
      path.relative(
        lib,
        await filingFolder(USER, { mode: "general" }, lib, {
          subfolder: sub,
          takenAt: day ? new Date(`${day}T12:00:00`) : null,
          wallClock: day ? `${day}T12:00:00` : null,
          locationLabel: "Nairobi",
          tripId: trip,
        }),
      );
    const cases = (e: string) => [
      at("Adjusted", e, "2026-12-25"),
      at("RAW", tripId, "2026-03-14"),
      at("Video", null, "2026-03-14"),
      at("Adjusted", null, null),
    ];
    // Until the user picks, "By year and date" applies.
    expect(await Promise.all(cases(event.rows[0].id))).toEqual([
      path.join("General", "2026", "2026-12-25 Christmas", "Adjusted"),
      path.join("General", "2026", "2026-03-14 Kenya", "RAW"),
      path.join("General", "2026", "2026-03-14 Nairobi", "Video"),
      path.join("General", "Undated", "Undated Nairobi", "Adjusted"),
    ]);
    await setGeneral(await preset("date"));
    expect(await Promise.all(cases(event.rows[0].id))).toEqual([
      path.join("2026", "2026-12-25", "Adjusted"),
      path.join("2026", "2026-03-14", "RAW"),
      path.join("2026", "2026-03-14", "Video"),
      path.join("Undated", "Undated", "Adjusted"),
    ]);
    await setGeneral(await preset("eventsAndTrips"));
    expect(await Promise.all(cases(event.rows[0].id))).toEqual([
      path.join("Events", "Christmas 2026", "Adjusted"),
      path.join("Trips", "Kenya 2026", "RAW"),
      path.join("By year", "2026 Miscellaneous", "Mar 2026", "Video"),
      path.join("By year", "Undated Miscellaneous", "Undated", "Adjusted"),
    ]);
    await db.query(`DELETE FROM trips WHERE id = $1`, [event.rows[0].id]);
  });

  it("files a General rule onto its own drive, holds it while unplugged, and moves it in by General's layout", async () => {
    const { filingTarget, HOLD_DIR } = await import("./managedFolders.js");
    const { processFilingQueue } = await import("./filingQueue.js");
    const rules = await preset("date");
    await setGeneral({ ...rules, raw: { ...rules.edit, volumeIds: [DRIVE], subfolder: false, keepFreeGb: 0 } });
    expect((await filingTarget(USER, "raw", {}, await general())).volume?.volumeId).toBe(DRIVE);
    // Wildlife's rules are untouched: its RAWs still go to the library.
    expect((await filingTarget(USER, "raw", {})).base).toBe(lib);

    renameSync(drive, `${drive}-off`);
    const target = await filingTarget(USER, "raw", { bytes: 10 }, await general());
    expect(target.base).toBe(path.join(HOLD_DIR, "raw"));
    const id = await original(
      await capture("general", null),
      path.join(target.base, "IMG_7.CR3"),
      "raw",
      true,
      target.transfers,
    );
    renameSync(`${drive}-off`, drive);
    await processFilingQueue();
    expect(await refOf(id)).toBe(path.join(drive, "Lifer Originals", "2026", "2026-03-14", "IMG_7.CR3"));
  });

  it("re-files a trip's managed files when it becomes an event, and leaves in-place ones alone", async () => {
    const { refileCapture } = await import("./managedFolders.js");
    const { processFilingQueue } = await import("./filingQueue.js");
    await setGeneral(await preset("eventsAndTrips"));
    const c = await capture("general", tripId);
    const managedFile = path.join(lib, "Trips", "Kenya 2026", "Adjusted", "IMG_1.jpg");
    const inPlace = path.join(dir, "My Photos", "Kenya", "IMG_1.CR3");
    const jpeg = await original(c, managedFile);
    const raw = await original(c, inPlace, "raw", false);

    // Nothing changed: queued, then found already in place, and kept.
    expect(await refileCapture(USER, c)).toBe(1);
    await processFilingQueue();
    expect(await refOf(jpeg)).toBe(managedFile);
    expect(existsSync(managedFile)).toBe(true);

    await db.query(`UPDATE trips SET kind = 'event' WHERE id = $1`, [tripId]);
    expect(await refileCapture(USER, c)).toBe(1);
    await processFilingQueue();
    const moved = path.join(lib, "Events", "Kenya 2026", "Adjusted", "IMG_1.jpg");
    expect(await refOf(jpeg)).toBe(moved);
    expect(existsSync(moved)).toBe(true);
    // The emptied trip folders go; the in-place RAW never moves.
    expect(existsSync(path.join(lib, "Trips"))).toBe(false);
    expect(await refOf(raw)).toBe(inPlace);
    expect(existsSync(inPlace)).toBe(true);
  });

  it("keeps the only copy when a trip is renamed only in letter case on a disk that ignores case", async () => {
    const { refileCapture } = await import("./managedFolders.js");
    const { processFilingQueue } = await import("./filingQueue.js");
    await setGeneral(await preset("eventsAndTrips"));
    const c = await capture("general", tripId);
    const file = path.join(lib, "Trips", "Kenya 2026", "Adjusted", "IMG_c.jpg");
    const id = await original(c, file);
    await db.query(`UPDATE trips SET name = 'KENYA' WHERE id = $1`, [tripId]);
    expect(await refileCapture(USER, c)).toBe(1);
    await processFilingQueue();
    const ref = await refOf(id);
    expect(readFileSync(ref, "utf8")).toBe("bytes IMG_c.jpg");
    expect((await db.query(`SELECT 1 FROM filing_queue WHERE user_id = $1`, [USER])).rows).toEqual([]);
  });

  it("leaves a drive file alone when its rule no longer files to that drive folder", async () => {
    const { refileCapture } = await import("./managedFolders.js");
    const rules = await preset("date");
    const onDrive = { ...rules.edit, volumeIds: [DRIVE], folder: "Archive", subfolder: false, keepFreeGb: 0 };
    // The JPEG rule keeps "Archive" a root on the drive; the RAW rule has dropped the drive.
    await setGeneral({ ...rules, edit: onDrive, raw: { ...onDrive, volumeIds: [], folder: null } });
    const rel = path.join("Archive", "2026", "IMG_d.CR3");
    const id = await original(await capture("general", null), path.join(drive, rel), "raw");
    await db.query(`UPDATE originals SET volume_id = $2, volume_relative_path = $3 WHERE id = $1`, [
      id,
      DRIVE,
      `/${rel}`,
    ]);
    const c = (await db.query<{ capture_id: string }>(`SELECT capture_id FROM originals WHERE id = $1`, [id])).rows[0];
    expect(await refileCapture(USER, c.capture_id)).toBe(0);
  });

  it("drops trip and place name levels inside a trip's own folder", async () => {
    const { filingFolder } = await import("./managedFolders.js");
    const { getUserFileSettings } = await import("../lib/userFileSettings.js");
    const s = await getUserFileSettings(USER, "wildlife");
    const edit = { ...s.rules.edit!, layout: ["name:{date} {place}", "name:{trip or place}", "name:{year}"] };
    const settings = { ...s, rules: { ...s.rules, edit: { ...edit, topFolder: null, subfolder: false } } };
    const at = (allowLocation: boolean) =>
      filingFolder(
        USER,
        { mode: "wildlife", speciesId: OWL },
        lib,
        {
          subfolder: "Adjusted",
          takenAt: new Date("2026-03-14T12:00:00"),
          wallClock: "2026-03-14T12:00:00",
          locationLabel: "Nairobi",
          tripId,
          allowLocation,
        },
        settings,
      );
    expect(path.relative(lib, await at(false))).toBe("2026");
    expect(path.relative(lib, await at(true))).toContain("Nairobi");
  });

  it("Reorganize for General moves General files by General's rules and leaves Wildlife's alone", async () => {
    const { runReorganize, reorganizePreview, REORGANIZE_IDLE_COUNTS } = await import("./reorganizeOriginals.js");
    await setGeneral(await preset("date"));
    const g = await original(await capture("general", null), path.join(lib, "Loose", "IMG_g.jpg"));
    const w = await original(await capture("wildlife", null), path.join(lib, "Loose", "IMG_w.jpg"));
    // Refiling inside the library is a move too: the preview lists exactly what the run moves.
    expect(await reorganizePreview(USER, "general")).toEqual([{ kind: "edit", to: null, count: 1, waiting: false }]);
    const ctx = { signal: new AbortController().signal, update: () => {}, throwIfCancelled: () => {} };
    const result = await runReorganize(ctx as never, USER, { ...REORGANIZE_IDLE_COUNTS }, undefined, "general");
    expect(result).toMatchObject({ moved: 1, total: 1 });
    expect(await refOf(g)).toBe(path.join(lib, "2026", "2026-03-14", "Adjusted", "IMG_g.jpg"));
    expect(await refOf(w)).toBe(path.join(lib, "Loose", "IMG_w.jpg"));
    expect(await reorganizePreview(USER, "general")).toEqual([]);
  });

  it("reimport files a General photo by General's layout, and a trip's own folder still takes it straight in", async () => {
    const { fileIntoMainLibrary } = await import("./common.js");
    const { filingFolder } = await import("./managedFolders.js");
    await setGeneral(await preset("date"));
    const c = await capture("general", null);
    const file = path.join(dir, "Found", "IMG_r.jpg");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "bytes IMG_r.jpg");
    const takenAt = new Date("2026-03-14T12:00:00Z");
    const { ref } = await fileIntoMainLibrary(file, true, USER, { mode: "general", captureId: c }, "jpeg", takenAt);
    expect(ref).toBe(path.join(lib, "2026", "2026-03-14", "Adjusted", "IMG_r.jpg"));
    const trip = path.join(dir, "Kenya trip folder");
    const facts = { subfolder: "Adjusted" as const, takenAt, allowLocation: false };
    expect(await filingFolder(USER, { mode: "general", captureId: c }, trip, facts)).toBe(path.join(trip, "Adjusted"));
  });

  it("inserts a General capture with no species, and a Wildlife one as before", async () => {
    const { insertCapture } = await import("./captureRows.js");
    const { pool } = await import("@lifer/core/db.js");
    const exif = { takenAt: null, lat: null, lon: null } as never;
    const g = await insertCapture(pool, { userId: USER, speciesId: null, mode: "general", fingerprint: "mf-g", exif });
    const w = await insertCapture(pool, { userId: USER, speciesId: OWL, fingerprint: "mf-w", exif });
    const rows = await db.query<{ id: string; domain: string }>(
      `SELECT id, domain FROM captures_all WHERE id = ANY($1::uuid[])`,
      [[g, w]],
    );
    expect(Object.fromEntries(rows.rows.map((r) => [r.id, r.domain]))).toEqual({ [g]: "general", [w]: "wildlife" });
  });
});
