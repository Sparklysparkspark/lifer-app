// Watched folders: new photos in folders the user chose are imported in place by the same scan a
// folder import runs. Polling only, so network drives and Linux inotify limits behave the same.
import { opendir, stat } from "node:fs/promises";
import path from "node:path";
import { isDirectory } from "@lifer/core/lib/allowedPaths.js";
import { log } from "@lifer/core/lib/log.js";
import { pool } from "@lifer/core/db.js";
import { getInstallSetting, setInstallSetting } from "../lib/installSettings.js";
import { runningJobNames } from "../lib/job.js";
import { startWatchedFolderScan } from "./routes.js";

export interface WatchedFolder {
  path: string;
  enabled: boolean;
  userId: string;
  /** What the folder looked like when its last scan started; null before the first. */
  signature: string | null;
}

const SETTING_KEY = "watched_folders";
const POLL_MS = 30_000;
// A library move or reorganize rewrites paths under a scan's feet, so scans wait for these.
const PAUSE_JOBS = ["storage-move", "reorganize-originals", "refile-originals", "pack-removal"];

export async function listWatchedFolders(): Promise<WatchedFolder[]> {
  return (await getInstallSetting<WatchedFolder[]>(pool, SETTING_KEY)) ?? [];
}

export function saveWatchedFolders(folders: WatchedFolder[]): Promise<void> {
  return setInstallSetting(pool, SETTING_KEY, folders);
}

interface FolderLook {
  mtimeMs: number;
  subfolders: string[];
  count: number;
  bytes: number;
  newest: number;
  /** Listed twice with nothing changed: trusted until the folder's own mtime moves. */
  settled: boolean;
}

// Per folder, so an idle tree costs one stat per folder instead of one per file. Adding, removing
// or renaming a file changes its folder's mtime; a file still growing keeps it unsettled.
const looks = new Map<string, FolderLook>();

async function lookInFolder(dir: string, mtimeMs: number): Promise<FolderLook | null> {
  const look: FolderLook = { mtimeMs, subfolders: [], count: 0, bytes: 0, newest: 0, settled: false };
  try {
    for await (const entry of await opendir(dir)) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        look.subfolders.push(full);
        continue;
      }
      const st = await stat(full).catch(() => null);
      if (!st) continue;
      look.count++;
      look.bytes += st.size;
      look.newest = Math.max(look.newest, st.mtimeMs);
    }
  } catch {
    return null;
  }
  return look;
}

/** File count, total size and newest change: differs whenever something is added, grown or edited.
 *  Null when the folder isn't reachable (an unplugged drive). */
export async function folderSignature(dir: string): Promise<string | null> {
  if (!(await isDirectory(dir))) return null;
  let count = 0;
  let bytes = 0;
  let newest = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const folder = stack.pop()!;
    const st = await stat(folder).catch(() => null);
    if (!st?.isDirectory()) {
      looks.delete(folder);
      continue;
    }
    let look = looks.get(folder);
    if (!look?.settled || look.mtimeMs !== st.mtimeMs) {
      const fresh = await lookInFolder(folder, st.mtimeMs);
      if (!fresh) continue;
      fresh.settled =
        look?.mtimeMs === fresh.mtimeMs &&
        look.count === fresh.count &&
        look.bytes === fresh.bytes &&
        look.newest === fresh.newest;
      looks.set(folder, (look = fresh));
    }
    count += look.count;
    bytes += look.bytes;
    newest = Math.max(newest, look.newest);
    stack.push(...look.subfolders);
  }
  return `${count}:${bytes}:${Math.floor(newest)}`;
}

export type PollOutcome = "offline" | "unchanged" | "waiting" | "started";

/** One look at one folder. A change must show twice in a row (it has stopped growing) before a
 *  scan starts, so a half-copied file is never imported early. `seen` holds the previous look. */
export async function pollWatchedFolder(
  folder: WatchedFolder,
  seen: Map<string, string>,
  start: (folder: WatchedFolder) => boolean,
  persist: (folder: WatchedFolder, signature: string) => Promise<void>,
): Promise<PollOutcome> {
  const signature = await folderSignature(folder.path);
  if (signature === null) return "offline";
  if (signature === folder.signature) {
    seen.delete(folder.path);
    return "unchanged";
  }
  if (seen.get(folder.path) !== signature) {
    seen.set(folder.path, signature);
    return "waiting";
  }
  if (!start(folder)) return "waiting";
  seen.delete(folder.path);
  await persist(folder, signature);
  return "started";
}

export function startWatchedFolders(): void {
  const seen = new Map<string, string>();
  let polling = false;
  const tick = async () => {
    if (polling || PAUSE_JOBS.some((name) => runningJobNames.has(name))) return;
    polling = true;
    try {
      for (const folder of (await listWatchedFolders()).filter((f) => f.enabled)) {
        const outcome = await pollWatchedFolder(
          folder,
          seen,
          (f) => startWatchedFolderScan(f.userId, f.path),
          async (f, signature) => {
            const all = await listWatchedFolders();
            await saveWatchedFolders(all.map((x) => (x.path === f.path ? { ...x, signature } : x)));
          },
        );
        if (outcome === "started") break; // one scan at a time; the rest wait for the next look
      }
    } catch (err) {
      log.warn(`[watched-folders] ${(err as Error).message}`);
    } finally {
      polling = false;
    }
  };
  setInterval(() => void tick(), POLL_MS).unref();
}
