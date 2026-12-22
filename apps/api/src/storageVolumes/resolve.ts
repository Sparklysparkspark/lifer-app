// Tags a linked file with the registered volume it's on, and resolves a tagged original's current
// path (or reports its volume disconnected).
// A volume is a 'drive' (desktop, identified by hardware UUID) or a 'root' (a server's
// LIFER_LIBRARY_ROOTS). Both store paths relative to a root; they differ only in how connection
// is checked.
import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { pool } from "@lifer/core/db.js";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { canonicalPath, isWithin } from "@lifer/core/lib/pathContainment.js";
import { listMountedVolumes, mountPathFor, getVolumeId, type MountedVolume } from "./volumeIdentity.js";

/** The mount with one trailing separator: "D:\\" as is, "/Volumes/X" gains one. */
export const mountPrefix = (mountPath: string, sep = path.sep): string =>
  mountPath.endsWith(sep) ? mountPath : mountPath + sep;

/** Adds the drive holding `folderPath` to the user's Library locations (or renames it when it's
 *  there already), and re-adopts their untagged files on it. Null when the drive can't be
 *  identified. */
export async function registerDrive(
  userId: string,
  folderPath: string,
  label: string,
): Promise<{ id: string; mountPath: string; readopted: number } | null> {
  const mountPath = await mountPathFor(folderPath);
  const platformVolumeId = await getVolumeId(mountPath);
  if (!platformVolumeId) return null;
  const res = await pool.query<{ id: string }>(
    `INSERT INTO storage_volumes (user_id, label, platform_volume_id, last_known_mount_path)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, platform_volume_id) WHERE kind = 'drive' DO UPDATE SET
       label = EXCLUDED.label, last_known_mount_path = EXCLUDED.last_known_mount_path, last_seen_at = now()
     RETURNING id`,
    [userId, label, platformVolumeId, mountPath],
  );
  const id = res.rows[0].id;
  // A drive just plugged in may postdate the cached listing.
  forgetMountedVolumes();
  // tagWithRegisteredVolume never tags files on "/", so neither does this.
  if (mountPath === "/") return { id, mountPath, readopted: 0 };
  // A removed drive added back: its files whose ref is under this mount path are its again. Files
  // that moved elsewhere need a library reimport. The relative path is what follows the mount,
  // as tagWithRegisteredVolume stores it.
  const readopted = await pool.query(
    `UPDATE originals o
     SET volume_id = $1, volume_relative_path = substring(o.ref from length($4::text) + 1)
     WHERE o.volume_id IS NULL
       AND left(o.ref, length($2::text)) = $2::text
       AND o.user_id = $3`,
    [id, mountPrefix(mountPath), userId, mountPath],
  );
  return { id, mountPath, readopted: readopted.rowCount ?? 0 };
}
import { remapToMountedShare } from "./networkShares.js";

export const VOLUME_ORIGINALS_SUBDIR = "Lifer Originals";

export interface VolumeTag {
  volumeId: string | null;
  volumeRelativePath: string | null;
}

const UNTAGGED: VolumeTag = { volumeId: null, volumeRelativePath: null };

