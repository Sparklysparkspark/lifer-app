// Once per install: imports before 0.13 dropped a RAW with no edited copy, so the folders photos
// were imported in place from are looked at again, in the background. Files Lifer has are skipped.
import path from "node:path";
import { pool } from "@lifer/core/db.js";
import { DATA_DIR } from "@lifer/core/config.js";
import { allowedRootFor, assertAllowedPath } from "@lifer/core/lib/allowedPaths.js";
import { isWithin } from "@lifer/core/lib/pathContainment.js";
import { log } from "@lifer/core/lib/log.js";
import { getInstallSetting, setInstallSetting } from "../lib/installSettings.js";
import { insideFolderSql } from "../lib/libraryRecords.js";
import { queueInPlace } from "./routes.js";

const DONE = "raw_catch_up_done";

/** Where this user's lone RAWs could be: each folder a photo was imported in place from (the
 *  species folder, for an Adjusted or RAW folder in one), and the folder of a trip that holds such
 *  photos, so a species folder of only RAWs beside them is found too. Never inside Lifer's own
 *  library, outermost only. Folders not plugged in now are queued too: the queue waits for them. */
export async function catchUpFolders(userId: string): Promise<string[]> {
  const { rows } = await pool.query<{ dir: string }>(
    `SELECT DISTINCT regexp_replace(ref, '[/\\\\][^/\\\\]*$', '') AS dir FROM originals
      WHERE user_id = $1 AND ref_type = 'path' AND NOT managed
     UNION
     SELECT f FROM trips t CROSS JOIN LATERAL (SELECT COALESCE(t.destination_folder, t.source_folder) AS f) x
      WHERE t.user_id = $1 AND EXISTS (
        SELECT 1 FROM originals o WHERE o.user_id = $1 AND o.ref_type = 'path' AND NOT o.managed
          AND ${insideFolderSql("f", "o.ref")})`,
    [userId],
  );
  const candidates = new Set(
    rows
      .map(({ dir }) => (/^(raws?|adjusted)$/i.test(path.basename(dir)) ? path.dirname(dir) : dir))
      .filter((f) => !isWithin(DATA_DIR, f)),
  );
  const outermost = [...candidates].filter((f) => {
    for (let p = f, up = path.dirname(p); up !== p; p = up, up = path.dirname(p)) if (candidates.has(up)) return false;
    return true;
  });
  const allowed: string[] = [];
  for (const folder of outermost) {
    try {
      allowed.push(assertAllowedPath(folder));
    } catch {
      // A server only imports inside its allowed folders; one inside them that's unplugged waits in the queue.
      if (allowedRootFor(folder)) allowed.push(path.resolve(folder));
    }
  }
  return allowed;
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
