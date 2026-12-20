// Folders a connected app asks Lifer to import are copied here first (Lifer's own data folder, never
// the library), then filed by species. Whatever no photo still needs is cleared away afterwards.
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rmdir, stat } from "node:fs/promises";
import path from "node:path";
import { APP_DATA_DIR, ORIGINALS_DIR } from "@lifer/core/config.js";
import { pool } from "@lifer/core/db.js";
import { libraryFolderStatus } from "@lifer/core/lib/libraryFolder.js";
import { log } from "@lifer/core/lib/log.js";
import { isWithinResolved } from "@lifer/core/lib/pathContainment.js";
import { getInstallSetting, setInstallSetting } from "../lib/installSettings.js";
import { createSidecarFile, moveToSystemTrash, pruneEmptyFolders, removeOriginal } from "../lib/originalsWrite.js";
import { libraryMoving } from "../settings/storageMove.js";
import { computeContentHash } from "../uploads/fileFingerprint.js";
import { walkFiles } from "./walkFiles.js";

export const APP_IMPORTS_DIR = path.join(APP_DATA_DIR, "app-imports");
// Where app imports were staged before, inside the library.
const LEGACY_DIR = () => path.join(ORIGINALS_DIR, "Imported by apps");
const LEGACY_DONE = "legacy_app_imports_tidied";
// The app's folder a staging folder was copied from, so a staged file is deleted only while the app still has it.
const SOURCE_FILE = ".lifer-source";
const DAY_MS = 24 * 60 * 60_000;

// Staging folders an import is still filing from.
const inUse = new Set<string>();

/** A new staging folder for `source`, held until releaseStaging. */
export async function stageFolderFor(source: string): Promise<string> {
  const staged = path.join(APP_IMPORTS_DIR, `${path.basename(source)} ${Date.now()}`);
  inUse.add(staged);
  await mkdir(staged, { recursive: true });
  await createSidecarFile(path.join(staged, SOURCE_FILE), source);
  return staged;
}

export const isAppStaging = (dir: string) => isWithinResolved(APP_IMPORTS_DIR, dir);

/** Stems of files a set-aside row or an original points at under `dir`: their sidecars and RAW
 *  twins share the stem, so they stay too. */
async function claimedStems(dir: string): Promise<Set<string>> {
  const prefix = dir + path.sep;
  const res = await pool.query<{ path: string }>(
    `SELECT path FROM set_aside_files WHERE starts_with(path, $1) UNION SELECT ref FROM originals WHERE starts_with(ref, $1)`,
    [prefix],
  );
  return new Set(res.rows.map((r) => stemOf(r.path)));
}
const stemOf = (file: string) => {
  const name = path.basename(file);
  return name.indexOf(".") > 0 ? name.slice(0, name.indexOf(".")) : name;
};

/** Lifer has these bytes as a photo outside `dir` that isn't in its Trash. */
async function inLibraryElsewhere(file: string, dir: string): Promise<boolean> {
  const res = await pool.query(
    `SELECT 1 FROM originals o LEFT JOIN captures_all c ON c.id = o.capture_id
      WHERE o.content_hash = $1 AND NOT starts_with(o.ref, $2) AND c.deleted_at IS NULL LIMIT 1`,
    [await computeContentHash(file), dir + path.sep],
  );
  return res.rows.length > 0;
}

/** Deletes the staged copies in `root` nothing still needs, then the emptied folders. A copy goes
 *  only while the app's folder still has the same file or Lifer has its bytes; with `sweepAfterMs`,
 *  leftovers that old go too, the unproven ones to the system Trash. */
export async function tidyStaging(root: string, sweepAfterMs: number | null = null): Promise<void> {
  if (!isAppStaging(root) || inUse.has(root) || !existsSync(root)) return;
  const source = await readFile(path.join(root, SOURCE_FILE), "utf8").catch(() => null);
  const claimed = await claimedStems(root);
  const unproven: string[] = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (!entry.isFile() || file === path.join(root, SOURCE_FILE) || claimed.has(stemOf(file))) continue;
    const st = await stat(file).catch(() => null);
    if (!st || (sweepAfterMs != null && Date.now() - st.ctimeMs < sweepAfterMs)) continue;
    const app = source ? await stat(path.join(source, path.relative(root, file))).catch(() => null) : null;
    if ((app?.isFile() && app.size === st.size) || (await inLibraryElsewhere(file, root))) await removeOriginal(file);
    else if (sweepAfterMs != null) unproven.push(file);
  }
  if (unproven.length) {
    log.warn({ files: unproven.slice(0, 20) }, `[app-imports] ${unproven.length} leftover file(s) went to the Trash`);
    await moveToSystemTrash(unproven);
  }
  // The source note goes last, once nothing else is left.
  const left = await pruneEmptyFolders(root);
  if (left.length === 1 && left[0] === path.join(root, SOURCE_FILE)) {
    await removeOriginal(left[0]);
    await rmdir(root).catch(() => {});
  }
}

/** Lets the staging folder go and tidies it. Never throws. */
export async function releaseStaging(staged: string): Promise<void> {
  inUse.delete(staged);
  await tidyStaging(staged).catch((err: unknown) => log.warn({ err }, "[app-imports] Couldn't tidy a staging folder"));
}

/** Every staging folder no import is using: leftovers a day old go. */
export async function sweepAppImports(maxAgeMs = DAY_MS): Promise<void> {
  for (const name of await readdir(APP_IMPORTS_DIR).catch(() => [] as string[])) {
    const root = path.join(APP_IMPORTS_DIR, name);
    if ((await stat(root).catch(() => null))?.isDirectory()) await tidyStaging(root, maxAgeMs);
  }
}

/** Once per install, with the library connected: copies an app import left in the library whose
 *  bytes Lifer has as a photo elsewhere go to the system Trash, then the emptied folders. */
export async function tidyLegacyAppImports(): Promise<void> {
  if (await getInstallSetting(pool, LEGACY_DONE)) return;
  if (libraryMoving() || libraryFolderStatus().problems.some((p) => p.folder === "library")) return;
  const dir = LEGACY_DIR();
  if (existsSync(dir)) {
    const prefix = dir + path.sep;
    const res = await pool.query<{ path: string }>(
      `SELECT path FROM set_aside_files WHERE starts_with(path, $1) UNION SELECT ref FROM originals WHERE starts_with(ref, $1)`,
      [prefix],
    );
    const kept = new Set(res.rows.map((r) => r.path));
    const copies: string[] = [];
    for await (const { absolutePath } of walkFiles(dir))
      if (!kept.has(absolutePath) && (await inLibraryElsewhere(absolutePath, dir))) copies.push(absolutePath);
    for (let i = 0; i < copies.length; i += 200) await moveToSystemTrash(copies.slice(i, i + 200));
    if (copies.length) log.info({ files: copies.length }, "[app-imports] Old staged copies went to the Trash");
    await pruneEmptyFolders(dir);
  }
  await setInstallSetting(pool, LEGACY_DONE, true);
}

let tidying = false;
const tidyNow = () => {
  if (tidying) return;
  tidying = true;
  void tidyLegacyAppImports()
    .then(() => sweepAppImports())
    .catch((err: unknown) => log.warn({ err }, "[app-imports] Tidying staged imports failed"))
    .finally(() => (tidying = false));
};

/** Now and hourly: the one-time tidy of the old staging folder, then this one's leftovers. */
export function startAppImportTidy(): void {
  setInterval(tidyNow, 60 * 60_000).unref();
  tidyNow();
}
