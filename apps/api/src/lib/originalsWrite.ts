// The one place the API writes, moves or deletes original photo files; eslint.config.mjs bans
// direct fs writes elsewhere. Every move copies with copyVerified across drives and deletes the
// source only once the copy is proven identical, and nothing here replaces an existing file.
import { execFile } from "node:child_process";
import { existsSync, type Stats } from "node:fs";
import { link, lstat, mkdir, readdir, readlink, rm, rmdir, stat, symlink, writeFile } from "node:fs/promises";
import { rename } from "@lifer/core/lib/retryRename.js";
import path from "node:path";
import { ensureRoom } from "@lifer/core/lib/freeSpace.js";
import { log } from "@lifer/core/lib/log.js";
import { copyVerified, hashFile, sameMtime } from "@lifer/core/lib/verifiedCopy.js";
import { promisify } from "node:util";
import { isRawExtension, photoFormatFor } from "@lifer/core/uploads/formats.js";
import { imageDataHash } from "../uploads/exif.js";

export { copyVerified as copyOriginal } from "@lifer/core/lib/verifiedCopy.js";

function guard(...paths: string[]): void {
  for (const p of paths) if (!path.isAbsolute(p)) throw new Error(`Refusing to write a relative path: ${p}`);
}

/** Renames a file or folder. Never replaces a file; a folder only replaces an empty one, which
 *  rename itself enforces. */
export async function renameOriginal(from: string, to: string): Promise<void> {
  guard(from, to);
  if (existsSync(to) && !(await stat(to)).isDirectory()) throw Object.assign(new Error("exists"), { code: "EEXIST" });
  await rename(from, to);
}

/** The very same file reached by two spellings (letter case, a symlinked folder): already where it
 *  should be, so left untouched. */
export async function isSameEntry(a: string, b: string): Promise<boolean> {
  const [sa, sb] = await Promise.all([stat(a, { bigint: true }), stat(b, { bigint: true })]);
  return sa.ino > 0n && sa.ino === sb.ino && sa.dev === sb.dev && sa.nlink === 1n;
}

/** Creates a new small file (a sidecar beside a linked photo). Never replaces one: EEXIST throws. */
export async function createSidecarFile(file: string, contents: string): Promise<void> {
  guard(file);
  await writeFile(file, contents, { flag: "wx" });
}

export async function removeOriginal(file: string): Promise<void> {
  guard(file);
  await rm(file, { force: true });
}

/** Removes a folder of originals and everything in it. */
export async function removeOriginalsFolder(dir: string): Promise<void> {
  guard(dir);
  await rm(dir, { recursive: true, force: true });
}

/** Moves `from` to `to`: a rename on the same drive, else a verified copy. `commit` (saving the new
 *  path) runs while both exist; if it throws the move is undone. The source is deleted last, and a
 *  failed delete only leaves a spare copy, since the move is already recorded. */
