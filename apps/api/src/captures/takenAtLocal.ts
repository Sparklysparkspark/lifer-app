// The camera's wall clock for day, month and year SQL. taken_at is that clock stored as UTC, unless
// the file named its zone: then taken_at is the true instant and taken_at_offset_minutes moves it
// back to the camera's clock (migration 227).
import { pool, withTransaction } from "@lifer/core/db.js";
import { log } from "@lifer/core/lib/log.js";
import { captureTimeFromTags, readExifTags, type ExtractedExif } from "../uploads/exif.js";
import { resolveOriginalPaths } from "../storageVolumes/resolve.js";

/** SQL for a capture's wall-clock time, as a timestamptz read in UTC like taken_at. */
export const takenAtLocal = (alias: string) =>
  `(${alias}.taken_at + make_interval(mins => COALESCE(${alias}.taken_at_offset_minutes, 0)))`;

/** Each species' earliest photo day on the camera (primary or secondary tag), recordings aside:
 *  what first_collected comes from. Takes the user id and a uuid[] of species. */
export const firstDaysSql = (
  user: string,
  species: string,
) => `SELECT e.species_id, min(${takenAtLocal("c")})::date AS first
  FROM library_captures c
  CROSS JOIN LATERAL (SELECT c.species_id UNION SELECT cs.species_id FROM capture_species cs WHERE cs.capture_id = c.id) e
  WHERE c.user_id = ${user} AND e.species_id = ANY(${species}::uuid[]) AND c.taken_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.id = c.current_photo_id AND p.kind = 'audio')
  GROUP BY e.species_id`;

/** The offset to store at import: only a zoned time has one. */
export function takenAtOffsetMinutes(exif: Pick<ExtractedExif, "takenAt" | "localTakenAt" | "takenAtZoned">) {
  if (!exif.takenAtZoned || !exif.takenAt || !exif.localTakenAt) return null;
  return Math.round((exif.localTakenAt.getTime() - exif.takenAt.getTime()) / 60_000);
}

const BATCH = 200;

/** Fills the offset of zoned photos imported before it was stored, from each file's EXIF. Safe to
 *  rerun: it only picks up rows still missing it. A file on a disconnected drive waits for the
 *  next start. Also clears a zoned flag the file doesn't back up. */
export async function backfillTakenAtOffsets(): Promise<void> {
  let after = "00000000-0000-0000-0000-000000000000";
  let filled = 0;
  for (;;) {
    const batch = await pool.query<{
      id: string;
      ref: string;
      volume_id: string | null;
      volume_relative_path: string | null;
    }>(
      `SELECT DISTINCT ON (c.id) c.id, o.ref, o.volume_id, o.volume_relative_path
       FROM captures_all c JOIN originals o ON o.capture_id = c.id
       WHERE c.taken_at_zoned AND c.taken_at_offset_minutes IS NULL AND c.taken_at IS NOT NULL AND c.id > $1
       ORDER BY c.id, (o.kind = 'raw')
       LIMIT ${BATCH}`,
      [after],
    );
    if (batch.rows.length === 0) break;
    after = batch.rows[batch.rows.length - 1].id;
    const paths = await resolveOriginalPaths(batch.rows);
    for (const [i, row] of batch.rows.entries()) {
      const path = paths[i].path;
      if (!path) continue;
      try {
        const time = captureTimeFromTags(await readExifTags(path));
        if (!time) continue;
        const offset = time.zoned
          ? Math.round((Date.parse(`${time.wallClock}Z`) - time.takenAt.getTime()) / 60_000)
          : 0;
        if (!Number.isFinite(offset)) continue;
        await withTransaction(async (client) => {
          const before = await client.query<{ user_id: string; species: string[]; day: string }>(
            `SELECT c.user_id, c.taken_at::date::text AS day,
                    array(SELECT c.species_id UNION SELECT cs.species_id FROM capture_species cs WHERE cs.capture_id = c.id) AS species
             FROM captures_all c WHERE c.id = $1`,
            [row.id],
          );
          await client.query(
            `UPDATE captures_all SET taken_at_offset_minutes = $2, taken_at_zoned = $3 WHERE id = $1`,
            [row.id, offset, time.zoned],
          );
          // A first-seen day taken from this photo's UTC day moves to the camera's day.
          const b = before.rows[0];
          if (b?.species.length) {
            await client.query(
              `UPDATE user_species us SET first_collected = f.first FROM (${firstDaysSql("$1", "$2")}) f
               WHERE us.user_id = $1 AND us.species_id = f.species_id AND us.first_collected = $3::date
                 AND f.first <> us.first_collected`,
              [b.user_id, b.species, b.day],
            );
          }
        });
        filled++;
      } catch (err) {
        // Missing or unreadable: tried again at the next start.
        log.debug({ path, err: err instanceof Error ? err.message : err }, "Couldn't read a photo's time zone");
      }
    }
  }
  if (filled > 0) log.info({ filled }, "Filled in photos' time zone offsets");
}
