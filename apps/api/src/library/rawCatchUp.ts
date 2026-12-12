// Once per install: imports before 0.13 dropped a RAW with no edited copy, so the folders photos
// were imported in place from are looked at again, in the background. Files Lifer has are skipped.
import path from "node:path";
import { pool } from "@lifer/core/db.js";
import { DATA_DIR } from "@lifer/core/config.js";
import { assertAllowedPath, isDirectory } from "@lifer/core/lib/allowedPaths.js";
import { isWithin } from "@lifer/core/lib/pathContainment.js";
import { log } from "@lifer/core/lib/log.js";
import { getInstallSetting, setInstallSetting } from "../lib/installSettings.js";
import { placesFor } from "../movedPhotos/relink.js";
import { queueInPlace } from "./routes.js";

const DONE = "raw_catch_up_done";

/** Where this user's lone RAWs could be: their trip, watched and added folders, and each folder a
 *  photo was imported in place from (the species folder, for an Adjusted or RAW folder in one).
 *  Never inside Lifer's own library, outermost only. */
export async function catchUpFolders(userId: string): Promise<string[]> {
  const places = await placesFor(userId);
  const { rows } = await pool.query<{ dir: string }>(
    `SELECT DISTINCT regexp_replace(ref, '[/\\\\][^/\\\\]*$', '') AS dir FROM originals
      WHERE user_id = $1 AND ref_type = 'path' AND NOT managed`,
    [userId],
  );
  const imported = rows.map(({ dir }) => (/^(raws?|adjusted)$/i.test(path.basename(dir)) ? path.dirname(dir) : dir));
  const candidates = [...new Set([...places.trips, ...places.watched, ...places.chosen, ...imported])].filter(
    (f) => !isWithin(DATA_DIR, f),
  );
  const outermost = candidates.filter((f) => !candidates.some((o) => o !== f && isWithin(o, f)));
  const found: string[] = [];
  for (const folder of outermost) {
    try {
      if (await isDirectory(folder)) found.push(assertAllowedPath(folder));
    } catch {
      // A server only imports inside its allowed folders.
    }
  }
  return found;
}

export async function queueRawCatchUp(): Promise<void> {
  if (await getInstallSetting(pool, DONE)) return;
  const users = await pool.query<{ id: string }>(`SELECT id FROM users`);
  for (const { id } of users.rows) {
    const folders = await catchUpFolders(id);
    if (folders.length) {
      log.info({ folders: folders.length }, "[raw-catch-up] looking again for RAWs with no edited copy");
      await queueInPlace(id, folders);
    }
  }
  await setInstallSetting(pool, DONE, true);
}
