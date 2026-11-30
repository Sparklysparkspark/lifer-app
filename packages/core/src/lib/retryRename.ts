// fs.rename and fs.renameSync, retried on Windows while Defender, the search indexer or a backup
// tool briefly holds a just-written file (EPERM, EACCES or EBUSY). Elsewhere they're plain renames.
import { renameSync as fsRenameSync } from "node:fs";
import { rename as fsRename } from "node:fs/promises";

const WAITS_MS = [20, 50, 100, 200, 400, 700];
const HELD = new Set(["EPERM", "EACCES", "EBUSY"]);

const held = (err: unknown, platform: NodeJS.Platform) =>
  platform === "win32" && HELD.has((err as NodeJS.ErrnoException).code ?? "");

export async function retryWhileHeld<T>(fn: () => Promise<T>, platform = process.platform): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= WAITS_MS.length || !held(err, platform)) throw err;
      await new Promise((resolve) => setTimeout(resolve, WAITS_MS[i]));
    }
  }
}

export function retryWhileHeldSync<T>(fn: () => T, platform = process.platform): T {
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (err) {
      if (i >= WAITS_MS.length || !held(err, platform)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAITS_MS[i]);
    }
  }
}

export const rename = (from: string, to: string): Promise<void> => retryWhileHeld(() => fsRename(from, to));

export const renameSync = (from: string, to: string): void => retryWhileHeldSync(() => fsRenameSync(from, to));
