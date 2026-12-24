// Notices when the library folder (DATA_DIR) or app data folder (APP_DATA_DIR) goes away under
// a running Lifer, so saving fails with an explanation and the app can show a banner. In Docker a
// moved bind-mounted folder still stats as a directory (link count 0) but every create fails.
import { constants, statSync } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";
import { APP_DATA_DIR, DATA_DIR, SINGLE_USER_MODE } from "../config.js";
import { readLocalSettings, writeLocalSettings } from "../localSettings.js";
import { isWithinResolved } from "./pathContainment.js";
import { log } from "./log.js";

/** "unreachable": the folder didn't answer in time (a hung network drive), so it's unknown, not gone. */
export type FolderProblem = "missing" | "moved" | "unreadable" | "unreachable";

export interface LibraryFolderStatus {
  ok: boolean;
  /** Desktop: the library folder is missing but was here before (an unplugged drive), so imports
   *  are kept on this computer and moved in once it's back. */
  importsHeldLocally: boolean;
  problems: Array<{ folder: "library" | "appData"; path: string; problem: FolderProblem; message: string }>;
}

async function probe(dir: string): Promise<FolderProblem | null> {
  try {
    const st = await stat(dir);
    if (!st.isDirectory()) return "missing";
    // A directory that's been deleted, but is still held open by a mount, has no links left.
    if (st.nlink === 0) return "moved";
  } catch {
    return "missing";
  }
  return access(dir, constants.R_OK | constants.W_OK).then(
    () => null,
    () => "unreadable" as const,
  );
}

