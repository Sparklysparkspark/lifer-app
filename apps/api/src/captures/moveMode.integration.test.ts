// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Move to another mode: the life list, first dates and covers follow, a version group moves as
// one, files re-file by the new mode's layout, Undo puts everything back, and moving back to
// Wildlife restores the kept species.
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
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import sharp from "sharp";
import { ExifTool } from "exiftool-vendored";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { itWildlife } from "../testSupport/testModes.js";

vi.mock("../collection/defaultCardCrop.js", () => ({ ensureDefaultCardCropLater: () => {} }));
// A test can hold a file move mid-way, as a filing pass would be when Undo comes in.
const moveGate: { held: Promise<void> | null; reached: () => void } = { held: null, reached: () => {} };
vi.mock("../lib/originalsWrite.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/originalsWrite.js")>();
  return {
    ...real,
    moveOriginal: async (...args: Parameters<typeof real.moveOriginal>) => {
      if (moveGate.held) {
        moveGate.reached();
        await moveGate.held;
      }
      return real.moveOriginal(...args);
    },
  };
});

const url = process.env.TEST_DATABASE_URL;
const USER = "6e6e6e6e-0000-4000-8000-000000001201";
const WILD = "6e6e6e6e-0000-4000-8000-000000001202";
const OWL = "6e6e6e6e-0000-4000-8000-00000000120a";
const HAWK = "6e6e6e6e-0000-4000-8000-00000000120b";
const DRIVE = "6e6e6e6e-0000-4000-8000-00000000120c";
const TOKENS: Record<string, string> = { [USER]: "lifer_test_move_mode_1201", [WILD]: "lifer_test_move_mode_1202" };

type Photo = { captureId: string; photoId: string };

