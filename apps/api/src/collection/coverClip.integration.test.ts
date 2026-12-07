// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Video covers: the default loop, rendering in the background, edits, sync and clean-up.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  const base = `${process.env.TMPDIR ?? "/tmp"}/lifer-coverclip-${process.pid}`;
  process.env.APP_DATA_DIR = `${base}/app`;
  return { base, user: "" };
});

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000901";
const OTHER = "eeeeeeee-0000-4000-8000-000000000902";
const SPECIES = "eeeeeeee-0000-4000-8000-00000000090a";

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: env.user, email: "clip@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});

describe.skipIf(!url)("video cover loops", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let idle: () => Promise<void>;
  let files: (key: string) => { mp4: string; poster: string };
  let ffmpeg: string;
  // Whether a render carries an audio track (ffmpeg -i lists the streams, then exits with an error).
  const hasAudio = (file: string) => {
    try {
      execFileSync(ffmpeg, ["-hide_banner", "-i", file], { stdio: "pipe" });
    } catch (err) {
      return /Audio:/.test(String((err as { stderr?: Buffer }).stderr));
    }
    return false;
  };
  const ids = { video: "", photo: "" };

  const call = (method: "GET" | "PATCH", route: string, payload?: unknown) =>
    app.inject({ method, url: route, payload: payload as object });
  const mark = async () =>
    (
      await db.query(
        `SELECT us.cover_clip_start::float AS start, us.cover_clip_end::float AS end, r.key
         FROM user_species us LEFT JOIN cover_clip_renders r USING (user_id, species_id)
         WHERE us.user_id = $1 AND us.species_id = $2`,
        [USER, SPECIES],
      )
    ).rows[0];

  async function addCapture(kind: "image" | "video", preview: string | null) {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at) VALUES ($1, $2, gen_random_uuid()::text, now()) RETURNING id`,
      [USER, SPECIES],
    );
    const p = await db.query<{ id: string }>(
      `INSERT INTO photos (capture_id, display_path, thumb_path, kind, duration_seconds, preview_path)
       VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp', $2, $3, $4) RETURNING id`,
      [c.rows[0].id, kind, kind === "video" ? 8 : null, preview],
    );
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, c.rows[0].id]);
    return p.rows[0].id;
  }

  async function cleanup() {
    await db.query(`DELETE FROM user_species WHERE user_id = ANY($1::uuid[])`, [[USER, OTHER]]);
    await db.query(`DELETE FROM captures_all WHERE user_id = ANY($1::uuid[])`, [[USER, OTHER]]);
    await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[USER, OTHER]]);
  }

  beforeAll(async () => {
    env.user = USER;
    mkdirSync(env.base, { recursive: true });
    // A portrait 8 s clip, as a phone films one.
    const clip = path.join(env.base, "portrait.mp4");
    ffmpeg = createRequire(import.meta.url)("ffmpeg-static") as string;
    execFileSync(ffmpeg, [
      ...["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=360x640:rate=30"],
      ...["-f", "lavfi", "-i", "sine=frequency=440", "-t", "8"],
      ...["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", clip],
    ]);
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash) VALUES ($1, 'clip@test', 'x'), ($2, 'clip2@test', 'x')`,
      [USER, OTHER],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 920901, 'Testus loopus', 'Loop Bird', 'aves') ON CONFLICT (id) DO NOTHING`,
      [SPECIES],
    );
    ids.video = await addCapture("video", clip);
    ids.photo = await addCapture("image", null);
    await db.query(
      `INSERT INTO user_species (user_id, species_id, state, first_collected) VALUES ($1, $2, 'collected', CURRENT_DATE)`,
      [USER, SPECIES],
    );

    const { collectionRoutes } = await import("./routes.js");
    const clips = await import("./coverClip.js");
    idle = clips.coverClipsIdle;
    files = clips.coverClipFiles;
    app = Fastify();
    await app.register(collectionRoutes, { prefix: "/api" });
    await app.register(clips.coverClipRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await idle?.();
    if (db) {
      await cleanup();
      await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(env.base, { recursive: true, force: true });
  });

  it("a video cover gets a loop from its poster frame, rendered in the background", async () => {
    expect((await call("PATCH", `/api/species/${SPECIES}/cover`, { photoId: ids.video })).statusCode).toBe(200);
    expect(await mark()).toMatchObject({ start: 1, end: 5 });
    await idle();
    const { key } = await mark();
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(existsSync(files(key).mp4) && existsSync(files(key).poster)).toBe(true);
    // Silent unless the person keeps the sound.
    expect(hasAudio(files(key).mp4)).toBe(false);

    const video = await call("GET", `/api/cover-clips/${key}/video`);
    expect(video.statusCode).toBe(200);
    expect(video.headers["content-type"]).toBe("video/mp4");
    const poster = await call("GET", `/api/cover-clips/${key}/poster`);
    expect(poster.statusCode).toBe(200);
    expect(poster.headers["content-type"]).toBe("image/webp");
    // Portrait in, a card-sized square out.
    expect(await sharp(poster.rawPayload).metadata()).toMatchObject({ width: 480, height: 480 });
  }, 60_000);

  it("another account can't read the loop", async () => {
    const { key } = await mark();
    env.user = OTHER;
    try {
      expect((await call("GET", `/api/cover-clips/${key}/video`)).statusCode).toBe(404);
    } finally {
      env.user = USER;
    }
  });

  it("checks the loop's length, and re-renders an edit, dropping the old files", async () => {
    const before = (await mark()).key;
    const crop = { x: 0, y: 30, size: 100 };
    expect(
      (await call("PATCH", `/api/species/${SPECIES}/card-crop`, { ...crop, clipStart: 0, clipEnd: 16 })).statusCode,
    ).toBe(400);
    expect((await call("PATCH", `/api/species/${SPECIES}/card-crop`, { ...crop, clipStart: 2 })).statusCode).toBe(400);
    expect(
      (await call("PATCH", `/api/species/${SPECIES}/card-crop`, { ...crop, clipStart: 9, clipEnd: 11 })).statusCode,
    ).toBe(400);
    expect(
      (await call("PATCH", `/api/species/${SPECIES}/card-crop`, { ...crop, clipStart: 2, clipEnd: 5 })).statusCode,
    ).toBe(200);
    await idle();
    const after = await mark();
    expect(after).toMatchObject({ start: 2, end: 5 });
    expect(after.key).not.toBe(before);
    expect(existsSync(files(after.key).mp4)).toBe(true);
    expect(existsSync(files(before).mp4)).toBe(false);
  }, 60_000);

  it("Keep sound renders the loop with its audio", async () => {
    const crop = { x: 0, y: 30, size: 100, clipStart: 2, clipEnd: 5 };
    expect((await call("PATCH", `/api/species/${SPECIES}/card-crop`, { ...crop, clipSound: true })).statusCode).toBe(
      200,
    );
    await idle();
    const loud = (await mark()).key;
    expect(hasAudio(files(loud).mp4)).toBe(true);
    expect((await call("PATCH", `/api/species/${SPECIES}/card-crop`, { ...crop, clipSound: false })).statusCode).toBe(
      200,
    );
    await idle();
    expect(hasAudio(files((await mark()).key).mp4)).toBe(false);
    expect(existsSync(files(loud).mp4)).toBe(false);
  }, 60_000);

  it("a sync without a loop keeps this side's; a whole range replaces it", async () => {
    const { upsertUserSpecies, listUserSpecies } = await import("../sync/changes.js");
    const { pool } = await import("@lifer/core/db.js");
    const [row] = await listUserSpecies(pool, USER);
    expect(row.coverClipKey).toBe((await mark()).key);
    await upsertUserSpecies(pool, USER, [{ ...row, coverClipStart: undefined, coverClipEnd: undefined }], {
      mirrored: false,
    });
    expect(await mark()).toMatchObject({ start: 2, end: 5 });
    await upsertUserSpecies(pool, USER, [{ ...row, coverClipStart: 3, coverClipEnd: 2 }], { mirrored: false });
    expect(await mark()).toMatchObject({ start: 2, end: 5 });
    await upsertUserSpecies(pool, USER, [{ ...row, coverClipStart: 0, coverClipEnd: 3 }], { mirrored: false });
    expect(await mark()).toMatchObject({ start: 0, end: 3 });
    // Keep sound travels too, and a sender that leaves it out keeps this side's.
    await upsertUserSpecies(pool, USER, [{ ...row, coverClipSound: true }], { mirrored: false });
    expect((await listUserSpecies(pool, USER))[0].coverClipSound).toBe(true);
    await upsertUserSpecies(pool, USER, [{ ...row, coverClipSound: undefined }], { mirrored: false });
    expect((await listUserSpecies(pool, USER))[0].coverClipSound).toBe(true);
  });

  it("a photo cover has no loop, and the old loop's files go", async () => {
    const { key } = await mark();
    expect((await call("PATCH", `/api/species/${SPECIES}/cover`, { photoId: ids.photo })).statusCode).toBe(200);
    await idle();
    expect(await mark()).toMatchObject({ start: null, end: null, key: null });
    expect(existsSync(files(key).mp4)).toBe(false);
    expect(
      (await call("PATCH", `/api/species/${SPECIES}/card-crop`, { x: 0, y: 0, size: 50, clipStart: 0, clipEnd: 2 }))
        .statusCode,
    ).toBe(400);
  }, 60_000);

  it("a video cover Lifer picked itself, never framed, still gets the default loop", async () => {
    await db.query(
      `UPDATE user_species SET cover_photo_id = $3, cover_clip_start = NULL, cover_clip_end = NULL,
         cover_clip_sound = false WHERE user_id = $1 AND species_id = $2`,
      [USER, SPECIES, ids.video],
    );
    const { coverClipsLater } = await import("./coverClip.js");
    coverClipsLater(USER);
    await idle();
    const { key } = await mark();
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(existsSync(files(key).mp4)).toBe(true);
  }, 60_000);
});
