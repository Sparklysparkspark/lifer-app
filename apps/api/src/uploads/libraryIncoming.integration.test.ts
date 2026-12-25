// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database:
//   TEST_DATABASE_URL=postgres://lifer:lifer@localhost:5432/lifer_test npx vitest run libraryIncoming
// A library folder on another drive (a network share) on the desktop: an import keeps the photo on
// this computer and returns at once, and the filing queue moves it into the library afterwards,
// verified, recorded, and only then removed here. "Move photos into my library" waits for that.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const LAUNCH_TOKEN = "library-incoming-test-launch-token";
const SPECIES = "eeeeeeee-0000-4000-8000-00000000231a";

const fake = vi.hoisted(() => ({
  trash: "",
  corrupt: false,
  hold: "",
  /** Runs once, after a copy is verified and before the move is recorded. */
  afterCopy: null as ((from: string, to: string) => void) | null,
}));
// The library is on another drive: a file leaves the holding folder by copy, never by rename.
vi.mock("@lifer/core/lib/retryRename.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("@lifer/core/lib/retryRename.js")>();
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (fake.hold && from.startsWith(fake.hold) && !to.startsWith(fake.hold))
        throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
      return real.rename(from, to);
    },
  };
});
vi.mock("../lib/originalsWrite.js", async (importOriginal) => {
  const { renameSync: rename } = await import("node:fs");
  const { basename, join } = await import("node:path");
  return {
    ...(await importOriginal<typeof import("../lib/originalsWrite.js")>()),
    moveToSystemTrash: async (files: string[]) => {
      for (const f of files) rename(f, join(fake.trash, basename(f)));
    },
  };
});
// A copy that reads back differently, as a flaky network share might give.
vi.mock("@lifer/core/lib/verifiedCopy.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("@lifer/core/lib/verifiedCopy.js")>();
  return {
    ...real,
    copyVerified: async (from: string, to: string, options?: Parameters<typeof real.copyVerified>[2]) => {
      const out = await real.copyVerified(from, to, fake.corrupt ? { rehash: async () => "not the same" } : options);
      const hook = fake.afterCopy;
      fake.afterCopy = null;
      hook?.(from, to);
      return out;
    },
  };
});

const files = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)],
      )
    : [];

