// Async folder and file writes into the photo library, so a misbehaving filesystem fails one
// request instead of freezing the server. Avoids mkdirSync recursive, which can spin forever in
// native code when a NAS mount keeps reporting a parent as missing; this walks one level at a time.
import { constants } from "node:fs";
import { access, mkdir, stat, writeFile, copyFile, link, unlink, rm } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../config.js";
import { explainMissingLibraryFolder, libraryUnplugged } from "./libraryFolder.js";
import { copyVerified } from "./verifiedCopy.js";

// Far more than any real folder of same-named photos needs.
const MAX_NAME_ATTEMPTS = 10_000;

function isCode(err: unknown, code: string): boolean {
  // Stryker disable next-line OptionalChaining: equivalent, fs promises always reject with an Error, never null
  return (err as NodeJS.ErrnoException | null)?.code === code;
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** Creates `dir` and any missing parents, one level at a time. Throws a readable error naming
 *  the folder instead of retrying when the filesystem gives an answer that doesn't add up. */
export async function ensureDir(dir: string): Promise<void> {
  const target = path.resolve(dir);
  // Stryker disable next-line ConditionalExpression: equivalent, a shortcut; without it the walk below finds nothing missing
  if (await isDirectory(target)) return;

  // Nearest existing ancestor first, then create downward from it.
  const missing: string[] = [];
  let current = target;
  while (!(await isDirectory(current))) {
    missing.push(current);
    const parent = path.dirname(current);
    if (parent === current) throw new Error(`Couldn't create folder ${target}: no part of that path exists`);
    current = parent;
  }
  for (const folder of missing.reverse()) {
    // A library folder that was here is on a drive that's gone: never a new empty one in its place.
    if (folder === path.resolve(DATA_DIR) && libraryUnplugged())
      throw (await explainMissingLibraryFolder(folder)) ?? new Error(`The library folder ${folder} is missing`);
    try {
      await mkdir(folder);
    } catch (err) {
      if (isCode(err, "EEXIST") && (await isDirectory(folder))) continue;
      // Parent "exists" but can't be written into: most likely the library folder was moved away
      // or its drive unplugged (/Volumes refuses a new folder), so say that instead of the code.
      if (isCode(err, "ENOENT") || isCode(err, "EACCES") || isCode(err, "EPERM")) {
        const explained = await explainMissingLibraryFolder(folder);
        if (explained) throw explained;
      }
      const reason = (err as NodeJS.ErrnoException).code ?? (err as Error).message;
      throw new Error(`Couldn't create folder ${folder} (${reason})`, { cause: err });
    }
  }
  if (!(await isDirectory(target)))
    throw new Error(`Couldn't create folder ${target}: it still doesn't exist after creating it`);
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function candidateName(filename: string, attempt: number): string {
  if (attempt === 1) return filename;
  const ext = path.extname(filename);
  const base = ext ? filename.slice(0, -ext.length) : filename;
  return `${base}-${attempt}${ext}`;
}

/** A path in `dir` that doesn't exist yet: `filename`, else "-2", "-3"... so two cameras'
 *  "IMG_0001.jpg" never overwrite each other. */
export async function uniqueDestination(dir: string, filename: string): Promise<string> {
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
    const candidate = path.join(dir, candidateName(filename, attempt));
    if (!(await exists(candidate))) return candidate;
  }
  throw new Error(`Couldn't find a free file name for ${filename} in ${dir}`);
}

/** Writes `bytes` to a new file in `dir` (creating the folder) and returns the path used.
 *  Creation is exclusive, so simultaneous same-named uploads never overwrite each other. */
export async function writeNewFile(dir: string, filename: string, bytes: Buffer): Promise<string> {
  await ensureDir(dir);
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
    const candidate = path.join(dir, candidateName(filename, attempt));
    try {
      await writeFile(candidate, bytes, { flag: "wx" });
      return candidate;
    } catch (err) {
      if (!isCode(err, "EEXIST")) throw err;
    }
  }
  throw new Error(`Couldn't find a free file name for ${filename} in ${dir}`);
}

/** Copies `source` to a new file in `dir` (creating the folder), never overwriting, and returns
 *  the path used. For files too large to hold in memory, like videos. */
export async function copyToNewFile(dir: string, filename: string, source: string): Promise<string> {
  await ensureDir(dir);
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
    const candidate = path.join(dir, candidateName(filename, attempt));
    try {
      await copyFile(source, candidate, constants.COPYFILE_EXCL);
      return candidate;
    } catch (err) {
      if (!isCode(err, "EEXIST")) throw err;
    }
  }
  throw new Error(`Couldn't find a free file name for ${filename} in ${dir}`);
}

/** Moves `source` into `dir` under a free name and returns the new path. Links when it can,
 *  and makes a verified copy then deletes when the destination is on another drive. Never overwrites. */
export async function moveToFolder(source: string, dir: string, filename = path.basename(source)): Promise<string> {
  await ensureDir(dir);
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
    const candidate = path.join(dir, candidateName(filename, attempt));
    try {
      // link fails on an existing name, unlike rename, so two moves can't claim the same path.
      await link(source, candidate);
    } catch (err) {
      if (isCode(err, "EEXIST")) continue;
      // Other drive, or a filesystem without hard links: the source goes only once the copy is proven.
      try {
        await copyVerified(source, candidate);
      } catch (copyErr) {
        if (isCode(copyErr, "EEXIST")) continue;
        throw copyErr;
      }
      await rm(source, { force: true });
      return candidate;
    }
    await unlink(source);
    return candidate;
  }
  throw new Error(`Couldn't find a free file name for ${filename} in ${dir}`);
}