export async function moveOriginal(from: string, to: string, commit?: () => Promise<void>): Promise<void> {
  guard(from, to);
  let copiedAs: Stats | null = null;
  try {
    await renameOriginal(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw err;
    const before = await stat(from);
    await ensureRoom(to, before.size);
    await copyVerified(from, to);
    copiedAs = before;
  }
  try {
    await commit?.();
  } catch (err) {
    if (copiedAs) await rm(to, { force: true }).catch(() => {});
    else await rename(to, from).catch(() => {});
    throw err;
  }
  if (!copiedAs) return;
  // A write that found the old path before the commit (keywords, a rating) lands on the old file:
  // the new one takes it before the old one goes. Still changing, the old one stays as a spare.
  for (let tries = 0; ; tries++) {
    const now = await stat(from).catch(() => null);
    if (!now || (now.size === copiedAs.size && sameMtime(now, copiedAs))) break;
    if (tries === 3) {
      log.warn({ ref: from }, "An original kept changing after its move, so its old copy stays");
      return;
    }
    const fresh = to + ".lifer-refresh";
    try {
      await rm(fresh, { force: true });
      await copyVerified(from, fresh);
      // A write that already found the new path wins: neither copy is replaced then.
      const there = await stat(to);
      if (there.size !== copiedAs.size || !sameMtime(there, copiedAs)) {
        await rm(fresh, { force: true });
        log.warn({ ref: from }, "A moved original changed in both places, so its old copy stays");
        return;
      }
      await rename(fresh, to);
      copiedAs = now;
    } catch (err) {
      await rm(fresh, { force: true }).catch(() => {});
      log.warn({ err, ref: from }, "Couldn't bring a moved original's late change across, so its old copy stays");
      return;
    }
  }
  await rm(from, { force: true }).catch((err: unknown) =>
    log.warn({ err, ref: from }, "Moved an original but couldn't delete its old copy"),
  );
}

/** A second copy of `from` at the new path `to`, leaving `from` alone: a hard link on the same
 *  drive, else a verified copy. */
export async function linkOrCopyOriginal(from: string, to: string): Promise<void> {
  guard(from, to);
  try {
    await link(from, to);
    return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw err;
    // Another drive, or a filesystem without hard links.
  }
  await ensureRoom(path.dirname(to), (await stat(from)).size);
  await copyVerified(from, to);
}

/** Copies the folder `from` into `to` (missing or empty), every file verified and keeping its
 *  timestamps. Symlinks are copied as links. Answers every file and link it copied. */
export async function copyOriginalsFolder(from: string, to: string, copied: string[] = []): Promise<string[]> {
  guard(from, to);
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const [src, dest] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) await copyOriginalsFolder(src, dest, copied);
    else if (entry.isSymbolicLink()) await symlink(await readlink(src), dest);
    else if (entry.isFile()) await copyVerified(src, dest);
    // The caller deletes what was copied after this, so nothing may be skipped silently.
    else throw new Error(`Can't copy ${src}: it isn't a file or folder`);
    if (!entry.isDirectory()) copied.push(src);
  }
  return copied;
}

const OS_JUNK = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);
/** Removes each folder under `dir`, and `dir`, left with nothing but OS junk. Answers the files left. */
export async function pruneEmptyFolders(dir: string): Promise<string[]> {
  const left: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) left.push(...(await pruneEmptyFolders(p)));
    else if (OS_JUNK.has(entry.name)) await rm(p, { force: true });
    else left.push(p);
  }
  // rmdir refuses a folder something landed in since the listing.
  if (left.length === 0) await rmdir(dir).catch(() => {});
  return left;
}

/** Deletes `files` (already copied elsewhere), then each folder under `dir`, and `dir`, left empty.
 *  Answers what's left: a file added while the copy ran is never deleted. */
export async function removeCopiedOriginals(dir: string, files: Iterable<string>): Promise<string[]> {
  guard(dir);
  for (const file of files) await removeOriginal(file);
  return pruneEmptyFolders(dir);
}

/** Deletes each file under `from` whose copy sits at the same place under `to` with the same size,
 *  then the folders left empty. Answers what's left, so anything not copied there is kept. */
export async function removeFilesCopiedTo(from: string, to: string): Promise<string[]> {
  guard(from, to);
  if (!existsSync(from)) return [];
  const walk = async (rel: string): Promise<void> => {
    for (const entry of await readdir(path.join(from, rel), { withFileTypes: true })) {
      const r = path.join(rel, entry.name);
      if (entry.isDirectory()) await walk(r);
      else {
        const [a, b] = await Promise.all([lstat(path.join(from, r)), lstat(path.join(to, r)).catch(() => null)]);
        if (b && b.isFile() === a.isFile() && b.size === a.size) await removeOriginal(path.join(from, r));
      }
    }
  };
  await walk("");
  return pruneEmptyFolders(from);
}

