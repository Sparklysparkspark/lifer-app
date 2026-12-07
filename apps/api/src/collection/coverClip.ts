// A video cover's loop: a few seconds of the video, cut to the card crop, rendered in the background
// to APP_DATA_DIR/cover-clip as <key>.mp4 plus <key>.webp (its first frame). The key hashes
// everything the render depends on, so a changed range, crop or cover is a new file, and a card is
// only ever handed a loop that matches its cover today.
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { APP_DATA_DIR } from "@lifer/core/config.js";
import { log } from "@lifer/core/lib/log.js";
import { renderCoverClip } from "@lifer/core/uploads/image.js";
import { rename } from "@lifer/core/lib/retryRename.js";
import { requireScope } from "../auth/session.js";
import { sendCachedImage, statFile } from "../lib/cachedFile.js";
import { withSchemas } from "../lib/schema.js";
import { resolveOriginal, sendRangeableFile } from "../photos/routes.js";
import { COVER_CLIP_END, COVER_CLIP_START, COVER_CLIP_WANT } from "./coverClipSql.js";

const dir = () => path.join(APP_DATA_DIR, "cover-clip");
export const coverClipFiles = (key: string) => ({
  mp4: path.join(dir(), `${key}.mp4`),
  poster: path.join(dir(), `${key}.webp`),
});
const KEY = /^[0-9a-f]{32}$/;

async function removeRender(key: string | null): Promise<void> {
  if (!key) return;
  const f = coverClipFiles(key);
  await Promise.all([rm(f.mp4, { force: true }), rm(f.poster, { force: true })]);
}

// Renders that failed (an unreadable video), not tried again until the next start.
const failed = new Set<string>();

interface Pending {
  user_id: string;
  species_id: string;
  have: string | null;
  want: string | null;
  photo_id: string | null;
  preview_path: string | null;
  start: number | null;
  end: number | null;
  x: number | null;
  y: number | null;
  size: number | null;
  sound: boolean;
}

/** The video to cut from: its playable copy when it has one (also a RAW clip's proxy), else the original. */
async function sourceOf(row: Pending): Promise<string | null> {
  if (row.preview_path && (await statFile(row.preview_path))) return row.preview_path;
  const original = await resolveOriginal(row.photo_id!, row.user_id, "video");
  // A drive that isn't connected: the poster shows until a later pass finds it.
  if (!original?.connected || !original.ref || !(await statFile(original.ref))) return null;
  return original.ref;
}

async function renderOne(row: Pending): Promise<void> {
  const want = row.want!;
  if (failed.has(want)) return;
  const input = await sourceOf(row);
  if (!input) return;
  const out = coverClipFiles(want);
  const tmp = { mp4: `${out.mp4}.tmp`, poster: `${out.poster}.tmp` };
  try {
    await renderCoverClip(input, tmp.mp4, tmp.poster, {
      start: row.start!,
      end: row.end!,
      crop: row.x != null && row.y != null && row.size != null ? { x: row.x, y: row.y, size: row.size } : null,
      sound: row.sound,
    });
    await rename(tmp.mp4, out.mp4);
    await rename(tmp.poster, out.poster);
  } catch (err) {
    failed.add(want);
    await Promise.all([rm(tmp.mp4, { force: true }), rm(tmp.poster, { force: true })]);
    log.warn(`[cover-clip] couldn't render the loop for species ${row.species_id}: ${String(err)}`);
    return;
  }
  // Recorded only if the mark still wants this loop; an edit meanwhile queued its own pass.
  const res = await pool.query(
    `INSERT INTO cover_clip_renders (user_id, species_id, key)
     SELECT us.user_id, us.species_id, $3 FROM user_species us LEFT JOIN photos p ON p.id = us.cover_photo_id
     WHERE us.user_id = $1 AND us.species_id = $2 AND ${COVER_CLIP_WANT} = $3
     ON CONFLICT (user_id, species_id) DO UPDATE SET key = EXCLUDED.key`,
    [row.user_id, row.species_id, want],
  );
  await removeRender(res.rowCount ? row.have : want);
}

