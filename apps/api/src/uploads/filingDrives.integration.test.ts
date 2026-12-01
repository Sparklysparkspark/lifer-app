// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database:
//   TEST_DATABASE_URL=postgres://lifer:lifer@127.0.0.1:5432/lifer_test npx vitest run filingDrives
// Filing rules with several drives: filling one then the next, copying to every one, holding files
// for a drive that isn't connected and moving them once it is, and Reorganize between drives.
// Drives are library roots on temp folders; renaming a folder unplugs it.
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
const USER = "eeeeeeee-0000-4000-8000-000000000861";
const OWL = "eeeeeeee-0000-4000-8000-000000000862";
const DRIVE_A = "eeeeeeee-0000-4000-8000-000000000863";
const DRIVE_B = "eeeeeeee-0000-4000-8000-000000000864";

describe.skipIf(!url)("filing onto several drives", () => {
  let db: pg.Pool;
  let dir: string;
  let lib: string;
  let a: string;
  let b: string;
  let captureId: string;

  const rule = (extra: Record<string, unknown>) => ({
    layout: ["species"],
    topFolder: "RAW",
    subfolder: false,
    volumeIds: [],
    multiDrive: "fill",
    keepFreeGb: 0,
    folder: null,
    ...extra,
  });
  const setRules = (rules: Record<string, unknown>) =>
    db.query(`UPDATE users SET filing_rules = $2 WHERE id = $1`, [
      USER,
      JSON.stringify({ edit: rule({ topFolder: null, subfolder: true }), ...rules }),
    ]);
  const unplug = (p: string) => renameSync(p, `${p}-off`);
  const plugIn = (p: string) => renameSync(`${p}-off`, p);
  const settings = async () => (await import("../lib/userFileSettings.js")).getUserFileSettings(USER);

  async function rawAt(file: string, bytes = `raw ${path.basename(file)}`) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    return { file, bytes };
  }

  async function addRaw(file: string, transfers: unknown[] = [], volume?: { id: string; mount: string }) {
    const { insertOriginal } = await import("./captureRows.js");
    const { pool } = await import("@lifer/core/db.js");
    return insertOriginal(pool, {
      userId: USER,
      captureId,
      kind: "raw",
      ref: file,
      managed: true,
      contentHash: `h-${path.basename(file)}`,
      fileSize: 1,
      volumeId: volume?.id ?? null,
      volumeRelativePath: volume ? file.slice(volume.mount.length) : null,
      transfers: transfers as never,
    });
  }

  const original = async (id: string) =>
    (
      await db.query<{ ref: string; volume_id: string | null; volume_relative_path: string | null }>(
        `SELECT ref, volume_id, volume_relative_path FROM originals WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const queued = async () =>
    (
      await db.query<{ volume_id: string | null; action: string; last_error: string | null }>(
        `SELECT volume_id, action, last_error FROM filing_queue WHERE user_id = $1 ORDER BY created_at`,
        [USER],
      )
    ).rows;

  async function cleanup() {
    await db.query(`DELETE FROM filing_queue WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM storage_volumes WHERE id = ANY($1::uuid[])`, [[DRIVE_A, DRIVE_B]]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [OWL]);
  }

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-filing-drives-")));
    lib = path.join(dir, "lib");
    a = path.join(dir, "External SSD");
    b = path.join(dir, "Backup");
    for (const d of [lib, a, b]) mkdirSync(d, { recursive: true });
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = lib;
    process.env.APP_DATA_DIR = path.join(dir, "app");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'filing-drives@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 915861, 'Strix filingensis', 'Filing Owl', 'aves')`,
      [OWL],
    );
    await db.query(
      `INSERT INTO storage_volumes (id, kind, label, root_path, last_known_mount_path)
       VALUES ($1, 'root', 'External SSD', $2, $2), ($3, 'root', 'Backup', $4, $4)`,
      [DRIVE_A, a, DRIVE_B, b],
    );
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at)
       VALUES ($1, $2, 'filing-drives', '2024-06-01T12:00:00Z') RETURNING id`,
      [USER, OWL],
    );
    captureId = c.rows[0].id;
  });

  beforeEach(async () => {
    await db.query(`DELETE FROM filing_queue WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    for (const d of [a, b]) if (existsSync(`${d}-off`)) plugIn(d);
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

  it("fills one drive, then the next once it's down to the free space kept", async () => {
    const { filingTarget } = await import("./managedFolders.js");
    await setRules({ raw: rule({ volumeIds: [DRIVE_A, DRIVE_B] }) });
    expect(await filingTarget(USER, "raw", { bytes: 1000 }, await settings())).toMatchObject({
      base: path.join(a, "Lifer Originals"),
      volume: { volumeId: DRIVE_A },
      transfers: [],
    });
    // No drive keeps 90,000 GB free, so the first is full and so is the second.
    await setRules({ raw: rule({ volumeIds: [DRIVE_A, DRIVE_B], keepFreeGb: 90_000 }) });
    await expect(filingTarget(USER, "raw", { bytes: 1000 }, await settings())).rejects.toThrow(
      /^External SSD, Backup are full for RAWs/,
    );
    // The first one unplugged: the second takes the file.
    await setRules({ raw: rule({ volumeIds: [DRIVE_A, DRIVE_B] }) });
    unplug(a);
    expect((await filingTarget(USER, "raw", { bytes: 1000 }, await settings())).volume?.volumeId).toBe(DRIVE_B);
  });

  it("copies to every drive: one keeps the file, the rest are owed a copy", async () => {
    const { filingTarget } = await import("./managedFolders.js");
    await setRules({ raw: rule({ volumeIds: [DRIVE_A, DRIVE_B], multiDrive: "mirror" }) });
    expect(await filingTarget(USER, "raw", {}, await settings())).toMatchObject({
      volume: { volumeId: DRIVE_A },
      transfers: [{ action: "copy", volumeId: DRIVE_B, folder: null, kind: "raw" }],
    });
    unplug(a);
    unplug(b);
    const held = await filingTarget(USER, "raw", {}, await settings());
    expect(held.transfers).toEqual([
      { action: "move", volumeId: DRIVE_A, folder: null, kind: "raw" },
      { action: "copy", volumeId: DRIVE_B, folder: null, kind: "raw" },
    ]);
  });

  it("holds a missing drive's files and moves them, verified, once it's connected", async () => {
    const { filingTarget, HOLD_DIR, moveManagedOriginalToSpeciesFolder } = await import("./managedFolders.js");
    const { processFilingQueue } = await import("./filingQueue.js");
    await setRules({ raw: rule({ volumeIds: [DRIVE_A] }) });
    unplug(a);
    const target = await filingTarget(USER, "raw", { bytes: 10 }, await settings());
    expect(target.base).toBe(path.join(HOLD_DIR, "raw"));
    const { file, bytes } = await rawAt(path.join(target.base, "IMG_1.CR3"));
    const id = await addRaw(file, target.transfers);
    expect(await queued()).toMatchObject([{ volume_id: DRIVE_A, action: "move" }]);

    // Still unplugged: nothing moves, and a species change leaves a held file alone.
    await processFilingQueue();
    expect((await original(id)).ref).toBe(file);
    expect(await moveManagedOriginalToSpeciesFolder(USER, id, OWL)).toBeNull();

    // Connected, but the folder can't be made (pulled mid-copy looks the same): it keeps waiting.
    plugIn(a);
    writeFileSync(path.join(a, "Lifer Originals"), "not a folder");
    await processFilingQueue();
    expect((await original(id)).ref).toBe(file);
    expect(readFileSync(file, "utf8")).toBe(bytes);
    expect((await queued())[0].last_error).toBeTruthy();

    rmSync(path.join(a, "Lifer Originals"));
    await processFilingQueue();
    const dest = path.join(a, "Lifer Originals", "RAW", "Filing Owl", "IMG_1.CR3");
    expect(await original(id)).toEqual({ ref: dest, volume_id: DRIVE_A, volume_relative_path: dest.slice(a.length) });
    expect(readFileSync(dest, "utf8")).toBe(bytes);
    expect(existsSync(file)).toBe(false);
    expect(await queued()).toEqual([]);
  });

  it("adopts a copy an interrupted move already made instead of copying again", async () => {
    const { HOLD_DIR } = await import("./managedFolders.js");
    const { processFilingQueue } = await import("./filingQueue.js");
    await setRules({ raw: rule({ volumeIds: [DRIVE_A] }) });
    const { file, bytes } = await rawAt(path.join(HOLD_DIR, "raw", "IMG_2.CR3"));
    const dest = path.join(a, "Lifer Originals", "RAW", "Filing Owl", "IMG_2.CR3");
    await rawAt(dest, bytes);
    const id = await addRaw(file, [{ action: "move", volumeId: DRIVE_A, folder: null, kind: "raw" }]);
    await processFilingQueue();
    expect((await original(id)).ref).toBe(dest);
    expect(existsSync(path.join(path.dirname(dest), "IMG_2-2.CR3"))).toBe(false);
    expect(existsSync(file)).toBe(false);
  });

  it("makes the copies a copy-to-every-drive rule owes, keeping the original where it is", async () => {
    const { processFilingQueue } = await import("./filingQueue.js");
    await setRules({ raw: rule({ volumeIds: [DRIVE_A, DRIVE_B], multiDrive: "mirror" }) });
    const { file, bytes } = await rawAt(path.join(a, "Lifer Originals", "RAW", "Filing Owl", "IMG_3.CR3"));
    const id = await addRaw(file, [{ action: "copy", volumeId: DRIVE_B, folder: null, kind: "raw" }], {
      id: DRIVE_A,
      mount: a,
    });
    await processFilingQueue();
    const copy = path.join(b, "Lifer Originals", "RAW", "Filing Owl", "IMG_3.CR3");
    expect(readFileSync(copy, "utf8")).toBe(bytes);
    expect((await original(id)).ref).toBe(file);
    const copies = await db.query(
      `SELECT volume_id, volume_relative_path FROM original_copies WHERE original_id = $1`,
      [id],
    );
    expect(copies.rows).toEqual([{ volume_id: DRIVE_B, volume_relative_path: copy.slice(b.length) }]);
    // Owed once: queuing it again adds nothing.
    const { queueTransfers } = await import("./filingQueue.js");
    const { pool } = await import("@lifer/core/db.js");
    await queueTransfers(pool, USER, id, [{ action: "copy", volumeId: DRIVE_B, folder: null, kind: "raw" }]);
    expect(await queued()).toEqual([]);
  });

  it("stands another drive in for a missing one while it's missing", async () => {
    const { filingTarget, substituteDrive } = await import("./managedFolders.js");
    await setRules({ raw: rule({ volumeIds: [DRIVE_A] }) });
    unplug(a);
    await substituteDrive(USER, DRIVE_A, DRIVE_B);
    try {
      expect((await filingTarget(USER, "raw", {}, await settings())).volume?.volumeId).toBe(DRIVE_B);
      plugIn(a);
      expect((await filingTarget(USER, "raw", {}, await settings())).volume?.volumeId).toBe(DRIVE_A);
    } finally {
      await substituteDrive(USER, DRIVE_A, null);
    }
  });

  it("Reorganize moves files onto the rule's drive and back, and queues a missing drive's", async () => {
    const { runReorganize, reorganizePreview, REORGANIZE_IDLE_COUNTS } = await import("./reorganizeOriginals.js");
    const run = async () => {
      const counts = { ...REORGANIZE_IDLE_COUNTS };
      const ctx = { signal: new AbortController().signal, update: () => {}, throwIfCancelled: () => {} };
      return runReorganize(ctx as never, USER, counts);
    };
    const { file, bytes } = await rawAt(path.join(lib, "Filing Owl", "RAW", "IMG_4.CR3"));
    const id = await addRaw(file);

    await setRules({ raw: rule({ volumeIds: [DRIVE_A] }) });
    expect(await reorganizePreview(USER)).toEqual([{ kind: "raw", to: "External SSD", count: 1, waiting: false }]);
    expect(await run()).toMatchObject({ moved: 1, failed: 0 });
    const onDrive = path.join(a, "Lifer Originals", "RAW", "Filing Owl", "IMG_4.CR3");
    expect(await original(id)).toEqual({
      ref: onDrive,
      volume_id: DRIVE_A,
      volume_relative_path: onDrive.slice(a.length),
    });
    expect(readFileSync(onDrive, "utf8")).toBe(bytes);
    expect(existsSync(file)).toBe(false);

    // The rule changed back: Reorganize puts it back in the library.
    await setRules({});
    expect(await reorganizePreview(USER)).toEqual([{ kind: "raw", to: null, count: 1, waiting: false }]);
    expect(await run()).toMatchObject({ moved: 1, failed: 0 });
    expect(await original(id)).toEqual({ ref: file, volume_id: null, volume_relative_path: null });
    expect(readFileSync(file, "utf8")).toBe(bytes);

    // Its drive unplugged: the move waits for it and the file stays.
    await setRules({ raw: rule({ volumeIds: [DRIVE_B] }) });
    unplug(b);
    expect(await reorganizePreview(USER)).toEqual([{ kind: "raw", to: "Backup", count: 1, waiting: true }]);
    expect(await run()).toMatchObject({ moved: 0, waiting: 1 });
    expect((await original(id)).ref).toBe(file);
    expect(await queued()).toMatchObject([{ volume_id: DRIVE_B, action: "move" }]);
  });

  it("moves a copy with its file, sidecar too, waiting while the copy's drive is unplugged", async () => {
    const { runReorganize, REORGANIZE_IDLE_COUNTS } = await import("./reorganizeOriginals.js");
    const { processFilingQueue } = await import("./filingQueue.js");
    const run = () =>
      runReorganize(
        { signal: new AbortController().signal, update: () => {}, throwIfCancelled: () => {} } as never,
        USER,
        { ...REORGANIZE_IDLE_COUNTS },
      );
    await setRules({ raw: rule({ volumeIds: [DRIVE_A, DRIVE_B], multiDrive: "mirror" }) });
    const { file, bytes } = await rawAt(path.join(a, "Lifer Originals", "RAW", "Filing Owl", "IMG_6.CR3"));
    writeFileSync(file.replace(/\.CR3$/, ".xmp"), "<x:xmpmeta/>");
    const id = await addRaw(file, [{ action: "copy", volumeId: DRIVE_B, folder: null, kind: "raw" }], {
      id: DRIVE_A,
      mount: a,
    });
    await processFilingQueue();
    const copy = path.join(b, "Lifer Originals", "RAW", "Filing Owl", "IMG_6.CR3");
    expect(readFileSync(copy, "utf8")).toBe(bytes);
    expect(existsSync(copy.replace(/\.CR3$/, ".xmp"))).toBe(true);

    // The rule's top folder changes: the file moves now, its copy once its drive is back.
    await setRules({ raw: rule({ volumeIds: [DRIVE_A, DRIVE_B], multiDrive: "mirror", topFolder: "Originals" }) });
    unplug(b);
    expect(await run()).toMatchObject({ moved: 1, failed: 0 });
    const moved = path.join(a, "Lifer Originals", "Originals", "Filing Owl", "IMG_6.CR3");
    expect((await original(id)).ref).toBe(moved);
    expect(await queued()).toMatchObject([{ volume_id: DRIVE_B, action: "copy" }]);
    await processFilingQueue();
    expect(await queued()).toHaveLength(1);

    plugIn(b);
    await processFilingQueue();
    const movedCopy = path.join(b, "Lifer Originals", "Originals", "Filing Owl", "IMG_6.CR3");
    expect(readFileSync(movedCopy, "utf8")).toBe(bytes);
    expect(existsSync(movedCopy.replace(/\.CR3$/, ".xmp"))).toBe(true);
    expect(existsSync(copy)).toBe(false);
    expect(existsSync(copy.replace(/\.CR3$/, ".xmp"))).toBe(false);
    const rows = await db.query(`SELECT volume_relative_path FROM original_copies WHERE original_id = $1`, [id]);
    expect(rows.rows).toEqual([{ volume_relative_path: movedCopy.slice(b.length) }]);
    expect(await queued()).toEqual([]);
  });

  it("removes a purged file's copies once their drive is connected, never one that changed", async () => {
    const { copiesOf, queueCopyRemovals, processFilingQueue } = await import("./filingQueue.js");
    const { hashFile } = await import("@lifer/core/lib/verifiedCopy.js");
    const { pool } = await import("@lifer/core/db.js");
    const { file } = await rawAt(path.join(a, "Lifer Originals", "RAW", "Filing Owl", "IMG_7.CR3"));
    const id = await addRaw(file, [], { id: DRIVE_A, mount: a });
    const onB = (await rawAt(path.join(b, "Lifer Originals", "RAW", "Filing Owl", "IMG_7.CR3"))).file;
    writeFileSync(onB.replace(/\.CR3$/, ".xmp"), "<x:xmpmeta/>");
    await db.query(
      `INSERT INTO original_copies (original_id, volume_id, volume_relative_path, content_hash) VALUES ($1, $2, $3, $4)`,
      [id, DRIVE_B, onB.slice(b.length), await hashFile(onB)],
    );
    const copies = await copiesOf(pool, [id]);
    await db.query(`DELETE FROM originals WHERE id = $1`, [id]);

    unplug(b);
    await queueCopyRemovals(pool, copies, false);
    await processFilingQueue();
    plugIn(b);
    expect(existsSync(onB)).toBe(true);
    await processFilingQueue();
    expect(existsSync(onB)).toBe(false);
    expect(existsSync(onB.replace(/\.CR3$/, ".xmp"))).toBe(false);
    expect((await db.query(`SELECT 1 FROM copy_removals WHERE user_id = $1`, [USER])).rows).toEqual([]);

    // Changed since Lifer copied it: not Lifer's copy any more, so it stays.
    writeFileSync(onB, "edited elsewhere");
    await queueCopyRemovals(pool, copies, false);
    await processFilingQueue();
    expect(readFileSync(onB, "utf8")).toBe("edited elsewhere");
  });

  it("previews exactly what a run moves: folder to folder, and camera JPEGs by their tags", async () => {
    const { reorganizePreview } = await import("./reorganizeOriginals.js");
    const { insertOriginal } = await import("./captureRows.js");
    const { pool } = await import("@lifer/core/db.js");
    const sharp = (await import("sharp")).default;
    const other = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint) VALUES ($1, $2, 'filing-drives-2') RETURNING id`,
        [USER, OWL],
      )
    ).rows[0].id;
    const jpeg = async (name: string, cameraOriginal: boolean | null, capture = captureId) => {
      const ref = path.join(lib, "Filing Owl", "Adjusted", name);
      mkdirSync(path.dirname(ref), { recursive: true });
      await sharp({ create: { width: 4, height: 4, channels: 3, background: "#808080" } })
        .jpeg()
        .toFile(ref);
      return insertOriginal(pool, {
        userId: USER,
        captureId: capture,
        kind: "jpeg",
        ref,
        managed: true,
        contentHash: `h-${name}`,
        fileSize: 1,
        cameraOriginal,
      });
    };
    // Both shot beside a RAW: one an editor made (known at import), one whose tags aren't read yet.
    await addRaw((await rawAt(path.join(lib, "Filing Owl", "RAW", "IMG_8.CR3"))).file);
    const unread = await jpeg("IMG_8.jpg", null);
    const { insertOriginal: addOriginal } = await import("./captureRows.js");
    await addOriginal(pool, {
      userId: USER,
      captureId: other,
      kind: "raw",
      ref: (await rawAt(path.join(lib, "Filing Owl", "RAW", "IMG_9.CR3"))).file,
      managed: true,
      contentHash: "h-IMG_9",
      fileSize: 1,
    });
    const edit = await jpeg("IMG_9.jpg", false, other);
    const pictures = path.join(dir, "Pictures");
    mkdirSync(pictures, { recursive: true });
    await setRules({
      edit: rule({ topFolder: null, subfolder: true, folder: pictures }),
      cameraJpeg: rule({ volumeIds: [DRIVE_A] }),
    });
    expect(await reorganizePreview(USER)).toEqual(
      expect.arrayContaining([
        { kind: "edit", to: "Pictures", count: 1, waiting: false },
        { kind: "cameraJpeg", to: "External SSD", count: 1, waiting: false },
        { kind: "raw", to: "Pictures", count: 2, waiting: false },
      ]),
    );
    // The tags were read once and kept.
    const kept = await db.query(`SELECT id, camera_original FROM originals WHERE id = ANY($1::uuid[])`, [
      [edit, unread],
    ]);
    expect(Object.fromEntries(kept.rows.map((r) => [r.id, r.camera_original]))).toEqual({
      [edit]: false,
      [unread]: true,
    });
    // And a run moves just those.
    const { runReorganize, REORGANIZE_IDLE_COUNTS } = await import("./reorganizeOriginals.js");
    const ctx = { signal: new AbortController().signal, update: () => {}, throwIfCancelled: () => {} };
    expect(await runReorganize(ctx as never, USER, { ...REORGANIZE_IDLE_COUNTS })).toMatchObject({
      moved: 4,
      failed: 0,
    });
    expect(await reorganizePreview(USER)).toEqual([]);
    await db.query(`DELETE FROM originals WHERE capture_id = $1`, [other]);
    await db.query(`DELETE FROM captures_all WHERE id = $1`, [other]);
  });
});