export const CHECK_TIMEOUT_MS = 3_000;
// One probe per folder at a time: a hung network drive would otherwise pile up stuck file system threads.
const probing = new Map<string, Promise<FolderProblem | null>>();
let probeFor = probe;
/** Tests stand in a folder that doesn't answer. */
export function setLibraryProbe(stand: typeof probe | null): void {
  probeFor = stand ?? probe;
  probing.clear();
}
function problemFor(dir: string): Promise<FolderProblem | null> {
  let p = probing.get(dir);
  if (!p) {
    p = probeFor(dir).finally(() => probing.delete(dir));
    probing.set(dir, p);
  }
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<FolderProblem>((resolve) => {
    timer = setTimeout(() => resolve("unreachable"), CHECK_TIMEOUT_MS).unref();
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

function describe(folder: "library" | "appData", dir: string, problem: FolderProblem): string {
  const what = folder === "library" ? "photo library folder" : "app data folder";
  if (problem === "unreachable")
    return `Lifer's ${what} (${dir}) isn't responding, so nothing can be saved there. If it's on a network drive, check that it's connected.`;
  if (problem === "unreadable")
    return `Lifer isn't allowed to read and write its ${what} (${dir}), so nothing can be saved there. Check the folder's permissions.`;
  const happened =
    problem === "moved"
      ? `Lifer's ${what} (${dir}) was moved or deleted while Lifer was running, so nothing can be saved there.`
      : `Lifer's ${what} (${dir}) is missing, so nothing can be saved there.`;
  const fix = SINGLE_USER_MODE
    ? "Move it back, or choose its new location in Settings > Storage."
    : "Move it back to where it was, or update the folder in your Docker setup to its new location, then restart the Lifer server.";
  return `${happened} ${fix}`;
}

// The last check's answer, so a sync caller never stats a hung drive.
let cached: LibraryFolderStatus = { ok: true, importsHeldLocally: false, problems: [] };

const DIRS = [
  ["library", DATA_DIR],
  ["appData", APP_DATA_DIR],
] as const;

/** `held`: a late answer's, carried from the last check, since working it out stats the drive. */
function record(found: Array<FolderProblem | null>, held?: boolean): LibraryFolderStatus {
  const problems: LibraryFolderStatus["problems"] = [];
  DIRS.forEach(([folder, dir], i) => {
    const problem = found[i];
    if (problem) problems.push({ folder, path: dir, problem, message: describe(folder, dir, problem) });
  });
  const library = problems.find((p) => p.folder === "library");
  if (!library) noteLibrarySeen();
  cached = { ok: problems.length === 0, importsHeldLocally: false, problems };
  cached.importsHeldLocally =
    problems.length === 1 &&
    (library?.problem === "missing" || library?.problem === "unreachable") &&
    (held ?? libraryUnplugged());
  return cached;
}

let checksStarted = 0;
let newestRecorded = 0;
/** Checks the folders off the main thread, so a hung network drive can't stall every request. */
export async function checkLibraryFolder(): Promise<LibraryFolderStatus> {
  const started = ++checksStarted;
  const found = await Promise.all(DIRS.map(([, dir]) => problemFor(dir)));
  // A check that timed out after a newer one answered must not put back its stale answer.
  if (started < newestRecorded) return cached;
  newestRecorded = started;
  const status = record(found);
  // A slow drive's answer still counts once it comes, so files held for it can move in.
  let latest = status;
  DIRS.forEach(([, dir], i) => {
    if (found[i] !== "unreachable") return;
    probing.get(dir)?.then(
      (late) => {
        if (cached !== latest) return;
        found[i] = late;
        latest = record(found, latest.importsHeldLocally);
      },
      () => {},
    );
  });
  return status;
}

/** The library folder's problem when it's known: a check that timed out (a drive still spinning
 *  up) is unknown, so work goes ahead and the real file operation decides. */
export const knownLibraryProblem = (status: LibraryFolderStatus) =>
  status.problems.find((p) => p.folder === "library" && p.problem !== "unreachable");

/** The last check found the library folder not answering in time. */
export const libraryUnreachable = () =>
  cached.problems.some((p) => p.folder === "library" && p.problem === "unreachable");

let noted: string | null = null;
/** Desktop: remembers the library folder was here (in the settings on this computer). */
export function noteLibrarySeen(): void {
  if (!SINGLE_USER_MODE || noted === DATA_DIR) return;
  if (readLocalSettings().librarySeen !== DATA_DIR) writeLocalSettings({ librarySeen: DATA_DIR });
  noted = DATA_DIR;
}

/** Desktop: the library folder has been found at this path before. */
export const librarySeenBefore = () => SINGLE_USER_MODE && readLocalSettings().librarySeen === DATA_DIR;

const devOf = (dir: string) => {
  try {
    return statSync(dir).dev;
  } catch {
    return null;
  }
};
// Where drives mount: macOS, then Linux's usual places (a drive or a user's folder of drives).
const MOUNT_PARENTS = /^\/(Volumes|mnt|media|run\/media)(\/[^/]+)?$/;
const looksLikeMountParent = (dir: string) => {
  const parent = path.dirname(dir);
  if (parent === dir || MOUNT_PARENTS.test(dir)) return true;
  const [here, up] = [devOf(dir), devOf(parent)];
  // An app data folder that didn't answer the last check is never statted; only the drive boundary counts.
  const appData = cached.problems.some((p) => p.folder === "appData" && p.problem === "unreachable")
    ? here
    : devOf(APP_DATA_DIR);
  return here !== null && (here !== up || here !== appData);
};
let mountParentCheck = looksLikeMountParent;
/** Tests stand a folder in for where drives mount. */
export function setMountParentCheck(check: ((dir: string) => boolean) | null): void {
  mountParentCheck = check ?? looksLikeMountParent;
}

/** Desktop: the library folder is missing but was here before, on a drive that's gone (its nearest
 *  folder left is where drives mount, or no part of its path is there: a missing drive letter).
 *  One deleted from this computer's own drive is just missing. One that didn't answer the last
 *  check counts too: unknown, so files wait on this computer rather than go into it. */
export function libraryUnplugged(): boolean {
  if (!SINGLE_USER_MODE) return false;
  // Before the stats below, which would block the main thread on a drive that isn't answering.
  if (libraryUnreachable()) return true;
  if (!librarySeenBefore()) return false;
  let at = path.resolve(DATA_DIR);
  if (devOf(at) !== null) return false;
  for (;;) {
    const parent = path.dirname(at);
    if (parent === at) return true;
    at = parent;
    if (devOf(at) !== null) return mountParentCheck(at);
  }
}

export class LibraryFolderUnavailableError extends Error {
  statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = "LibraryFolderUnavailableError";
  }
}

/** When a write under `dir` failed, a readable reason if it's because the library or app data
 *  folder is gone, else null (so the caller reports the original error). */
export async function explainMissingLibraryFolder(dir: string): Promise<LibraryFolderUnavailableError | null> {
  const { problems } = await checkLibraryFolder();
  const hit = problems.find((p) => isWithinResolved(p.path, dir));
  return hit ? new LibraryFolderUnavailableError(hit.message) : null;
}

let lastLogged = "";
/** Checks every minute and logs once when the folders go missing (and once when they're back),
 *  so the server log explains failed uploads without anyone having to open the app. */
export function watchLibraryFolder(): void {
  const check = async () => {
    const status = await checkLibraryFolder();
    const summary = status.problems.map((p) => p.message).join(" ");
    if (summary === lastLogged) return;
    if (summary) log.error(`[library] ${summary}`);
    else if (lastLogged) log.warn("[library] The library folders are available again.");
    lastLogged = summary;
  };
  void check();
  setInterval(() => void check(), 60_000).unref();
}
