// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database:
//   TEST_DATABASE_URL=postgres://lifer:lifer@localhost:5432/lifer_test npx vitest run sports/filing
// Sports folders: a photo joining an event moves its RAW, edit and sidecar together into
// Sports/<season>/<date> <event>, and renaming the season or the event moves them again.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "5b0e75a0-0000-4000-8000-000000000b01";

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: "5b0e75a0-0000-4000-8000-000000000b01", email: "sports-filing@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});

const hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
// The edit gets the event written into it, so its pixels are what must survive the move.
const pixels = async (file: string) =>
  createHash("sha256")
    .update(await sharp(file).raw().toBuffer())
    .digest("hex");

describe.skipIf(!url)("Sports filing", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let lib: string;

  const call = async (method: "POST" | "PATCH", route: string, payload: object) => {
    const res = await app.inject({ method, url: `/api${route}`, payload });
    const { refileJob } = await import("../uploads/reorganizeOriginals.js");
    await refileJob.settled();
    return res;
  };
  const refs = async (captureId: string) =>
    (
      await db.query<{ kind: string; ref: string }>(`SELECT kind, ref FROM originals WHERE capture_id = $1`, [
        captureId,
      ])
    ).rows.reduce<Record<string, string>>((all, r) => ({ ...all, [r.kind]: path.relative(lib, r.ref) }), {});

  async function wipe() {
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM trips WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM seasons WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
  }

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-sports-filing-")));
    lib = path.join(dir, "lib");
    mkdirSync(lib, { recursive: true });
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = lib;
    process.env.APP_DATA_DIR = path.join(dir, "app");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    await wipe();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'sports-filing@test', 'x', '{wildlife,sports}')`,
      [USER],
    );
    const { sportsRoutes } = await import("./routes.js");
    const { tripsRoutes } = await import("../trips/routes.js");
    app = Fastify();
    await app.register(sportsRoutes, { prefix: "/api" });
    await app.register(tripsRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await wipe();
      await db.end();
    }
    const { closeExiftool } = await import("../uploads/exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("moves a photo's RAW, edit and sidecar into its event's folder, and again when the season is renamed", async () => {
    const captureId = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at)
         VALUES ($1, 'sports', 'sports-filing-1', '2026-03-14T15:00:00Z') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    // Filed where a photo in no event goes.
    const { filingFolderForCapture } = await import("../uploads/managedFolders.js");
    const raw = path.join((await filingFolderForCapture(captureId, "raw"))!, "IMG_1.CR3");
    const edit = path.join((await filingFolderForCapture(captureId, "edit"))!, "IMG_1.jpg");
    expect(path.relative(lib, raw)).toBe(path.join("Sports", "2026-03-14", "RAW", "IMG_1.CR3"));
    mkdirSync(path.dirname(raw), { recursive: true });
    mkdirSync(path.dirname(edit), { recursive: true });
    writeFileSync(raw, "raw bytes");
    writeFileSync(raw.replace(/\.CR3$/, ".xmp"), "<x:xmpmeta xmlns:x='adobe:ns:meta/'/>");
    await sharp({ create: { width: 8, height: 8, channels: 3, background: "#468" } })
      .jpeg()
      .toFile(edit);
    const rawHash = hash(raw);
    const editPixels = await pixels(edit);
    for (const [kind, ref] of [
      ["raw", raw],
      ["jpeg", edit],
    ])
      await db.query(
        `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, content_hash, file_size, user_id)
         VALUES ($1, $2, 'path', $3, true, $4, 1, $5)`,
        [captureId, kind, ref, `sports-filing-${kind}`, USER],
      );

    const made = await call("POST", "/sports/events", { name: "Lions v Tigers", date: "2026-03-14", sport: "soccer" });
    expect(made.statusCode).toBe(201);
    const { tripId, seasonId } = made.json() as { tripId: string; seasonId: string };
    expect((await call("POST", `/trips/${tripId}/captures`, { captureIds: [captureId] })).statusCode).toBe(200);

    const inEvent = path.join("Sports", "2026", "2026-03-14 Lions v Tigers");
    expect(await refs(captureId)).toEqual({
      raw: path.join(inEvent, "RAW", "IMG_1.CR3"),
      jpeg: path.join(inEvent, "Adjusted", "IMG_1.jpg"),
    });
    expect(hash(path.join(lib, inEvent, "RAW", "IMG_1.CR3"))).toBe(rawHash);
    expect(await pixels(path.join(lib, inEvent, "Adjusted", "IMG_1.jpg"))).toBe(editPixels);
    expect(existsSync(path.join(lib, inEvent, "RAW", "IMG_1.xmp"))).toBe(true);
    expect(existsSync(raw) || existsSync(edit) || existsSync(raw.replace(/\.CR3$/, ".xmp"))).toBe(false);

    expect((await call("PATCH", `/sports/seasons/${seasonId}`, { name: "2026 Spring" })).statusCode).toBe(200);
    const renamed = path.join("Sports", "2026 Spring", "2026-03-14 Lions v Tigers");
    expect(await refs(captureId)).toEqual({
      raw: path.join(renamed, "RAW", "IMG_1.CR3"),
      jpeg: path.join(renamed, "Adjusted", "IMG_1.jpg"),
    });
    expect(hash(path.join(lib, renamed, "RAW", "IMG_1.CR3"))).toBe(rawHash);
    expect(await pixels(path.join(lib, renamed, "Adjusted", "IMG_1.jpg"))).toBe(editPixels);
    expect(existsSync(path.join(lib, renamed, "RAW", "IMG_1.xmp"))).toBe(true);

    // Renaming the event (its trip) moves them too.
    expect((await call("PATCH", `/trips/${tripId}`, { name: "Lions v Hawks" })).statusCode).toBe(200);
    const retitled = path.join("Sports", "2026 Spring", "2026-03-14 Lions v Hawks");
    expect(await refs(captureId)).toEqual({
      raw: path.join(retitled, "RAW", "IMG_1.CR3"),
      jpeg: path.join(retitled, "Adjusted", "IMG_1.jpg"),
    });
    expect(hash(path.join(lib, retitled, "RAW", "IMG_1.CR3"))).toBe(rawHash);
    expect(existsSync(path.join(lib, retitled, "RAW", "IMG_1.xmp"))).toBe(true);
  });
});
