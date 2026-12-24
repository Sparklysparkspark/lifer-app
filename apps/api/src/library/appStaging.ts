// Folders a connected app asks Lifer to import are copied here first (Lifer's own data folder, or
// the library when this computer is short of room), then filed by species. Only what Lifer has or
// left out on purpose is cleared away afterwards.
import { existsSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { APP_DATA_DIR, ORIGINALS_DIR, SINGLE_USER_MODE } from "@lifer/core/config.js";
import { pool } from "@lifer/core/db.js";
import { DiskFullError, ensureRoom } from "@lifer/core/lib/freeSpace.js";
import { checkLibraryFolder, libraryUnreachable } from "@lifer/core/lib/libraryFolder.js";
import { log } from "@lifer/core/lib/log.js";
import { isWithinResolved } from "@lifer/core/lib/pathContainment.js";
import { getInstallSetting, setInstallSetting } from "../lib/installSettings.js";
import { moveToSystemTrash, pruneEmptyFolders, removeOriginal } from "../lib/originalsWrite.js";
import { libraryMoving } from "../settings/storageMove.js";
import { computeContentHash } from "../uploads/fileFingerprint.js";
import { isLibraryOnAnotherDrive } from "../uploads/managedFolders.js";
import { walkFiles } from "./walkFiles.js";

export const APP_IMPORTS_DIR = path.join(APP_DATA_DIR, "app-imports");
// In the library: where app imports were staged before, and still are when this computer is short of room.
const LEGACY_DIR = () => path.join(ORIGINALS_DIR, "Imported by apps");
const LEGACY_DONE = "legacy_app_imports_tidied";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Staging folders an import is still filing from.
const inUse = new Set<string>();

/** A new staging folder for the user's copy of `source`, held until releaseStaging: on this
 *  computer, or in the library when only that has room for `bytes`. Throws when neither has. */
export async function stageFolderFor(source: string, userId: string, bytes: number): Promise<string> {
  const elsewhere = await isLibraryOnAnotherDrive();
  const libraryHere = !libraryUnreachable() && existsSync(ORIGINALS_DIR);
  let base = APP_IMPORTS_DIR;
  try {
    await ensureRoom(APP_DATA_DIR, bytes);
  } catch (err) {
    if (!(err instanceof DiskFullError) || !elsewhere || !libraryHere) throw err;
    base = LEGACY_DIR();
  }
  // Each photo moves into the library next, so a nearly full one refuses before anything is copied.
  if (elsewhere && libraryHere) await ensureRoom(ORIGINALS_DIR, bytes);
  const staged = path.join(base, userId, `${path.basename(source)} ${Date.now()}`);
  inUse.add(staged);
  await mkdir(staged, { recursive: true });
  return staged;
}

export const isAppStaging = (dir: string) =>
  isWithinResolved(APP_IMPORTS_DIR, dir) || isWithinResolved(LEGACY_DIR(), dir);

const stemOf = (file: string) => {
  const name = path.basename(file);
  return name.indexOf(".") > 0 ? name.slice(0, name.indexOf(".")) : name;
};
// A shot: its folder and name up to the first dot, which its sidecars share.
const keyOf = (file: string) => path.join(path.dirname(file), stemOf(file));
const isSidecar = (file: string) => path.extname(file).toLowerCase() === ".xmp";

/** Shots under `dir` a set-aside row or an original (anyone's) points at: they stay. */
async function claimedShots(dir: string): Promise<Set<string>> {
  const prefix = dir + path.sep;
  const res = await pool.query<{ path: string }>(
    `SELECT path FROM set_aside_files WHERE starts_with(path, $1) UNION SELECT ref FROM originals WHERE starts_with(ref, $1)`,
    [prefix],
  );
  return new Set(res.rows.map((r) => keyOf(r.path)));
}

/** The user (or, when unknown, one user alone) has these bytes as a photo outside `dir` that
 *  isn't in Lifer's Trash. */
async function inLibraryElsewhere(file: string, dir: string, userId: string | null): Promise<boolean> {
  const res = await pool.query<{ users: number }>(
    `SELECT count(DISTINCT o.user_id)::int AS users FROM originals o LEFT JOIN captures_all c ON c.id = o.capture_id
      WHERE o.content_hash = $1 AND NOT starts_with(o.ref, $2) AND c.deleted_at IS NULL
        AND ($3::uuid IS NULL OR o.user_id = $3)`,
    [await computeContentHash(file), dir + path.sep, userId],
  );
  return res.rows[0].users === 1;
}

/** Deletes the user's staged copies in `root` nothing still needs, then the emptied folders. A
 *  photo goes only when the user has its bytes in Lifer or the import left it out on purpose
 *  (`skipped`: rejects, ignored, already in Lifer); a sidecar once its photo is gone; dotfiles,
 *  which no import reads. Anything else stays. With `minAgeMs`, only files that old. */
export async function tidyStaging(root: string, userId: string, skipped: string[] = [], minAgeMs = 0): Promise<void> {
  if (!isAppStaging(root) || inUse.has(root) || !existsSync(root)) return;
  const claimed = await claimedShots(root);
  const left = new Set(skipped.map(keyOf));
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .filter((f) => !claimed.has(keyOf(f)));
  const old = async (f: string) => {
    const st = await stat(f).catch(() => null);
    return !!st && Date.now() - st.ctimeMs >= minAgeMs;
  };
  // Photos first, so a sidecar sees whether its photo is still here.
  for (const file of files.filter((f) => !isSidecar(f)))
    if (
      (await old(file)) &&
      (path.basename(file).startsWith(".") || left.has(keyOf(file)) || (await inLibraryElsewhere(file, root, userId)))
    )
      await removeOriginal(file);
  for (const file of files.filter(isSidecar)) {
    const photoHere = (await readdir(path.dirname(file)).catch(() => [] as string[])).some(
      (n) => !isSidecar(n) && stemOf(n) === stemOf(file),
    );
    if (!photoHere && (await old(file))) await removeOriginal(file);
  }
  await pruneEmptyFolders(root);
}

/** Lets the staging folder go and tidies it. Never throws. */
export async function releaseStaging(staged: string, userId: string, skipped: string[] = []): Promise<void> {
  inUse.delete(staged);
  await tidyStaging(staged, userId, skipped).catch((err: unknown) =>
    log.warn({ err }, "[app-imports] Couldn't tidy a staging folder"),
  );
}

/** Every user's staging folders, for leftovers a day old (a run cut short by a quit). */
export async function sweepAppImports(maxAgeMs = 24 * 60 * 60_000): Promise<void> {
  for (const base of [APP_IMPORTS_DIR, LEGACY_DIR()])
    for (const userId of (await readdir(base).catch(() => [] as string[])).filter((n) => UUID.test(n)))
      for (const name of await readdir(path.join(base, userId)).catch(() => [] as string[])) {
        const root = path.join(base, userId, name);
        if ((await stat(root).catch(() => null))?.isDirectory()) await tidyStaging(root, userId, [], maxAgeMs);
      }
}

/** Once per install, with the library connected: copies an app import left in the library whose
 *  bytes one user alone has as a photo elsewhere are removed (to the system Trash on the desktop),
 *  then the emptied folders. */
export async function tidyLegacyAppImports(): Promise<void> {
  if (await getInstallSetting(pool, LEGACY_DONE)) return;
  if (libraryMoving() || (await checkLibraryFolder()).problems.some((p) => p.folder === "library")) return;
  const dir = LEGACY_DIR();
  if (existsSync(dir)) {
    const claimed = await claimedShots(dir);
    const copies: string[] = [];
    for await (const { absolutePath } of walkFiles(dir, (d) => UUID.test(path.basename(d))))
      if (!claimed.has(keyOf(absolutePath)) && (await inLibraryElsewhere(absolutePath, dir, null)))
        copies.push(absolutePath);
    let removed = 0;
    for (let i = 0; i < copies.length; i += 200) {
      const batch = copies.slice(i, i + 200);
      // A server has no Trash to send them to.
      await (SINGLE_USER_MODE ? moveToSystemTrash(batch) : Promise.all(batch.map((f) => removeOriginal(f)))).then(
        () => (removed += batch.length),
        (err: unknown) =>
          log.warn({ err, files: batch.slice(0, 5) }, "[app-imports] Couldn't remove old staged copies"),
      );
    }
    if (removed) log.info({ files: removed }, "[app-imports] Old staged copies removed");
    await pruneEmptyFolders(dir);
  }
  await setInstallSetting(pool, LEGACY_DONE, true);
}

/** At startup: the one-time tidy of the old staging folder, then leftovers of runs cut short. */
export function startAppImportTidy(): void {
  void tidyLegacyAppImports()
    .then(() => sweepAppImports())
    .catch((err: unknown) => log.warn({ err }, "[app-imports] Tidying staged imports failed"));
}