describe.skipIf(!url)("Move to another mode", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let lib: string;
  let drive: string;
  let cookieName: string;
  let exiftool: ExifTool;

  const call = (user: string, method: "GET" | "POST" | "PATCH", route: string, payload?: unknown) =>
    app.inject({ method, url: route, payload: payload as object, cookies: { [cookieName]: TOKENS[user]! } });

  async function capture(user: string, species: string, takenAt: string, hidden = false): Promise<Photo> {
    const captureId = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at, hidden_at)
         VALUES ($1, $2, gen_random_uuid()::text, $3, $4) RETURNING id`,
        [user, species, `${takenAt}T12:00:00Z`, hidden ? new Date() : null],
      )
    ).rows[0].id;
    const photoId = (
      await db.query<{ id: string }>(
        `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp') RETURNING id`,
        [captureId],
      )
    ).rows[0].id;
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [photoId, captureId]);
    return { captureId, photoId };
  }

  // A managed JPEG filed where Wildlife's layout puts it.
  async function file(captureId: string, name: string, transfers: unknown[] = [], at?: string) {
    const { filingFolderForCapture } = await import("../uploads/managedFolders.js");
    const ref = at ?? path.join((await filingFolderForCapture(captureId, "edit"))!, name);
    mkdirSync(path.dirname(ref), { recursive: true });
    writeFileSync(ref, `bytes ${name}`);
    const { insertOriginal } = await import("../uploads/captureRows.js");
    const { pool } = await import("@lifer/core/db.js");
    return insertOriginal(pool, {
      userId: USER,
      captureId,
      kind: "jpeg",
      ref,
      managed: true,
      contentHash: `h-${name}`,
      fileSize: 1,
      transfers: transfers as never,
    });
  }
  // A real JPEG, with a keyword another app added, filed where the photo's mode puts it.
  async function realJpeg(captureId: string, name: string) {
    const { filingFolderForCapture } = await import("../uploads/managedFolders.js");
    const ref = path.join((await filingFolderForCapture(captureId, "edit"))!, name);
    mkdirSync(path.dirname(ref), { recursive: true });
    await sharp({ create: { width: 32, height: 24, channels: 3, background: "#557755" } })
      .jpeg()
      .toFile(ref);
    await exiftool.write(ref, { Subject: ["Sunset"], Keywords: ["Sunset"] } as never, {
      writeArgs: ["-overwrite_original"],
    });
    const { insertOriginal } = await import("../uploads/captureRows.js");
    const { pool } = await import("@lifer/core/db.js");
    return insertOriginal(pool, {
      userId: USER,
      captureId,
      kind: "jpeg",
      ref,
      managed: true,
      contentHash: `h-${name}`,
      fileSize: 1,
      transfers: [],
    });
  }
  const keywordsIn = async (ref: string) => {
    const t = (await exiftool.read(ref)) as unknown as Record<string, unknown>;
    const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : v == null ? [] : [String(v)]);
    return {
      flat: list(t.Subject).sort(),
      iptc: list(t.Keywords).sort(),
      tree: list(t.HierarchicalSubject).sort(),
      title: list(t.Title),
      objectName: list(t.ObjectName),
    };
  };
  const refOf = async (id: string) =>
    (await db.query<{ ref: string }>(`SELECT ref FROM originals WHERE id = $1`, [id])).rows[0].ref;
  const row = async (id: string) =>
    (
      await db.query(
        `SELECT domain, species_id, wildlife_species_id, identification_state, hidden_at IS NOT NULL AS hidden
           FROM captures_all WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const lifeList = async () =>
    Object.fromEntries(
      (
        await db.query<{ species_id: string; state: string | null; first: string | null; cover: string | null }>(
          `SELECT species_id, state, first_collected::text AS first, cover_photo_id AS cover FROM user_species WHERE user_id = $1`,
          [USER],
        )
      ).rows.map((r) => [r.species_id, { state: r.state, first: r.first, cover: r.cover }]),
    );
  // Files follow in the background: wait for them to be queued, then run the queue.
  async function filesFollow(count: number) {
    const { processFilingQueue } = await import("../uploads/filingQueue.js");
    await vi.waitFor(
      async () => {
        const q = await db.query(`SELECT 1 FROM filing_queue WHERE user_id = $1`, [USER]);
        expect(q.rowCount).toBe(count);
      },
      { timeout: 20_000, interval: 100 },
    );
    await processFilingQueue();
  }

  async function cleanup() {
    for (const user of [USER, WILD]) {
      await db.query(`DELETE FROM filing_queue WHERE user_id = $1`, [user]);
      await db.query(`DELETE FROM originals WHERE user_id = $1`, [user]);
      await db.query(`DELETE FROM user_species WHERE user_id = $1`, [user]);
      await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE user_id = $1`, [user]);
      await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [user]);
      await db.query(`DELETE FROM users WHERE id = $1`, [user]);
    }
    await db.query(`DELETE FROM storage_volumes WHERE id = $1`, [DRIVE]);
    await db.query(`DELETE FROM species WHERE id = ANY($1::uuid[])`, [[OWL, HAWK]]);
  }

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-move-mode-")));
    lib = path.join(dir, "lib");
    drive = path.join(dir, "Archive Drive");
    for (const d of [lib, drive]) mkdirSync(d, { recursive: true });
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = lib;
    process.env.APP_DATA_DIR = path.join(dir, "app");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    exiftool = new ExifTool();
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { captureRoutes } = await import("./routes.js");

    await cleanup();
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 981201, 'Strix movens', 'Moving Owl', 'aves'), ($2, 981202, 'Buteo movens', 'Moving Hawk', 'aves')`,
      [OWL, HAWK],
    );
    await db.query(
      `INSERT INTO storage_volumes (id, kind, label, root_path, last_known_mount_path) VALUES ($1, 'root', 'Archive Drive', $2, $2)`,
      [DRIVE, drive],
    );
    for (const [user, modes] of [
      [USER, "{wildlife,general}"],
      [WILD, "{wildlife}"],
    ] as const) {
      await db.query(`INSERT INTO users (id, email, password_hash, modes) VALUES ($1, $2, 'x', $3)`, [
        user,
        `move-mode-${user.slice(-3)}@test`,
        modes,
      ]);
      await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
        hashToken(TOKENS[user]!),
        user,
      ]);
    }
    app = Fastify();
    await app.register(cookie);
    await app.register(captureRoutes, { prefix: "/api" });
    await app.ready();
  });

  beforeEach(async () => {
    await db.query(`DELETE FROM filing_queue WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE users SET mode_filing_rules = '{}' WHERE id = $1`, [USER]);
    if (existsSync(`${drive}-off`)) renameSync(`${drive}-off`, drive);
  });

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
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("moves a lifer, a cover and a version group to General, files and all, and Undo puts every one back", async () => {
    const lifer = await capture(USER, OWL, "2026-01-10");
    const cover = await capture(USER, HAWK, "2026-01-11");
    const head = await capture(USER, HAWK, "2026-01-12");
    const version = await capture(USER, HAWK, "2026-01-12", true);
    const stays = await capture(USER, HAWK, "2026-02-01");
    await db.query(
      `INSERT INTO capture_versions (capture_id, group_capture_id, user_id, evidence, state, hid_capture)
       VALUES ($1, $2, $3, 'manual', 'linked', true)`,
      [version.captureId, head.captureId, USER],
    );
    await db.query(
      `INSERT INTO user_species (user_id, species_id, state, first_collected, cover_photo_id, card_crop_x, card_crop_y, card_crop_size)
       VALUES ($1, $2, 'collected', '2026-01-10', $3, NULL, NULL, NULL), ($1, $4, 'collected', '2026-01-11', $5, 10, 20, 30)`,
      [USER, OWL, lifer.photoId, HAWK, cover.photoId],
    );
    const files = {
      lifer: await file(lifer.captureId, "IMG_1.jpg"),
      cover: await file(cover.captureId, "IMG_2.jpg"),
      head: await file(head.captureId, "IMG_3.jpg"),
      version: await file(version.captureId, "IMG_3_edit.jpg"),
    };
    const before = Object.fromEntries(
      await Promise.all(Object.entries(files).map(async ([k, id]) => [k, await refOf(id)] as const)),
    );
    // A second species tagged on the group's photo: kept for a move back, gone from its files.
    await db.query(`INSERT INTO capture_species (capture_id, species_id) VALUES ($1, $2)`, [head.captureId, OWL]);
    const listBefore = await lifeList();

    // The version is picked alone; its whole group moves with it.
    const res = await call(USER, "POST", "/api/captures/move-mode", {
      captureIds: [lifer.captureId, cover.captureId, version.captureId],
      mode: "general",
    });
    expect(res.statusCode).toBe(200);
    const { moved, undoToken } = res.json();
    expect(moved).toBe(4);
    expect(await row(head.captureId)).toMatchObject({ domain: "general", species_id: null, wildlife_species_id: HAWK });
    expect(await row(version.captureId)).toMatchObject({ domain: "general", wildlife_species_id: HAWK, hidden: true });
    expect(await row(stays.captureId)).toMatchObject({ domain: "wildlife", species_id: HAWK });
    // The owl leaves the life list; the hawk keeps its remaining photo, which becomes its cover and first date.
    const list = await lifeList();
    expect(list[OWL]).toMatchObject({ state: null, cover: null });
    expect(list[HAWK]).toMatchObject({ state: "collected", first: "2026-02-01", cover: stays.photoId });

    const { captureWriteData } = await import("../uploads/xmpSidecarSync.js");
    expect((await captureWriteData(USER, head.captureId))?.data.species).toEqual([]);
    expect((await db.query(`SELECT 1 FROM capture_species WHERE capture_id = $1`, [head.captureId])).rowCount).toBe(1);

    await filesFollow(4);
    const { filingFolderForCapture } = await import("../uploads/managedFolders.js");
    for (const [k, id] of Object.entries(files)) {
      const ref = await refOf(id);
      const capId = { lifer, cover, head, version }[k as keyof typeof files].captureId;
      expect(path.dirname(ref)).toBe(await filingFolderForCapture(capId, "edit"));
      expect(ref).not.toBe(before[k]);
      expect(readFileSync(ref, "utf8")).toBe(`bytes ${path.basename(before[k]!)}`);
      expect(existsSync(before[k]!)).toBe(false);
    }

    const undo = await call(USER, "POST", "/api/captures/move-mode/undo", { undoToken });
    expect(undo.json()).toEqual({ restored: 4 });
    expect(await row(head.captureId)).toMatchObject({
      domain: "wildlife",
      species_id: HAWK,
      wildlife_species_id: null,
    });
    expect(await row(lifer.captureId)).toMatchObject({ domain: "wildlife", species_id: OWL });
    expect(await lifeList()).toEqual(listBefore);
    expect(
      (
        await db.query(`SELECT card_crop_x::int AS x FROM user_species WHERE user_id = $1 AND species_id = $2`, [
          USER,
          HAWK,
        ])
      ).rows[0].x,
    ).toBe(10);
    await filesFollow(4);
    for (const [k, id] of Object.entries(files)) {
      expect(await refOf(id)).toBe(before[k]);
      expect(readFileSync(before[k]!, "utf8")).toBe(`bytes ${path.basename(before[k]!)}`);
    }
    // A token works once.
    expect((await call(USER, "POST", "/api/captures/move-mode/undo", { undoToken })).statusCode).toBe(404);
  });

  it("Undo puts files back even when a filing pass is moving them by the earlier mode", async () => {
    const owl = await capture(USER, OWL, "2026-01-20");
    const original = await file(owl.captureId, "IMG_20.jpg");
    const before = await refOf(original);
    const { processFilingQueue } = await import("../uploads/filingQueue.js");
    let release = () => {};
    moveGate.held = new Promise((r) => (release = r));
    const reached = new Promise<void>((r) => (moveGate.reached = r));
    try {
      const { undoToken } = (
        await call(USER, "POST", "/api/captures/move-mode", { captureIds: [owl.captureId], mode: "general" })
      ).json();
      const queued = await vi.waitFor(
        async () => {
          const q = await db.query<{ id: string }>(`SELECT id FROM filing_queue WHERE original_id = $1`, [original]);
          expect(q.rowCount).toBe(1);
          return q.rows[0].id;
        },
        { timeout: 20_000, interval: 100 },
      );
      const pass = processFilingQueue();
      await reached;
      // The pass read the General layout; Undo comes in before its file lands there.
      expect((await call(USER, "POST", "/api/captures/move-mode/undo", { undoToken })).json()).toEqual({
        restored: 1,
      });
      await vi.waitFor(
        async () => {
          const q = await db.query(`SELECT 1 FROM filing_queue WHERE original_id = $1 AND id <> $2`, [
            original,
            queued,
          ]);
          expect(q.rowCount).toBe(1);
        },
        { timeout: 20_000, interval: 100 },
      );
      moveGate.held = null;
      release();
      await pass;
    } finally {
      moveGate.held = null;
      release();
    }
    await processFilingQueue();
    expect(await row(owl.captureId)).toMatchObject({ domain: "wildlife", species_id: OWL });
    expect(await refOf(original)).toBe(before);
    expect(readFileSync(before, "utf8")).toBe("bytes IMG_20.jpg");
  }, 60_000);

  it("moves General photos back to Wildlife with the species each had, or the one chosen", async () => {
    const owl = await capture(USER, OWL, "2026-03-01");
    await call(USER, "POST", "/api/captures/move-mode", { captureIds: [owl.captureId], mode: "general" });
    expect((await lifeList())[OWL]?.state ?? null).toBeNull();

    expect(
      (await call(USER, "POST", "/api/captures/move-mode", { captureIds: [owl.captureId], mode: "wildlife" })).json(),
    ).toMatchObject({ moved: 1 });
    expect(await row(owl.captureId)).toMatchObject({ domain: "wildlife", species_id: OWL, wildlife_species_id: null });
    expect((await lifeList())[OWL]).toMatchObject({ state: "collected", first: "2026-03-01", cover: owl.photoId });

    // One that never had a species needs one chosen; choosing confirms it.
    const snap = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at) VALUES ($1, 'general', gen_random_uuid()::text, now()) RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    const refused = await call(USER, "POST", "/api/captures/move-mode", { captureIds: [snap], mode: "wildlife" });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe("species_required");
    await call(USER, "POST", "/api/captures/move-mode", { captureIds: [snap], mode: "wildlife", speciesId: HAWK });
    expect(await row(snap)).toMatchObject({ domain: "wildlife", species_id: HAWK, identification_state: "confirmed" });
  });

  it("gives a General photo a species by moving it to Wildlife, from Correct the ID or Also features", async () => {
    const make = async () =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO captures_all (user_id, domain, fingerprint) VALUES ($1, 'general', gen_random_uuid()::text) RETURNING id`,
          [USER],
        )
      ).rows[0].id;
    const a = await make();
    expect((await call(USER, "PATCH", `/api/captures/${a}/reassign`, { speciesId: OWL })).statusCode).toBe(200);
    expect(await row(a)).toMatchObject({ domain: "wildlife", species_id: OWL });
    const b = await make();
    expect((await call(USER, "POST", `/api/captures/${b}/species`, { speciesId: HAWK })).statusCode).toBe(201);
    expect(await row(b)).toMatchObject({ domain: "wildlife", species_id: HAWK });
    expect((await db.query(`SELECT 1 FROM capture_species WHERE capture_id = $1`, [b])).rowCount).toBe(0);
  });

  it("refuses a mode that's off, and a manual version link across modes", async () => {
    const wild = await capture(WILD, OWL, "2026-04-01");
    const off = await call(WILD, "POST", "/api/captures/move-mode", { captureIds: [wild.captureId], mode: "general" });
    expect(off.statusCode).toBe(400);
    expect(off.json().code).toBe("mode_off");
    expect(await row(wild.captureId)).toMatchObject({ domain: "wildlife" });

    const a = await capture(USER, OWL, "2026-04-02");
    const b = await capture(USER, OWL, "2026-04-02");
    await call(USER, "POST", "/api/captures/move-mode", { captureIds: [b.captureId], mode: "general" });
    const link = await call(USER, "POST", `/api/captures/${a.captureId}/versions/link`, {
      groupCaptureId: b.captureId,
    });
    expect(link.statusCode).toBe(400);
    expect(link.json().code).toBe("version_link_other_mode");
  });

  it("files a held photo by its new mode when its drive comes back", async () => {
    const { filingTarget, HOLD_DIR } = await import("../uploads/managedFolders.js");
    const { getUserFileSettings } = await import("../lib/userFileSettings.js");
    const { processFilingQueue } = await import("../uploads/filingQueue.js");
    const { MODE_FILING_PRESETS } = await import("@lifer/shared");
    const rules = MODE_FILING_PRESETS.general!.find((p) => p.id === "date")!.rules;
    await db.query(`UPDATE users SET mode_filing_rules = jsonb_build_object('general', $2::jsonb) WHERE id = $1`, [
      USER,
      JSON.stringify({ ...rules, edit: { ...rules.edit, volumeIds: [DRIVE], subfolder: false, keepFreeGb: 0 } }),
    ]);
    renameSync(drive, `${drive}-off`);
    const target = await filingTarget(USER, "edit", { bytes: 10 }, await getUserFileSettings(USER, "general"));
    expect(target.base).toBe(path.join(HOLD_DIR, "edit"));
    const owl = await capture(USER, OWL, "2026-03-14");
    const id = await file(owl.captureId, "IMG_9.jpg", target.transfers, path.join(target.base, "IMG_9.jpg"));
    await call(USER, "POST", "/api/captures/move-mode", { captureIds: [owl.captureId], mode: "general" });
    // Unplugged: it waits where it is.
    await processFilingQueue();
    expect(await refOf(id)).toBe(path.join(target.base, "IMG_9.jpg"));
    renameSync(`${drive}-off`, drive);
    await processFilingQueue();
    expect(await refOf(id)).toBe(path.join(drive, "Lifer Originals", "2026", "2026-03-14", "IMG_9.jpg"));
  });
  it("writes a General photo's file with its tags and no species", async () => {
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at, tags)
         VALUES ($1, 'general', gen_random_uuid()::text, '2026-05-01T12:00:00Z', '{Birthday}') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    const original = await realJpeg(id, "IMG_20.jpg");
    const { syncCaptureXmpSidecars } = await import("../uploads/xmpSidecarSync.js");
    expect(await syncCaptureXmpSidecars(USER, id)).toEqual({ skipped: 0 });
    const k = await keywordsIn(await refOf(original));
    expect(k.flat).toEqual(["Birthday", "Sunset"]);
    expect(k.iptc).toEqual(["Birthday", "Sunset"]);
    expect(k.tree).toEqual(["Lifer Tags|Birthday"]);
  });

  itWildlife(
    "takes only the species keywords out of a real JPEG moving to General, and Undo puts them back",
    async () => {
      const owl = await capture(USER, OWL, "2026-05-02");
      await db.query(`UPDATE captures_all SET tags = '{Backyard}' WHERE id = $1`, [owl.captureId]);
      await db.query(
        `INSERT INTO user_species (user_id, species_id, state, first_collected, cover_photo_id)
       VALUES ($1, $2, 'collected', '2026-05-02', $3)`,
        [USER, OWL, owl.photoId],
      );
      const original = await realJpeg(owl.captureId, "IMG_21.jpg");
      const wildRef = await refOf(original);
      const { syncCaptureXmpSidecars } = await import("../uploads/xmpSidecarSync.js");
      await syncCaptureXmpSidecars(USER, owl.captureId);
      const before = await keywordsIn(wildRef);
      expect(before.flat).toEqual(["Backyard", "Lifer:Cover", "Moving Owl", "Strix movens", "Sunset"]);
      expect(before.tree.some((h) => h.startsWith("Species|"))).toBe(true);

      const { undoToken } = (
        await call(USER, "POST", "/api/captures/move-mode", { captureIds: [owl.captureId], mode: "general" })
      ).json();
      await filesFollow(1);
      const generalRef = await refOf(original);
      expect(generalRef).not.toBe(wildRef);
      const moved = await keywordsIn(generalRef);
      expect(moved.flat).toEqual(["Backyard", "Sunset"]);
      expect(moved.iptc).toEqual(["Backyard", "Sunset"]);
      expect(moved.tree).toEqual(["Lifer Tags|Backyard"]);
      // The species title Lifer wrote leaves with the species.
      expect(before.title).toEqual(["Moving Owl"]);
      expect(moved.title).toEqual([]);
      expect(moved.objectName).toEqual([]);

      await call(USER, "POST", "/api/captures/move-mode/undo", { undoToken });
      await filesFollow(1);
      expect(await refOf(original)).toBe(wildRef);
      expect(await keywordsIn(wildRef)).toEqual(before);
    },
  );

  itWildlife(
    "moves more than 5,000 photos in the background, and Undo puts every one back",
    async () => {
      const n = 5001;
      const ids = (
        await db.query<{ id: string }>(
          `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at)
         SELECT $1, $2, gen_random_uuid()::text, TIMESTAMPTZ '2026-06-01 12:00Z' + i * INTERVAL '1 minute'
           FROM generate_series(0, $3::int - 1) AS i RETURNING id`,
          [USER, OWL, n],
        )
      ).rows.map((r) => r.id);
      await db.query(
        `INSERT INTO photos (capture_id, display_path, thumb_path)
       SELECT id, '/nowhere/d.webp', '/nowhere/t.webp' FROM unnest($1::uuid[]) AS id`,
        [ids],
      );
      await db.query(
        `UPDATE captures_all c SET current_photo_id = p.id FROM photos p WHERE p.capture_id = c.id AND c.user_id = $1`,
        [USER],
      );
      const cover = (await db.query<{ id: string }>(`SELECT id FROM photos WHERE capture_id = $1`, [ids[0]])).rows[0]
        .id;
      await db.query(
        `INSERT INTO user_species (user_id, species_id, state, first_collected, cover_photo_id)
       VALUES ($1, $2, 'collected', '2026-06-01', $3)`,
        [USER, OWL, cover],
      );
      const listBefore = await lifeList();
      const one = await file(ids[0]!, "IMG_30.jpg");
      const wildRef = await refOf(one);
      const count = async (domain: string) =>
        Number(
          (
            await db.query<{ n: string }>(`SELECT count(*) AS n FROM captures_all WHERE user_id = $1 AND domain = $2`, [
              USER,
              domain,
            ])
          ).rows[0].n,
        );
      const done = async () => {
        let s: { running: boolean; result: { moved: number; undoToken: string | null } | null; error: unknown };
        await vi.waitFor(
          async () => {
            s = (await call(USER, "GET", "/api/captures/move-mode/status")).json();
            expect(s.running).toBe(false);
          },
          { timeout: 60_000, interval: 200 },
        );
        return s!;
      };

      const res = await call(USER, "POST", "/api/captures/move-mode", { captureIds: ids, mode: "general" });
      expect(res.json()).toEqual({ moved: 0, undoToken: null, background: true });
      // Another account on the server sees no one's run.
      expect((await call(WILD, "GET", "/api/captures/move-mode/status")).json()).toMatchObject({
        running: false,
        result: null,
      });
      const status = await done();
      expect(status.error).toBeNull();
      expect(status.result?.moved).toBe(n);
      expect(await count("general")).toBe(n);
      expect((await lifeList())[OWL]).toMatchObject({ state: null, cover: null });
      await filesFollow(1);
      expect(await refOf(one)).not.toBe(wildRef);

      const undo = await call(USER, "POST", "/api/captures/move-mode/undo", { undoToken: status.result!.undoToken });
      expect(undo.json()).toEqual({ restored: n });
      expect(await count("wildlife")).toBe(n);
      expect(await lifeList()).toEqual(listBefore);
      await filesFollow(1);
      expect(await refOf(one)).toBe(wildRef);
      expect(readFileSync(wildRef, "utf8")).toBe("bytes IMG_30.jpg");
    },
    120_000,
  );
});
