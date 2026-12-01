// Swaps a species' main photo for its first gallery photo that isn't blocklisted or excluded, or
// clears it when there's none. Its main-photo vectors are deleted so the backfills recompute them.
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { pool } from "@lifer/core/db.js";
import { APP_DATA_DIR } from "@lifer/core/config.js";

export async function replaceMainPhoto(speciesId: string, exclude: string[] = []): Promise<"promoted" | "cleared"> {
  const sp = (
    await pool.query<{ reference_display_path: string | null; reference_thumb_path: string | null }>(
      `SELECT reference_display_path, reference_thumb_path FROM species WHERE id = $1`,
      [speciesId],
    )
  ).rows[0];
  const next = (
    await pool.query<{
      photo_url: string;
      credit: string;
      license: string;
      display_path: string | null;
      thumb_path: string | null;
    }>(
      `SELECT p.photo_url, p.credit, p.license, p.display_path, p.thumb_path FROM species_reference_photos p
       WHERE p.species_id = $1 AND p.photo_url <> ALL($2::text[])
         AND NOT EXISTS (SELECT 1 FROM reference_photo_blocklist b WHERE b.photo_url = p.photo_url)
       ORDER BY p.sort_order`,
      [speciesId, exclude],
    )
  ).rows.find((p) => p.display_path && existsSync(p.display_path) && p.thumb_path && existsSync(p.thumb_path));
  // A main photo can point at a gallery photo's file; copying over it would overwrite that photo.
  const own = (p: string | null | undefined, dir: string) =>
    p && !path.basename(p).startsWith("gallery-") ? p : path.join(APP_DATA_DIR, dir, `${speciesId}.webp`);
  const display = own(sp?.reference_display_path, "reference-display");
  const thumb = own(sp?.reference_thumb_path, "reference-thumb");
  let result: "promoted" | "cleared";
  if (next) {
    mkdirSync(path.dirname(display), { recursive: true });
    mkdirSync(path.dirname(thumb), { recursive: true });
    copyFileSync(next.display_path!, display);
    copyFileSync(next.thumb_path!, thumb);
    await pool.query(
      `UPDATE species SET reference_photo = $2, reference_credit = $3, reference_license = $4,
         reference_display_path = $5, reference_thumb_path = $6, reference_focal_x = NULL, reference_focal_y = NULL
       WHERE id = $1`,
      [speciesId, next.photo_url, next.credit, next.license, display, thumb],
    );
    result = "promoted";
  } else {
    for (const p of [sp?.reference_display_path, sp?.reference_thumb_path])
      if (p && !path.basename(p).startsWith("gallery-")) rmSync(p, { force: true });
    await pool.query(
      `UPDATE species SET reference_photo = NULL, reference_credit = NULL, reference_license = NULL,
         reference_display_path = NULL, reference_thumb_path = NULL, reference_focal_x = NULL, reference_focal_y = NULL
       WHERE id = $1`,
      [speciesId],
    );
    result = "cleared";
  }
  await pool.query(`DELETE FROM species_reference_embeddings WHERE species_id = $1`, [speciesId]);
  await pool.query(`DELETE FROM id_model_reference_embeddings WHERE species_id = $1`, [speciesId]);
  return result;
}