export function isReadableDir(p: string): boolean {
  try {
    if (!statSync(p).isDirectory()) return false;
    accessSync(p, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

// Longest active root containing absolutePath, if any. Nested roots are allowed; the most
// specific one owns the file. Compared resolved: a file path that went through assertAllowedPath
// is a realpath, while root_path is stored as configured and may sit behind a symlink.
async function tagWithLibraryRoot(absolutePath: string): Promise<VolumeTag | null> {
  const res = await pool.query<{ id: string; root_path: string }>(
    `SELECT id, root_path FROM storage_volumes WHERE kind = 'root' AND removed_at IS NULL`,
  );
  if (res.rows.length === 0) return null;
  const abs = canonicalPath(absolutePath);
  let best: { id: string; root: string } | null = null;
  for (const row of res.rows) {
    const root = canonicalPath(row.root_path);
    if (isWithin(root, abs) && (!best || root.length > best.root.length)) best = { id: row.id, root };
  }
  if (!best) return null;
  // resolveOriginalPath rebuilds the path as root_path + this, so keep the leading separator.
  const rel = path.relative(best.root, abs);
  return { volumeId: best.id, volumeRelativePath: rel === "" ? "" : path.sep + rel };
}

// Only tags against an explicitly registered volume (a drive added in Settings, or an admin
// root); an unregistered drive behaves as a plain absolute path.
export async function tagWithRegisteredVolume(userId: string, absolutePath: string): Promise<VolumeTag> {
  const rootTag = await tagWithLibraryRoot(absolutePath);
  if (rootTag) return rootTag;
  // Drive detection shells out and can't identify anything inside a container, so skip it on a server.
  if (!SINGLE_USER_MODE) return UNTAGGED;

  const mountPath = await mountPathFor(absolutePath);
  if (mountPath === "/") return UNTAGGED;
  const platformVolumeId = await getVolumeId(mountPath);
  if (!platformVolumeId) return UNTAGGED;

  const res = await pool.query<{ id: string }>(
    `SELECT id FROM storage_volumes WHERE kind = 'drive' AND user_id = $1 AND platform_volume_id = $2`,
    [userId, platformVolumeId],
  );
  const volume = res.rows[0];
  if (!volume) return UNTAGGED;

  return { volumeId: volume.id, volumeRelativePath: absolutePath.slice(mountPath.length) };
}

export interface ChosenVolumeDestination {
  /** Where new managed files go: a dedicated subfolder, since the drive may hold other things. */
  baseDir: string;
  /** The volume's root (baseDir minus "/Lifer Originals"). volume_relative_path is always relative
   *  to this, never baseDir, because resolveOriginalPath rebuilds paths as mountPath + relative path. */
  mountPath: string;
  volumeId: string;
}

interface VolumeRow {
  kind: "drive" | "root";
  label: string;
  platform_volume_id: string | null;
  root_path: string | null;
  removed_at: string | null;
  last_known_mount_path: string | null;
}

// Listing the mounted drives shells out once per drive on macOS, and a page of originals resolves
// many files at once, so one listing is shared by every caller for a few seconds.
const MOUNTED_VOLUMES_TTL_MS = 3000;
let mountedVolumesCache: { at: number; list: Promise<MountedVolume[]> } | null = null;

// Listings for display can pass a longer maxAgeMs; file writes keep the short default.
export function mountedVolumes(maxAgeMs = MOUNTED_VOLUMES_TTL_MS): Promise<MountedVolume[]> {
  const now = Date.now();
  if (!mountedVolumesCache || now - mountedVolumesCache.at > maxAgeMs) {
    const list = listMountedVolumes();
    mountedVolumesCache = { at: now, list };
    // A failed listing isn't kept: the next caller tries again.
    list.catch(() => {
      if (mountedVolumesCache?.list === list) mountedVolumesCache = null;
    });
  }
  return mountedVolumesCache.list;
}

export function forgetMountedVolumes(): void {
  mountedVolumesCache = null;
}

// Current root of a volume, or null if it isn't reachable right now.
async function currentMountPath(volume: VolumeRow): Promise<string | null> {
  if (volume.kind === "root") {
    return volume.removed_at == null && volume.root_path && isReadableDir(volume.root_path) ? volume.root_path : null;
  }
  // Btrfs subvolumes (/ and /home) share one id: the mount it was registered at wins.
  const mounts = (await mountedVolumes())
    .filter((v) => v.platformVolumeId === volume.platform_volume_id)
    .map((v) => v.mountPath);
  if (volume.last_known_mount_path && mounts.includes(volume.last_known_mount_path))
    return volume.last_known_mount_path;
  return mounts.sort((a, b) => b.length - a.length)[0] ?? null;
}

// Where a store-mode upload to a chosen volume goes. The volume must be the user's (or an
// install-wide root) and connected: writing to an unmounted path can silently create a plain
// folder on the main drive.
export async function resolveChosenVolumeDestination(
  userId: string,
  volumeId: string,
): Promise<ChosenVolumeDestination | null> {
  const res = await pool.query<VolumeRow>(
    `SELECT kind, label, platform_volume_id, root_path, removed_at, last_known_mount_path FROM storage_volumes
     WHERE id = $1 AND (user_id = $2 OR kind = 'root')`,
    [volumeId, userId],
  );
  const volume = res.rows[0];
  if (!volume) return null;
  const mountPath = await currentMountPath(volume);
  if (!mountPath) return null;
  return { baseDir: `${mountPath}/${VOLUME_ORIGINALS_SUBDIR}`, mountPath, volumeId };
}

export interface ResolvedOriginal {
  path: string | null;
  connected: boolean;
  volumeLabel?: string;
}

export interface OriginalLocation {
  ref: string;
  volume_id: string | null;
  volume_relative_path: string | null;
}

function resolveAgainst(
  original: OriginalLocation,
  volume: { row: VolumeRow; mountPath: string | null } | undefined,
): ResolvedOriginal {
  if (!original.volume_id) return { path: remapToMountedShare(original.ref), connected: true };
  if (!volume) return { path: original.ref, connected: true }; // volume was deleted (the FK already nulls volume_id); defensive fallback
  if (!volume.mountPath || original.volume_relative_path == null) {
    return { path: null, connected: false, volumeLabel: volume.row.label };
  }
  return {
    path: `${volume.mountPath}${original.volume_relative_path}`,
    connected: true,
    volumeLabel: volume.row.label,
  };
}

// Without a volume_id, `ref` is the path. With one, `ref` only caches the last path; the real one
// is recomputed from the volume's current state, which can change between requests.
export async function resolveOriginalPath(original: OriginalLocation): Promise<ResolvedOriginal> {
  if (!original.volume_id) return resolveAgainst(original, undefined);
  const res = await pool.query<VolumeRow>(
    `SELECT kind, label, platform_volume_id, root_path, removed_at, last_known_mount_path FROM storage_volumes WHERE id = $1`,
    [original.volume_id],
  );
  const row = res.rows[0];
  return resolveAgainst(original, row ? { row, mountPath: await currentMountPath(row) } : undefined);
}

/** resolveOriginalPath for many originals at once, looking each volume up only once. */
export async function resolveOriginalPaths(originals: OriginalLocation[]): Promise<ResolvedOriginal[]> {
  const volumeIds = [...new Set(originals.map((o) => o.volume_id).filter((id): id is string => id != null))];
  const volumes = new Map<string, { row: VolumeRow; mountPath: string | null }>();
  if (volumeIds.length > 0) {
    const res = await pool.query<VolumeRow & { id: string }>(
      `SELECT id, kind, label, platform_volume_id, root_path, removed_at, last_known_mount_path FROM storage_volumes WHERE id = ANY($1::uuid[])`,
      [volumeIds],
    );
    for (const row of res.rows) volumes.set(row.id, { row, mountPath: await currentMountPath(row) });
  }
  return originals.map((o) => resolveAgainst(o, o.volume_id ? volumes.get(o.volume_id) : undefined));
}
