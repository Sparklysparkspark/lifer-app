// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Vehicle folder levels: make and model once confirmed, the date before, the queue refiling a
// confirmed photo, vehicle tokens refused outside Vehicles, and no catalog read for other modes.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000961";
const OWL = "eeeeeeee-0000-4000-8000-000000000962";
const TOKEN = "lifer_test_vehicle_filing_961";

describe.skipIf(!url)("vehicle filing", () => {
  let db: pg.Pool;
  let dir: string;
  let lib: string;
  let app: FastifyInstance;
  let cookieName: string;
  let a320neo: string;

  const setVehicles = async (id: string) => {
    const { MODE_FILING_PRESETS } = await import("@lifer/shared");
    const rules = MODE_FILING_PRESETS.vehicles!.find((p) => p.id === id)!.rules;
    await db.query(`UPDATE users SET mode_filing_rules = jsonb_build_object('vehicles', $2::jsonb) WHERE id = $1`, [
      USER,
      JSON.stringify(rules),
    ]);
  };
  async function capture(mode: "vehicles" | "general" | "wildlife") {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, domain, species_id, fingerprint, taken_at, location_label)
       VALUES ($1, $2, $3, gen_random_uuid()::text, '2026-03-14T12:00:00Z', 'Duxford') RETURNING id`,
      [USER, mode, mode === "wildlife" ? OWL : null],
    );
    return c.rows[0].id;
  }
  const confirm = (captureId: string, subjectId: string) =>
    db.query(
      `INSERT INTO capture_vehicle_subjects (capture_id, subject_id, state, source) VALUES ($1, $2, 'confirmed', 'user')`,
      [captureId, subjectId],
    );
  const folderOf = async (captureId: string) => {
    const { filingFolderForCapture } = await import("../uploads/managedFolders.js");
    return path.relative(lib, (await filingFolderForCapture(captureId, "edit"))!);
  };

  async function cleanup() {
    await db.query(`DELETE FROM filing_queue WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [OWL]);
  }

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-vehicle-filing-")));
    lib = path.join(dir, "lib");
    mkdirSync(lib, { recursive: true });
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = lib;
    process.env.APP_DATA_DIR = path.join(dir, "app");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'vehicle-filing@test', 'x', '{wildlife,general,vehicles}')`,
      [USER],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 915961, 'Strix vehiculorum', 'Garage Owl', 'aves')`,
      [OWL],
    );
    a320neo = (
      await db.query<{ id: string }>(
        `SELECT id FROM vehicle_subjects WHERE kind = 'aircraft' AND name = 'A320neo' AND owner_user_id IS NULL`,
      )
    ).rows[0].id;
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    const { settingsRoutes } = await import("../settings/routes.js");
    app = Fastify();
    await app.register(cookie);
    await app.register(settingsRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  beforeEach(async () => {
    await db.query(`DELETE FROM filing_queue WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE users SET mode_filing_rules = '{}' WHERE id = $1`, [USER]);
  });

  afterAll(async () => {
    if (!db) return;
    await app?.close();
    await cleanup();
    await db.end();
    const { closeExiftool } = await import("../uploads/exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("files by date until confirmed, then by kind, maker and model", async () => {
    const id = await capture("vehicles");
    expect(await folderOf(id)).toBe(path.join("Vehicles", "2026", "2026-03-14 Duxford", "Adjusted"));
    await setVehicles("makeAndModel");
    // Nothing confirmed: still by date.
    expect(await folderOf(id)).toBe(path.join("Vehicles", "2026", "2026-03-14 Duxford", "Adjusted"));
    await confirm(id, a320neo);
    expect(await folderOf(id)).toBe(path.join("Vehicles", "Aircraft", "Airbus", "A320neo", "Adjusted"));
  });

  it("reads facet tags, legacy keys under today's", async () => {
    const id = await capture("vehicles");
    await db.query(`UPDATE captures_all SET tags = '{"Car number|46","Registration|G-EUPT"}' WHERE id = $1`, [id]);
    const { vehicleFacts } = await import("./facts.js");
    expect((await vehicleFacts([id])).get(id)).toEqual({
      kind: null,
      make: null,
      model: null,
      facets: { Car: "46", Registration: "G-EUPT" },
    });
  });

  it("refiles a confirmed photo through the filing queue", async () => {
    const id = await capture("vehicles");
    const from = path.join(lib, "Vehicles", "2026", "2026-03-14 Duxford", "Adjusted", "IMG_46.jpg");
    mkdirSync(path.dirname(from), { recursive: true });
    writeFileSync(from, "bytes");
    const { insertOriginal } = await import("../uploads/captureRows.js");
    const { pool } = await import("@lifer/core/db.js");
    const original = await insertOriginal(pool, {
      userId: USER,
      captureId: id,
      kind: "jpeg",
      ref: from,
      managed: true,
      contentHash: "h-vehicle-46",
      fileSize: 5,
    });
    await setVehicles("makeAndModel");
    await confirm(id, a320neo);
    const { refileCapture } = await import("../uploads/managedFolders.js");
    const { processFilingQueue } = await import("../uploads/filingQueue.js");
    expect(await refileCapture(USER, id)).toBe(1);
    await processFilingQueue();
    const ref = (await db.query<{ ref: string }>(`SELECT ref FROM originals WHERE id = $1`, [original])).rows[0].ref;
    expect(ref).toBe(path.join(lib, "Vehicles", "Aircraft", "Airbus", "A320neo", "Adjusted", "IMG_46.jpg"));
  });

  it("refuses vehicle tokens outside Vehicles", async () => {
    const { forgetModes } = await import("../lib/modes.js");
    forgetModes();
    const put = (mode: string) =>
      app.inject({
        method: "PUT",
        url: "/api/settings/filing-rules",
        cookies: { [cookieName]: TOKEN },
        payload: {
          mode,
          edit: {
            layout: ["fixed:Vehicles", "name:{make} {year}"],
            topFolder: null,
            subfolder: true,
            volumeIds: [],
            multiDrive: "fill",
            keepFreeGb: 20,
            folder: null,
          },
        },
      });
    for (const mode of ["general", "wildlife"]) {
      const res = await put(mode);
      expect([res.statusCode, res.json().error]).toEqual([400, "Unknown folder level"]);
    }
    expect((await put("vehicles")).statusCode).toBe(200);
  });

  it("reads no vehicle catalog for General or Wildlife, or for a Vehicles layout without vehicle levels", async () => {
    const { pool } = await import("@lifer/core/db.js");
    const general = await capture("general");
    const wildlife = await capture("wildlife");
    const vehicle = await capture("vehicles");
    const spy = vi.spyOn(pool, "query");
    const catalogReads = () => spy.mock.calls.filter(([q]) => JSON.stringify(q).includes("vehicle_subjects")).length;
    try {
      await folderOf(general);
      await folderOf(wildlife);
      await folderOf(vehicle);
      expect(catalogReads()).toBe(0);
      await setVehicles("makeAndModel");
      await folderOf(vehicle);
      expect(catalogReads()).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