// A photo and its sidecars share the name before the first dot: IMG_1.CR3, IMG_1.xmp, IMG_1.CR3.xmp.
const shotStem = (name: string) => (name.indexOf(".") > 0 ? name.slice(0, name.indexOf(".")) : name);
const withSuffix = (name: string, n: number) => {
  const stem = shotStem(name);
  return n === 0 ? name : `${stem}-${n}${name.slice(stem.length)}`;
};
async function sameContent(a: string, b: string): Promise<boolean> {
  const [sa, sb] = await Promise.all([stat(a), stat(b)]);
  if (sa.size === sb.size && (await hashFile(a)) === (await hashFile(b))) return true;
  // The same picture with only its tags rewritten (Lifer's keywords, a rating) is the same photo.
  // Sidecars and other files never match this way, so a sidecar's edits are never dropped.
  if (!photoFormatFor(a) && !isRawExtension(a)) return false;
  const [ha, hb] = await Promise.all([imageDataHash(a).catch(() => null), imageDataHash(b).catch(() => null)]);
  return ha !== null && ha === hb;
}
async function listFiles(dir: string, rel = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const r = path.join(rel, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(dir, r)));
    else if (entry.isFile() && entry.name !== ".DS_Store") out.push(r);
    // `from` is deleted after a merge, so nothing may be skipped silently.
    else if (!entry.isFile() && entry.name !== ".DS_Store")
      throw new Error(`Can't merge ${path.join(dir, r)}: it isn't a file or folder`);
  }
  return out;
}

/** Copies every file of the folder `from` into the folder `to`, which may already hold a library,
 *  never replacing a file there: one identical to it (or the same picture with only its tags
 *  different) is kept once, and a different one under the
 *  same name arrives with a "-2" (its sidecars too, so they still pair). Every copy is verified.
 *  Answers each file's old path with where it is now. `from` is left as it was. */
export async function mergeOriginalsFolder(from: string, to: string): Promise<Map<string, string>> {
  guard(from, to);
  // Lifer's own record (.lifer at the top) is a copy of the database the running app keeps
  // rewriting: the destination's stays to be merged in after the restart, and this one's is
  // written there again from the database.
  const files = (await listFiles(from)).filter((rel) => rel.split(path.sep)[0] !== ".lifer");
  const groups = new Map<string, string[]>();
  for (const rel of files) {
    const key = path.join(path.dirname(rel), shotStem(path.basename(rel)));
    groups.set(key, [...(groups.get(key) ?? []), rel]);
  }
  const moved = new Map<string, string>();
  for (const group of groups.values()) {
    // The whole shot keeps one name: as it is when nothing there differs, else the first "-n" free
    // or already holding these same files (a merge run again after it was interrupted).
    let suffix = 0;
    for (;;) {
      let clash = false;
      for (const rel of group) {
        const dest = path.join(to, path.dirname(rel), withSuffix(path.basename(rel), suffix));
        if (existsSync(dest) && !(await sameContent(path.join(from, rel), dest))) clash = true;
      }
      if (!clash) break;
      suffix = suffix === 0 ? 2 : suffix + 1;
    }
    for (const rel of group) {
      const src = path.join(from, rel);
      const dest = path.join(to, path.dirname(rel), withSuffix(path.basename(rel), suffix));
      if (!existsSync(dest)) {
        await mkdir(path.dirname(dest), { recursive: true });
        await copyVerified(src, dest);
      }
      moved.set(src, dest);
    }
  }
  return moved;
}

const run = promisify(execFile);

/** Sends files to the system Trash (Recycle Bin on Windows), where the user can put them back.
 *  Throws unless every file is gone from where it was afterwards. */
export async function moveToSystemTrash(files: string[]): Promise<void> {
  guard(...files);
  if (files.length === 0) return;
  if (process.platform === "darwin") {
    // macOS 15 and later ship a trash command; older ones ask Finder.
    // No "--": Apple's trash takes it for a file, fails, and exits non-zero. guard() keeps every
    // path absolute, so none can read as an option.
    if (existsSync("/usr/bin/trash")) await run("/usr/bin/trash", files);
    else
      await run("osascript", [
        "-e",
        "on run argv",
        "-e",
        'repeat with f in argv\ntell application "Finder" to delete (POSIX file (f as text))\nend repeat',
        "-e",
        "end run",
        ...files,
      ]);
  } else if (process.platform === "win32") {
    // Paths go through the environment, so no quoting of them can break the command.
    await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Add-Type -AssemblyName Microsoft.VisualBasic; foreach ($f in $env:LIFER_TRASH -split \"`n\") { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f, 'OnlyErrorDialogs', 'SendToRecycleBin') }",
      ],
      { env: { ...process.env, LIFER_TRASH: files.join("\n") } },
    );
  } else {
    await run("gio", ["trash", "--", ...files]);
  }
  const left = files.filter((f) => existsSync(f));
  if (left.length > 0) throw new Error(`Couldn't move ${left.length} file(s) to the Trash`);
}