/** Brings every loop (one user's, or everyone's) in line with its mark: renders the new, drops the old. */
export async function syncCoverClips(userId: string | null): Promise<void> {
  const res = await pool.query<Pending>(
    `SELECT us.user_id, us.species_id, ccr.key AS have, ${COVER_CLIP_WANT} AS want, p.id AS photo_id, p.preview_path,
       ${COVER_CLIP_START}::float8 AS start, ${COVER_CLIP_END}::float8 AS end,
       us.card_crop_x::float8 AS x, us.card_crop_y::float8 AS y, us.card_crop_size::float8 AS size,
       us.cover_clip_sound AS sound
     FROM user_species us
     LEFT JOIN photos p ON p.id = us.cover_photo_id
     LEFT JOIN cover_clip_renders ccr ON ccr.user_id = us.user_id AND ccr.species_id = us.species_id
     WHERE ($1::uuid IS NULL OR us.user_id = $1) AND ccr.key IS DISTINCT FROM ${COVER_CLIP_WANT}`,
    [userId],
  );
  for (const row of res.rows) {
    if (row.want) await renderOne(row);
    else {
      await pool.query(`DELETE FROM cover_clip_renders WHERE user_id = $1 AND species_id = $2 AND key = $3`, [
        row.user_id,
        row.species_id,
        row.have,
      ]);
      await removeRender(row.have);
    }
  }
}

/** Deletes files no mark points at: left by a removed mark, a purged photo or a stopped render. */
async function sweep(): Promise<void> {
  const names = await readdir(dir()).catch(() => [] as string[]);
  if (names.length === 0) return;
  const keep = new Set(
    (await pool.query<{ key: string }>(`SELECT key FROM cover_clip_renders`)).rows.map((r) => r.key),
  );
  await Promise.all(
    names.filter((n) => !keep.has(n.split(".")[0]!)).map((n) => rm(path.join(dir(), n), { force: true })),
  );
}

const ALL = "*";
const queued = new Set<string>();
let running: Promise<void> | null = null;

/** Queues a pass for one user (null: everyone, with a sweep of stray files first). One pass runs at
 *  a time, so hundreds of video covers render one after another instead of all at once. */
export function coverClipsLater(userId: string | null): void {
  queued.add(userId ?? ALL);
  running ??= (async () => {
    while (queued.size > 0) {
      const next = queued.has(ALL) ? ALL : queued.values().next().value!;
      queued.delete(next);
      if (next === ALL) queued.clear();
      try {
        if (next === ALL) await sweep();
        await syncCoverClips(next === ALL ? null : next);
      } catch (err) {
        log.warn(`[cover-clip] pass failed: ${String(err)}`);
      }
    }
  })().finally(() => {
    running = null;
  });
}

/** Waits for queued passes; for tests. */
export const coverClipsIdle = async (): Promise<void> => {
  while (running) await running;
};

export async function coverClipRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  const options = {
    preValidation: requireScope("photos.read", ["companion"]),
    schema: { params: Type.Object({ key: Type.String({ pattern: "^[0-9a-f]{32}$" }) }) },
  };
  // A key names one render forever, so a copy never goes stale; the user check keeps it private.
  const owned = async (userId: string, key: string) =>
    KEY.test(key) &&
    (await pool.query(`SELECT 1 FROM cover_clip_renders WHERE user_id = $1 AND key = $2`, [userId, key])).rowCount! > 0;
  const IMMUTABLE = "private, max-age=31536000, immutable";

  app.get("/cover-clips/:key/video", options, async (request, reply) => {
    const { key } = request.params;
    const file = coverClipFiles(key).mp4;
    const st = (await owned(request.user!.id, key)) ? await statFile(file) : null;
    if (!st) return reply.code(404).send({ error: "No cover loop" });
    return sendRangeableFile(request, reply, file, st, "video/mp4");
  });

  app.get("/cover-clips/:key/poster", options, async (request, reply) => {
    const { key } = request.params;
    const file = coverClipFiles(key).poster;
    const st = (await owned(request.user!.id, key)) ? await statFile(file) : null;
    if (!st) return reply.code(404).send({ error: "No cover loop" });
    return sendCachedImage(request, reply, file, st, { cacheControl: IMMUTABLE });
  });
}