describe.skipIf(!url)("importing into a library folder on another drive", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let src: string;
  let lib: string;
  let hold: string;
  let userId: string;
  let n = 0;
  let processFilingQueue: () => Promise<void>;
  let setLibraryDriveCheck: (check: (() => Promise<boolean>) | null) => void;

  const headers = { "x-lifer-launch-token": LAUNCH_TOKEN };

  async function jpeg(name: string): Promise<string> {
    const file = path.join(src, name);
    n++;
    await sharp({ create: { width: 16, height: 12, channels: 3, background: { r: n * 9, g: 60, b: 120 } } })
      .jpeg()
      .toFile(file);
    return file;
  }

  async function importFile(file: string, fields: Record<string, string> = {}) {
    const form = new FormData();
    form.append("speciesId", SPECIES);
    form.append("mode", "store");
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append("file", new Blob([new Uint8Array(readFileSync(file))], { type: "image/jpeg" }), path.basename(file));
    const res = new Response(form);
    return app.inject({
      method: "POST",
      url: "/api/uploads",
      payload: Buffer.from(await res.arrayBuffer()),
      headers: { "content-type": res.headers.get("content-type")!, ...headers },
    });
  }

  /** Imports while the library folder is unplugged, past the queue's own first look, so nothing
   *  moves until the test plugs it back in. */
  async function importHeld(file: string, fields: Record<string, string> = {}) {
    renameSync(lib, `${lib}-off`);
    const res = await importFile(file, fields);
    await new Promise((r) => setTimeout(r, 2000));
    return res;
  }
  const plugIn = () => renameSync(`${lib}-off`, lib);

  const original = async () =>
    (
      await db.query<{ id: string; ref: string; content_hash: string }>(
        `SELECT id, ref, content_hash FROM originals WHERE user_id = $1`,
        [userId],
      )
    ).rows;
  const queue = async () =>
    (
      await db.query<{ attempts: number; retry_at: Date | null; last_error: string | null }>(
        `SELECT attempts, retry_at, last_error FROM filing_queue WHERE user_id = $1`,
        [userId],
      )
    ).rows;
  const saving = async () =>
    (await app.inject({ method: "GET", url: "/api/filing/queue", headers })).json<{ saving: number }>().saving;
  /** Where the queue files a held file: its place under the holding folder, in the library. */
  const planned = (ref: string) => path.join(lib, path.relative(path.join(hold, "edit"), ref));

  async function clearLibrary() {
    await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE user_id = $1`, [userId]);
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [userId]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [userId]);
    await db.query(`DELETE FROM photos WHERE capture_id IN (SELECT id FROM captures_all WHERE user_id = $1)`, [userId]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [userId]);
  }

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-library-incoming-")));
    src = path.join(dir, "Desktop");
    lib = path.join(dir, "NAS Photos");
    fake.trash = path.join(dir, "Trash");
    for (const d of [src, lib, fake.trash]) mkdirSync(d, { recursive: true });
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = lib;
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_LAUNCH_TOKEN = LAUNCH_TOKEN;
    process.env.LIFER_ALLOW_UNTOKENED_DESKTOP = "0";
    db = new pg.Pool({ connectionString: url });
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 923101, 'Ibis incomingus', 'Incoming Ibis', 'aves')`,
      [SPECIES],
    );
    const folders = await import("./managedFolders.js");
    hold = folders.LOCAL_HOLD_DIR;
    fake.hold = hold;
    setLibraryDriveCheck = folders.setLibraryDriveCheck;
    ({ processFilingQueue } = await import("./filingQueue.js"));
    const { uploadRoutes } = await import("./routes.js");
    const { filingQueueRoutes } = await import("./filingQueue.js");
    const { trashRoutes } = await import("../captures/trash.js");
    app = Fastify();
    await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024 } });
    await app.register(uploadRoutes, { prefix: "/api" });
    await app.register(filingQueueRoutes, { prefix: "/api" });
    await app.register(trashRoutes, { prefix: "/api" });
    await app.ready();
    await app.inject({ method: "GET", url: "/api/uploads/skipped", headers });
    userId = (await (await import("../auth/session.js")).getOrCreateLocalUser()).id;
    await db.query(`INSERT INTO import_source_folders (user_id, path, photo_count) VALUES ($1, $2, 0)`, [userId, src]);
  }, 60_000);

  beforeEach(async () => {
    fake.corrupt = false;
    fake.afterCopy = null;
    (await import("@lifer/core/lib/libraryFolder.js")).setMountParentCheck(null);
    (await import("../lib/importSpace.js")).setVolumeProbe(null);
    setLibraryDriveCheck(async () => true);
    if (existsSync(`${lib}-off`)) plugIn();
    await clearLibrary();
    rmSync(lib, { recursive: true, force: true });
    mkdirSync(lib);
  });

  afterAll(async () => {
    setLibraryDriveCheck?.(null);
    await app?.close();
    if (db) {
      await clearLibrary();
      for (const t of ["import_skipped_files", "import_source_folders", "import_source_files"])
        await db.query(`DELETE FROM ${t} WHERE user_id = $1`, [userId]);
      await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
      await db.end();
    }
    const { closeExiftool } = await import("./exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("saves the photo on this computer, waits for a missing library, then moves it in", async () => {
    const file = await jpeg("IMG_1.jpg");
    const res = await importHeld(file);
    expect(res.statusCode).toBe(201);
    const [held] = await original();
    expect(held.ref.startsWith(hold + path.sep)).toBe(true);
    expect(readFileSync(held.ref).length).toBeGreaterThan(0);
    expect(await saving()).toBe(1);

    // Still missing: it waits, untouched.
    await processFilingQueue();
    expect((await original())[0].ref).toBe(held.ref);
    expect(await queue()).toMatchObject([{ attempts: 0 }]);

    // The file as it is now: Lifer's keywords were written into it after the import.
    const bytes = readFileSync(held.ref);
    plugIn();
    await processFilingQueue();
    const [moved] = await original();
    expect(moved.ref).toBe(planned(held.ref));
    expect(readFileSync(moved.ref)).toEqual(bytes);
    expect(existsSync(held.ref)).toBe(false);
    expect(files(hold)).toEqual([]);
    expect(await queue()).toEqual([]);
    expect(await saving()).toBe(0);
  }, 60_000);

  it("keeps the local file when the copy doesn't verify, and tries again later", async () => {
    const res = await importHeld(await jpeg("IMG_2.jpg"));
    expect(res.statusCode).toBe(201);
    const [held] = await original();
    const bytes = readFileSync(held.ref);
    plugIn();
    fake.corrupt = true;
    await processFilingQueue();
    expect((await original())[0].ref).toBe(held.ref);
    expect(readFileSync(held.ref)).toEqual(bytes);
    expect(files(lib).filter((f) => !f.includes(`${path.sep}.lifer`))).toEqual([]);
    const [row] = await queue();
    expect(row.attempts).toBe(1);
    expect(row.retry_at!.getTime()).toBeGreaterThan(Date.now());
    expect(row.last_error).toBeTruthy();
    const status = (await app.inject({ method: "GET", url: "/api/filing/queue", headers })).json();
    expect(status).toMatchObject({ saving: 1, savingError: "The copy didn't match the original, so it was removed" });

    fake.corrupt = false;
    await processFilingQueue();
    expect((await original())[0].ref).toBe(planned(held.ref));
    expect(existsSync(held.ref)).toBe(false);
  }, 60_000);

  it("brings a write that lands mid-move across before the local file goes", async () => {
    await importHeld(await jpeg("IMG_8.jpg"));
    const [held] = await original();
    plugIn();
    // Keywords written to the old path after the copy was checked, as a slow metadata write might.
    const { appendFileSync, utimesSync } = await import("node:fs");
    let late: Buffer | null = null;
    fake.afterCopy = (from) => {
      appendFileSync(from, "late keywords");
      utimesSync(from, new Date(), new Date(Date.now() + 5000));
      late = readFileSync(from);
    };
    await processFilingQueue();
    const [moved] = await original();
    expect(moved.ref).toBe(planned(held.ref));
    expect(late).not.toBeNull();
    expect(readFileSync(moved.ref)).toEqual(late);
    expect(existsSync(held.ref)).toBe(false);
    expect(files(path.dirname(moved.ref))).toEqual([moved.ref]);
  }, 60_000);

  it("says why saving keeps failing when the library folder is gone", async () => {
    await importHeld(await jpeg("IMG_9.jpg"));
    const status = (await app.inject({ method: "GET", url: "/api/filing/queue", headers })).json();
    expect(status).toMatchObject({ saving: 1, savingWaits: true, savingError: null });
  }, 60_000);

  it("holds imports while a library folder it has seen is unplugged, then moves them in", async () => {
    const { writeLocalSettings } = await import("@lifer/core/localSettings.js");
    const { checkLibraryFolder, setMountParentCheck } = await import("@lifer/core/lib/libraryFolder.js");
    setLibraryDriveCheck(null);
    // The folder above the library stands in for where its drive mounted.
    setMountParentCheck((d) => d === dir);
    writeLocalSettings({ librarySeen: lib });
    const res = await importHeld(await jpeg("IMG_10.jpg"));
    expect(res.statusCode).toBe(201);
    const [held] = await original();
    expect(held.ref.startsWith(hold + path.sep)).toBe(true);
    expect((await checkLibraryFolder()).importsHeldLocally).toBe(true);
    // Nothing made an empty library folder in its place meanwhile.
    expect(existsSync(lib)).toBe(false);
    plugIn();
    expect((await checkLibraryFolder()).importsHeldLocally).toBe(false);
    await processFilingQueue();
    expect((await original())[0].ref).toBe(planned(held.ref));
  }, 60_000);

  it("holds an import while the library folder doesn't answer, then files it once it does", async () => {
    const { checkLibraryFolder, setLibraryProbe } = await import("@lifer/core/lib/libraryFolder.js");
    setLibraryDriveCheck(null);
    // The folder is there but never answers, as a hung network share.
    setLibraryProbe((d) => (d === lib ? new Promise(() => {}) : Promise.resolve(null)));
    try {
      const res = await importFile(await jpeg("IMG_31.jpg"));
      expect(res.statusCode).toBe(201);
      const [held] = await original();
      expect(held.ref.startsWith(hold + path.sep)).toBe(true);
      expect(files(lib).filter((f) => f.endsWith(".jpg"))).toEqual([]);
      await processFilingQueue();
      expect((await original())[0].ref).toBe(held.ref);
    } finally {
      setLibraryProbe(null);
    }
    await checkLibraryFolder();
    // A pass that meets the import still writing its keywords leaves the file for the next one.
    const moved = async () => (await original())[0].ref.startsWith(lib + path.sep);
    for (let pass = 0; pass < 10 && !(await moved()); pass++) await processFilingQueue();
    expect(await moved()).toBe(true);
  }, 60_000);

  it("files a held import once the folder answers, even past a pass that started before it did", async () => {
    const { checkLibraryFolder, setLibraryProbe } = await import("@lifer/core/lib/libraryFolder.js");
    const { filingQueueJob } = await import("./filingQueue.js");
    setLibraryDriveCheck(null);
    setLibraryProbe((d) => (d === lib ? new Promise(() => {}) : Promise.resolve(null)));
    try {
      await importFile(await jpeg("IMG_33.jpg"));
      expect((await original())[0].ref.startsWith(hold + path.sep)).toBe(true);
    } finally {
      setLibraryProbe(null);
    }
    // A background pass that began while the folder still wasn't answering.
    let release!: () => void;
    filingQueueJob.start(() => new Promise((r) => (release = () => r({ label: null, moved: 0, failed: 0 }))));
    await checkLibraryFolder();
    const done = processFilingQueue();
    release();
    await done;
    expect((await original())[0].ref.startsWith(lib + path.sep)).toBe(true);
  }, 60_000);

  it("moves held files into a library folder that answers, only slowly", async () => {
    const { CHECK_TIMEOUT_MS, libraryUnreachable, setLibraryProbe } = await import("@lifer/core/lib/libraryFolder.js");
    setLibraryDriveCheck(null);
    setLibraryProbe((d) =>
      d === lib ? new Promise((r) => setTimeout(() => r(null), CHECK_TIMEOUT_MS + 500)) : Promise.resolve(null),
    );
    try {
      await importFile(await jpeg("IMG_32.jpg"));
      const [held] = await original();
      expect(held.ref.startsWith(hold + path.sep)).toBe(true);
      await vi.waitFor(() => expect(libraryUnreachable()).toBe(false), { timeout: 5_000 });
      await processFilingQueue();
      expect((await original())[0].ref.startsWith(lib + path.sep)).toBe(true);
    } finally {
      setLibraryProbe(null);
    }
  }, 60_000);

  it("refuses an import while a library folder it has never seen is missing", async () => {
    const { writeLocalSettings } = await import("@lifer/core/localSettings.js");
    const { chmodSync } = await import("node:fs");
    setLibraryDriveCheck(null);
    writeLocalSettings({ librarySeen: undefined });
    const file = await jpeg("IMG_11.jpg");
    renameSync(lib, `${lib}-off`);
    // Its drive's mount point refuses new folders, as an unplugged drive's does.
    chmodSync(dir, 0o555);
    try {
      const res = await importFile(file);
      expect(res.statusCode).toBe(503);
      expect(await original()).toEqual([]);
    } finally {
      chmodSync(dir, 0o755);
    }
  }, 60_000);

  it("files into a library folder deleted from this computer's own drive as before, not held", async () => {
    const { writeLocalSettings } = await import("@lifer/core/localSettings.js");
    setLibraryDriveCheck(null);
    writeLocalSettings({ librarySeen: lib });
    const res = await importHeld(await jpeg("IMG_12.jpg"));
    expect(res.statusCode).toBe(201);
    expect((await original())[0].ref.startsWith(lib + path.sep)).toBe(true);
    expect(await queue()).toEqual([]);
    rmSync(`${lib}-off`, { recursive: true });
  }, 60_000);

  it("goes straight to a connected library when this computer is short of room", async () => {
    const { setVolumeProbe } = await import("../lib/importSpace.js");
    setVolumeProbe(async () => ({ free: 10e9, total: 1e12, dev: 1 }));
    const res = await importFile(await jpeg("IMG_13.jpg"));
    expect(res.statusCode).toBe(201);
    expect((await original())[0].ref.startsWith(lib + path.sep)).toBe(true);
    expect(await queue()).toEqual([]);
  }, 60_000);

  it("waits while a library move runs, even mid-pass", async () => {
    const { runningJobNames } = await import("../lib/job.js");
    await importHeld(await jpeg("IMG_14.jpg"));
    const [held] = await original();
    plugIn();
    runningJobNames.add("storage-move");
    try {
      await processFilingQueue();
      expect((await original())[0].ref).toBe(held.ref);
    } finally {
      runningJobNames.delete("storage-move");
    }
    await processFilingQueue();
    expect((await original())[0].ref).toBe(planned(held.ref));
  }, 60_000);

  it("files into the library's Lifer Photos folder when that turns up with its drive", async () => {
    await importHeld(await jpeg("IMG_15.jpg"));
    const [held] = await original();
    mkdirSync(path.join(`${lib}-off`, "Lifer Photos"));
    plugIn();
    await processFilingQueue();
    expect((await original())[0].ref).toBe(
      path.join(lib, "Lifer Photos", path.relative(path.join(hold, "edit"), held.ref)),
    );
  }, 60_000);

  it("keeps a write that reached the library copy over a late one on the old file", async () => {
    await importHeld(await jpeg("IMG_16.jpg"));
    const [held] = await original();
    plugIn();
    const { appendFileSync, utimesSync } = await import("node:fs");
    let mine: Buffer | null = null;
    fake.afterCopy = (from, to) => {
      for (const [file, text] of [
        [from, "old path write"],
        [to, "new path write"],
      ]) {
        appendFileSync(file, text);
        utimesSync(file, new Date(), new Date(Date.now() + 5000));
      }
      mine = readFileSync(to);
    };
    await processFilingQueue();
    const [moved] = await original();
    expect(moved.ref).toBe(planned(held.ref));
    expect(readFileSync(moved.ref)).toEqual(mine);
    // The old file stays as a spare, for the sweep.
    expect(existsSync(held.ref)).toBe(true);
  }, 60_000);

  it("sends files nobody points at on this computer to the Trash, keeping held photos' sidecars", async () => {
    const { sweepLocalHold } = await import("./filingQueue.js");
    await importHeld(await jpeg("IMG_17.jpg"));
    const [held] = await original();
    const sidecar = held.ref.replace(/\.jpg$/, ".xmp");
    const orphan = path.join(path.dirname(held.ref), "IMG_99.jpg");
    writeFileSync(sidecar, "<x/>");
    writeFileSync(orphan, "left behind");
    await sweepLocalHold(0);
    expect(existsSync(held.ref) && existsSync(sidecar)).toBe(true);
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(path.join(fake.trash, "IMG_99.jpg"))).toBe(true);
  }, 60_000);

  it("replaces its own unrecorded copy of a photo whose tags changed since, with no -2", async () => {
    await importHeld(await jpeg("IMG_18.jpg"));
    const [held] = await original();
    const dest = planned(held.ref).replace(lib, `${lib}-off`);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(held.ref));
    // Tags written to the held file after that copy: the picture itself is the same.
    const { ExifTool } = await import("exiftool-vendored");
    const tool = new ExifTool();
    await tool
      .write(held.ref, { Title: "Changed since" }, { writeArgs: ["-overwrite_original"] })
      .finally(() => tool.end());
    expect(readFileSync(dest)).not.toEqual(readFileSync(held.ref));
    plugIn();
    await processFilingQueue();
    const [moved] = await original();
    expect(moved.ref).toBe(planned(held.ref));
    expect(files(path.dirname(moved.ref))).toEqual([moved.ref]);
  }, 60_000);

  it("recovers a move cut short, with neither a second copy nor a lost one", async () => {
    // Cut short mid-copy: a partial file beside the destination.
    await importHeld(await jpeg("IMG_3.jpg"));
    const [a] = await original();
    mkdirSync(path.dirname(planned(a.ref).replace(lib, `${lib}-off`)), { recursive: true });
    writeFileSync(`${planned(a.ref).replace(lib, `${lib}-off`)}.lifer-partial`, "half a photo");
    plugIn();
    await processFilingQueue();
    expect((await original())[0].ref).toBe(planned(a.ref));
    expect(files(path.dirname(planned(a.ref)))).toEqual([planned(a.ref)]);

    // Cut short after copying, before recording: the finished copy is adopted.
    await clearLibrary();
    rmSync(path.dirname(planned(a.ref)), { recursive: true });
    await importHeld(await jpeg("IMG_4.jpg"));
    const [b] = await original();
    const dest = planned(b.ref).replace(lib, `${lib}-off`);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(b.ref));
    plugIn();
    await processFilingQueue();
    expect((await original())[0].ref).toBe(planned(b.ref));
    expect(files(path.dirname(planned(b.ref)))).toEqual([planned(b.ref)]);
    expect(existsSync(b.ref)).toBe(false);
  }, 60_000);

  it("purges a capture still on its way, local file and all, and the queue lets it go", async () => {
    await importHeld(await jpeg("IMG_5.jpg"));
    const [held] = await original();
    plugIn();
    await db.query(`UPDATE captures_all SET deleted_at = now() WHERE user_id = $1`, [userId]);
    const res = await app.inject({ method: "POST", url: "/api/trash/empty", headers, payload: {} });
    expect(res.json()).toEqual({ purged: 1 });
    expect(existsSync(held.ref)).toBe(false);
    expect(await queue()).toEqual([]);
    await processFilingQueue();
    expect(files(lib).filter((f) => f.endsWith(".jpg"))).toEqual([]);
  }, 60_000);

  it("keeps a held original's Trash trip for later when its folder is away, as with a card taken out", async () => {
    mkdirSync(path.join(src, "card"));
    const file = await jpeg("card/IMG_19.jpg");
    await importHeld(file, { moveSourcePath: file });
    renameSync(path.join(src, "card"), path.join(src, "card-out"));
    plugIn();
    await processFilingQueue();
    expect((await db.query(`SELECT 1 FROM deferred_source_trash WHERE user_id = $1`, [userId])).rows).toHaveLength(1);
    renameSync(path.join(src, "card-out"), path.join(src, "card"));
    await processFilingQueue();
    expect(existsSync(file)).toBe(false);
    expect((await db.query(`SELECT 1 FROM deferred_source_trash WHERE user_id = $1`, [userId])).rows).toEqual([]);
  }, 60_000);

  it("moves the original to the Trash only once the library folder holds the photo", async () => {
    const file = await jpeg("IMG_6.jpg");
    const res = await importHeld(file, { moveSourcePath: file });
    expect(res.json().sourceMove).toEqual({ moved: false, reason: "after_library_save", sidecars: 0 });
    expect(existsSync(file)).toBe(true);

    // Unplugged: the source stays.
    await processFilingQueue();
    expect(existsSync(file)).toBe(true);

    plugIn();
    await processFilingQueue();
    expect((await original())[0].ref.startsWith(lib + path.sep)).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(path.join(fake.trash, "IMG_6.jpg"))).toBe(true);
    expect((await db.query(`SELECT 1 FROM deferred_source_trash WHERE user_id = $1`, [userId])).rows).toEqual([]);
  }, 60_000);

  it("files straight into a library on this computer's own drive, as before", async () => {
    setLibraryDriveCheck(null);
    const file = await jpeg("IMG_7.jpg");
    const res = await importFile(file, { moveSourcePath: file });
    expect(res.statusCode).toBe(201);
    expect(res.json().sourceMove).toMatchObject({ moved: true });
    expect((await original())[0].ref.startsWith(lib + path.sep)).toBe(true);
    expect(await queue()).toEqual([]);
  }, 60_000);
});
