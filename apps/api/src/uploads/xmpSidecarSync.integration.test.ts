// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// A Lightroom photo kept in step gets no in-file or sidecar write; any other photo still does.
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const DIR = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  const dir = `${process.env.TMPDIR ?? "/tmp"}/lifer-xmp-lightroom-test`;
  process.env.DATA_DIR = dir;
  process.env.APP_DATA_DIR = `${dir}/app`;
  process.env.LIFER_CACHE_DIR = `${dir}/app`;
  return dir;
});

const url = process.env.TEST_DATABASE_URL;
const USER = "abcdabcd-0000-4000-8000-0000000a7d01";
const CATALOG = "lrm2-03-catalog";

describe.skipIf(!url)("file writes and Lightroom scopes", () => {
  let db: pg.Pool;
  const photos: Record<"inScope" | "outside", { id: string; file: string }> = {} as never;

  async function cleanup() {
    await db.query(`DELETE FROM lightroom_catalogs WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE capture_id IN (SELECT id FROM captures_all WHERE user_id = $1)`, [
      USER,
    ]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
  }
  async function fileFields(file: string) {
    const { readExifTags } = await import("./exif.js");
    const t = (await readExifTags(file)) as unknown as { Subject?: string[]; Rating?: number };
    return { subject: t.Subject ?? [], rating: t.Rating };
  }

  beforeAll(async () => {
    rmSync(DIR, { recursive: true, force: true });
    mkdirSync(DIR, { recursive: true });
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'lrm2-03@test', 'x')`, [USER]);
    for (const name of ["inScope", "outside"] as const) {
      const file = path.join(DIR, `${name}.jpg`);
      await sharp({ create: { width: 16, height: 16, channels: 3, background: "#375" } })
        .jpeg()
        .toFile(file);
      const id = (
        await db.query<{ id: string }>(
          `INSERT INTO captures_all (user_id, domain, fingerprint, tags, quality_rating) VALUES ($1, 'general', $2, '{heron}', 4) RETURNING id`,
          [USER, `lrm2-03-${name}`],
        )
      ).rows[0].id;
      await db.query(
        `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, content_hash, file_size)
         VALUES ($1, 'jpeg', 'path', $2, true, $3, 1)`,
        [id, file, `lrm2-03-${name}`],
      );
      photos[name] = { id, file };
    }
    await db.query(
      `INSERT INTO lightroom_catalogs (user_id, catalog_uuid, path, keep_in_step) VALUES ($1, $2, '/x.lrcat', true)`,
      [USER, CATALOG],
    );
    await db.query(
      `INSERT INTO lightroom_photos (user_id, catalog_uuid, capture_id, image_uuid, path) VALUES ($1, $2, $3, 'img-1', $4)`,
      [USER, CATALOG, photos.inScope.id, photos.inScope.file],
    );
  }, 60_000);

  afterAll(async () => {
    if (db) {
      await cleanup();
      await db.end();
    }
    const { closeExiftool } = await import("./exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(DIR, { recursive: true, force: true });
  });

  it("leaves a Lightroom photo's file alone and still writes one outside every scope", async () => {
    const { syncCaptureXmpSidecars, captureWriteData } = await import("./xmpSidecarSync.js");
    expect(await captureWriteData(USER, photos.inScope.id)).toBeNull();
    for (const p of Object.values(photos)) await syncCaptureXmpSidecars(USER, p.id);

    expect(await fileFields(photos.inScope.file)).toEqual({ subject: [], rating: undefined });
    const outside = await fileFields(photos.outside.file);
    expect(outside.subject).toContain("heron");
    expect(outside.rating).toBe(4);
  });

  it("writes into a Lightroom photo's file when its catalogue isn't kept in step", async () => {
    const { syncCaptureXmpSidecars } = await import("./xmpSidecarSync.js");
    await db.query(`UPDATE lightroom_catalogs SET keep_in_step = false WHERE user_id = $1`, [USER]);
    await syncCaptureXmpSidecars(USER, photos.inScope.id);
    expect((await fileFields(photos.inScope.file)).subject).toContain("heron");
  });
});
