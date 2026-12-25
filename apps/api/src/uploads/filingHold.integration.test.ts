// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database:
//   TEST_DATABASE_URL=postgres://lifer:lifer@127.0.0.1:5432/lifer_test npx vitest run filingHold
// POST /uploads with a RAW while the RAWs' drive is unplugged: the photo still imports, the RAW
// waits in the library drive's holding folder, and a JPEG beside a RAW follows the camera JPEG
// rule only when no editor made it.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setTiffPhotometric } from "@lifer/core/uploads/testImages.js";
import { wildlifeOn } from "../testSupport/testModes.js";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000871";
const SPECIES = "eeeeeeee-0000-4000-8000-000000000872";
const DRIVE = "eeeeeeee-0000-4000-8000-000000000873";
const TOKEN = "lifer_test_filing_hold_871";
let cookieName = "";

async function shot(format: "jpeg" | "tiff", shade: number, software?: string): Promise<Buffer> {
  const img = sharp({ create: { width: 64, height: 48, channels: 3, background: { r: shade, g: 90, b: 40 } } });
  const exif = {
    IFD0: { Make: "TestCam", ...(software ? { Software: software } : {}) },
    IFD2: { DateTimeOriginal: `2024:05:0${shade % 9} 10:00:00` },
  };
  return format === "jpeg"
    ? img.jpeg().withExif(exif).toBuffer()
    : setTiffPhotometric(await img.tiff().withExif(exif).toBuffer(), 32803);
}

async function upload(name: string, jpeg: Buffer, raw: Buffer) {
  const form = new FormData();
  form.append("speciesId", SPECIES);
  form.append("file", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), `${name}.jpg`);
  form.append("rawFile", new Blob([new Uint8Array(raw)], { type: "image/tiff" }), `${name}.tif`);
  const res = new Response(form);
  return {
    payload: Buffer.from(await res.arrayBuffer()),
    headers: { "content-type": res.headers.get("content-type")! },
    cookies: { [cookieName]: TOKEN },
  };
}

describe.skipIf(!url || !wildlifeOn)("importing while a rule's drive is unplugged", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let lib: string;
  let drive: string;

  async function cleanup() {
    await db.query(`DELETE FROM filing_queue WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM sessions WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM storage_volumes WHERE id = $1`, [DRIVE]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
  }

  const filed = async (name: string) =>
    (
      await db.query<{ kind: string; ref: string }>(
        `SELECT o.kind, o.ref FROM originals o JOIN captures_all c ON c.id = o.capture_id
          WHERE o.user_id = $1 AND c.fingerprint IS NOT NULL AND o.ref LIKE '%' || $2 || '%' ORDER BY o.kind`,
        [USER, name],
      )
    ).rows;

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-filing-hold-")));
    lib = path.join(dir, "lib");
    drive = path.join(dir, "External SSD");
    mkdirSync(lib, { recursive: true });
    mkdirSync(drive, { recursive: true });
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = lib;
    process.env.APP_DATA_DIR = path.join(dir, "app");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    await cleanup();
    const rule = (extra: object) => ({
      layout: ["species"],
      topFolder: null,
      subfolder: false,
      volumeIds: [],
      multiDrive: "fill",
      keepFreeGb: 0,
      folder: null,
      ...extra,
    });
    await db.query(
      `INSERT INTO users (id, email, password_hash, filing_rules) VALUES ($1, 'filing-hold@test', 'x', $2)`,
      [
        USER,
        JSON.stringify({
          edit: rule({ topFolder: "Edits" }),
          cameraJpeg: rule({ topFolder: "Camera JPEGs" }),
          raw: rule({ topFolder: "RAW", volumeIds: [DRIVE] }),
        }),
      ],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 915871, 'Buteo tenetur', 'Held Hawk', 'aves')`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO storage_volumes (id, kind, label, root_path, last_known_mount_path) VALUES ($1, 'root', 'External SSD', $2, $2)`,
      [DRIVE, drive],
    );
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    const { uploadRoutes } = await import("./routes.js");
    app = Fastify();
    await app.register(cookie);
    await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024 } });
    await app.register(uploadRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (!db) return;
    await cleanup();
    await db.end();
    const { closeExiftool } = await import("./exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("imports the photo and holds its RAW, then files the RAW on the drive once it's back", async () => {
    const { HOLD_DIR } = await import("./managedFolders.js");
    const { processFilingQueue } = await import("./filingQueue.js");
    renameSync(drive, `${drive}-off`);
    const res = await app.inject({
      method: "POST",
      url: "/api/uploads",
      ...(await upload("HAWK_1", await shot("jpeg", 1), await shot("tiff", 1))),
    });
    expect(res.statusCode).toBe(201);
    const [jpeg, raw] = await filed("HAWK_1");
    expect(jpeg.ref).toBe(path.join(lib, "Camera JPEGs", "Held Hawk", "HAWK_1.jpg"));
    expect(raw.ref.startsWith(HOLD_DIR)).toBe(true);
    expect(existsSync(raw.ref)).toBe(true);
    const waiting = await db.query(`SELECT action, volume_id FROM filing_queue WHERE user_id = $1`, [USER]);
    expect(waiting.rows).toEqual([{ action: "move", volume_id: DRIVE }]);

    renameSync(`${drive}-off`, drive);
    await processFilingQueue();
    const [, moved] = await filed("HAWK_1");
    expect(moved.ref).toBe(path.join(drive, "Lifer Originals", "RAW", "Held Hawk", "HAWK_1.tif"));
    expect(existsSync(moved.ref)).toBe(true);
    expect(existsSync(raw.ref)).toBe(false);
  }, 60_000);

  it("files a JPEG an editor made beside its RAW as an edit, not a camera JPEG", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/uploads",
      ...(await upload(
        "HAWK_2",
        await shot("jpeg", 2, "Adobe Photoshop Lightroom Classic 13.0"),
        await shot("tiff", 2),
      )),
    });
    expect(res.statusCode).toBe(201);
    const [jpeg] = await filed("HAWK_2");
    expect(jpeg.ref).toBe(path.join(lib, "Edits", "Held Hawk", "HAWK_2.jpg"));
  }, 60_000);
});
