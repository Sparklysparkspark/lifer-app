import { runningJobNames } from "../lib/job.js";
import { setAsideImporting } from "../library/setAside.js";
import { dirSizeBytes, ensureRoom } from "@lifer/core/lib/freeSpace.js";
import { mkdir, opendir, stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PoolClient } from "pg";
import { Type } from "typebox";
import { pool, withTransaction } from "@lifer/core/db.js";
import { requireAuth } from "../auth/session.js";
import { DATA_DIR, SINGLE_USER_MODE } from "@lifer/core/config.js";
import { readLocalSettings, writeLocalSettings } from "@lifer/core/localSettings.js";
import { createJob, type JobContext } from "../lib/job.js";
import { getInstallSetting, setInstallSetting } from "../lib/installSettings.js";
import { insideFolderSql } from "../lib/insideFolderSql.js";
import {
  copyOriginalsFolder,
  mergeOriginalsFolder,
  removeCopiedOriginals,
  removeFilesCopiedTo,
  removeOriginalsFolder,
  renameOriginal,
} from "../lib/originalsWrite.js";
import { log } from "@lifer/core/lib/log.js";
import { canonicalPath, isWithin } from "@lifer/core/lib/pathContainment.js";
import { Flag, replies, withSchemas } from "../lib/schema.js";
import { desktopOnly } from "./requireDesktopMode.js";
import { AnyJobStatus, StorageLocation, StorageMoveOutcome } from "./responses.js";
import { appName } from "../lib/appBuild.js";

// Reads one entry, not the whole listing: the folder may be a large library on a NAS.
async function hasEntries(dir: string): Promise<boolean> {
  const handle = await opendir(dir).catch(() => null);
  if (!handle) return false;
  try {
    return (await handle.read()) !== null;
  } finally {
    await handle.close();
  }
}

const canRead = (dir: string) =>
  opendir(dir).then(
    (handle) => handle.close().then(() => true),
    () => false,
  );

interface StorageMoveResult {
  dataDir: string;
  previousDataDir: string;
  filesMoved: boolean;
  restartRequired: true;
}

// Rename when possible (same volume, instant); otherwise copy then delete. Async throughout so a
// large copy never blocks the event loop.
// Until Lifer restarts after a move it still writes to the old folder, so changes wait from the
// move's start to the restart.
let awaitingRestart = false;
export const libraryMoving = (): boolean => awaitingRestart || runningJobNames.has("storage-move");

// While the library moves, nothing may write to it: reading and the move's own routes still work.
const STILL_ALLOWED_WHILE_MOVING = /^\/api(\/v1)?\/(auth|settings\/storage)(\/|\?|$)/;
export async function libraryMoveGate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method) || !libraryMoving()) return;
  if (STILL_ALLOWED_WHILE_MOVING.test(request.url)) return;
  return reply.code(409).send({
    error: `Your library is being moved. Try again once the move is done and ${appName()} has restarted.`,
    code: "library_moving",
  });
}

// Jobs that move or write library files: a move waits for them, or it would copy a half-moved tree.
const FILE_JOBS =
  /^(trip-|library-reimport|reorganize-originals|refile-originals|apply-file-writing|apply-metadata-template|lightroom-apply|filing-queue)/;

export async function moveDirectoryContents(oldDir: string, newDir: string, onCopied?: () => void): Promise<void> {
  await mkdir(path.dirname(newDir), { recursive: true });
  try {
    await renameOriginal(oldDir, newDir);
  } catch {
    await ensureRoom(newDir, await dirSizeBytes(oldDir));
    let copied: string[];
    try {
      copied = await copyOriginalsFolder(oldDir, newDir);
    } catch (err) {
      // The caller only gets here with an empty (or missing) destination, so a partial copy is
      // safe to clear; the originals are still intact under oldDir.
      await removeOriginalsFolder(newDir).catch(() => {});
      throw err;
    }
    // The new folder is complete and verified from here on, so a crash while deleting the old one
    // must finish the move at startup, never roll it back.
    onCopied?.();
    await removeCopiedAndReport(oldDir, copied);
    return;
  }
  onCopied?.();
}

// Uploads and file moves may still write into the old folder while it's copied, so only what was
// copied is deleted. The move is already complete, so a file that won't delete (held open by
// another app) is only left behind.
async function removeCopiedAndReport(oldDir: string, copied: Iterable<string>): Promise<void> {
  try {
    const left = await removeCopiedOriginals(oldDir, copied);
    if (left.length > 0)
      log.warn(
        { left: left.slice(0, 20) },
        `[storage] ${left.length} file(s) arrived in ${oldDir} during the move and were left there`,
      );
  } catch (err) {
    log.warn({ err }, `[storage] Moved the library but couldn't delete everything left in ${oldDir}`);
  }
}

// Same folder, or one inside the other, once links and (off Linux) letter case are set aside.
function overlap(a: string, b: string): "same" | "nested" | null {
  const norm = (p: string) => (process.platform === "linux" ? canonicalPath(p) : canonicalPath(p).toLowerCase());
  const [na, nb] = [norm(a), norm(b)];
  if (na === nb) return "same";
  return isWithin(na, nb) || isWithin(nb, na) ? "nested" : null;
}

// Rewrites every absolute path stored under the old library root. Everything under it moved,
// files imported in place from inside it too. Either separator: a Windows install stores backslashes.
async function relinkAbsolutePaths(client: PoolClient, oldDir: string, newDir: string): Promise<void> {
  const columnsByTable: Array<[string, string[]]> = [
    ["photos", ["display_path", "thumb_path"]],
    ["species", ["reference_display_path", "reference_thumb_path"]],
    ["species_reference_photos", ["display_path", "thumb_path"]],
    ["originals", ["ref"]],
    ["trips", ["source_folder", "destination_folder"]],
    // Files still on their way into the library (on this computer, so not moved) go to the new one.
    ["filing_queue", ["folder"]],
  ];
  for (const [table, columns] of columnsByTable) {
    for (const column of columns) {
      await client.query(
        `UPDATE ${table} SET ${column} = $2 || substring(${column} from length($1) + 1)
         WHERE ${column} = $1 OR ${insideFolderSql("$1::text", column)}`,
        [oldDir, newDir],
      );
    }
  }
  const watched = await getInstallSetting<Array<{ path: string }>>(client, "watched_folders");
  if (watched?.some((f) => movedPath(f.path, oldDir, newDir) !== f.path))
    await setInstallSetting(
      client,
      "watched_folders",
      watched.map((f) => ({ ...f, path: movedPath(f.path, oldDir, newDir) })),
    );
}

const movedPath = (p: string, oldDir: string, newDir: string) =>
  p === oldDir || p.startsWith(oldDir + "/") || p.startsWith(oldDir + "\\") ? newDir + p.slice(oldDir.length) : p;

// With the old folder gone, the new one must hold the library, or every photo would point at nothing.
async function holdsLibrary(oldDir: string, newDir: string): Promise<boolean> {
  const { rows } = await pool.query<{ ref: string }>(
    `SELECT ref FROM originals WHERE ref_type = 'path' AND ${insideFolderSql("$1::text", "ref")} LIMIT 20`,
    [oldDir],
  );
  if (rows.length === 0) return true;
  const found = await Promise.all(
    rows.map((r) =>
      stat(movedPath(r.ref, oldDir, newDir)).then(
        () => true,
        () => false,
      ),
    ),
  );
  return found.some(Boolean);
}

// A merge's files may have new names ("-2"), so each moved file's records follow it by its old path.
async function relinkMergedFiles(client: PoolClient, moved: Map<string, string>): Promise<void> {
  const olds = [...moved.keys()];
  const news = [...moved.values()];
  await client.query(
    `UPDATE originals o SET ref = m.new FROM unnest($1::text[], $2::text[]) AS m(old, new)
      WHERE o.ref_type = 'path' AND o.ref = m.old`,
    [olds, news],
  );
  for (const column of ["display_path", "thumb_path"]) {
    await client.query(
      `UPDATE photos p SET ${column} = m.new FROM unnest($1::text[], $2::text[]) AS m(old, new) WHERE p.${column} = m.old`,
      [olds, news],
    );
  }
}

// Only files with a copy in `to` go: anything else in `from` may be newer than the move.
async function removeCopiedFrom(from: string, to: string): Promise<void> {
  const left = await removeFilesCopiedTo(from, to);
  if (left.length > 0)
    log.warn(
      { left: left.slice(0, 20) },
      `[storage] ${left.length} file(s) with no copy in ${to} were left in ${from}`,
    );
}

// Runs at startup before anything touches DATA_DIR. A leftover `migration` marker means a move
// was interrupted: if the old folder still has content the move never finished, so roll back;
// otherwise only the relink was pending, and it's safe to rerun (it matches nothing once applied).
// An unfinished copy whose old folder can't be read (an unplugged drive) waits for it to come back.
export async function recoverInterruptedStorageMigration(): Promise<void> {
  const { migration } = readLocalSettings();
  if (!migration) return;
  const { from, to } = migration;

  // A merge is never rolled back by removing `to`: it held another library before. Until the
  // records followed the files (copied), Lifer still uses `from`, whole; after, only `from` is left
  // to delete.
  if (migration.merge) {
    if (migration.copied) await removeCopiedFrom(from, to);
    writeLocalSettings({ migration: undefined });
    log.warn(
      `[storage] Finished an interrupted merge into ${to} on startup${migration.copied ? "" : " (still using " + from + ")"}.`,
    );
    return;
  }

  if (!migration.copied && !(await canRead(from))) {
    log.warn(`[storage] An interrupted move to ${to} waits for ${from} to be reachable again, still using it.`);
    return;
  }
  const moveNeverCompleted = !migration.copied && (await hasEntries(from));
  if (moveNeverCompleted) {
    await removeOriginalsFolder(to);
    writeLocalSettings({ dataDir: from, migration: undefined });
    log.warn(
      `[storage] An interrupted move to ${to} was rolled back on startup, still using ${from}. Retry from Settings when ready.`,
    );
    return;
  }

  // A finished copy whose old folder was only partly deleted: delete the rest.
  if (migration.copied) await removeCopiedFrom(from, to);
  await withTransaction((client) => relinkAbsolutePaths(client, from, to));
  writeLocalSettings({ dataDir: to, migration: undefined });
  log.warn(
    `[storage] Finished an interrupted move to ${to} on startup. If this was JUST resolved, restart Lifer once more so this process's own storage path picks it up too.`,
  );
}

export async function storageMoveRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  // Readable on every install; only desktop can change it (a server's library folder is its
  // LIFER_STORAGE_DIR bind mount).
  app.get(
    "/settings/storage",
    { preValidation: requireAuth, schema: { response: replies(StorageLocation) } },
    async () => {
      return { dataDir: DATA_DIR, changeable: SINGLE_USER_MODE };
    },
  );

  // A background job so a cross-drive copy can run as long as it needs. PUT still waits for the
  // result by default; ?background=1 returns at once and GET /settings/storage/status reports it.
  const storageMoveJob = createJob<StorageMoveResult>("storage-move");

  async function runStorageMove(
    ctx: JobContext<StorageMoveResult>,
    oldDir: string,
    dataDir: string,
    hadExistingContent: boolean,
    oldMissing: boolean,
    merge: boolean,
  ): Promise<StorageMoveResult> {
    if (hadExistingContent && merge) {
      writeLocalSettings({ migration: { from: oldDir, to: dataDir, merge: true } });
      ctx.update({ phase: "moving" });
      let moved: Map<string, string>;
      try {
        await ensureRoom(dataDir, await dirSizeBytes(oldDir));
        moved = await mergeOriginalsFolder(oldDir, dataDir);
        // From here a failure leaves the copies made, so nothing may write until the restart.
        awaitingRestart = true;
      } catch (err) {
        // `from` is untouched and Lifer's records still point there; copies already made stay.
        writeLocalSettings({ migration: undefined });
        throw new Error(`Couldn't merge your library: ${(err as Error).message}`, { cause: err });
      }
      ctx.update({ phase: "relinking" });
      await withTransaction(async (client) => {
        await relinkMergedFiles(client, moved);
        await relinkAbsolutePaths(client, oldDir, dataDir);
      });
      // Only once the records point at the copies may the old folder go. A crash before this line
      // leaves Lifer on `from` with nothing lost.
      writeLocalSettings({
        dataDir,
        migration: { from: oldDir, to: dataDir, merge: true, copied: true },
        scanLibraryOnStart: true,
      });
      // Lifer's own record there wasn't merged; the new folder's is rewritten from the database.
      await removeOriginalsFolder(path.join(oldDir, ".lifer")).catch((err: unknown) =>
        log.warn({ err }, `[storage] Couldn't delete Lifer's old record in ${oldDir}`),
      );
      await removeCopiedAndReport(oldDir, moved.keys());
    } else if (hadExistingContent) {
      // Recorded before a single file moves, so a crash from here on is recoverable at startup.
      writeLocalSettings({ migration: { from: oldDir, to: dataDir } });
      ctx.update({ phase: "moving" });
      let copied = false;
      try {
        await moveDirectoryContents(oldDir, dataDir, () => {
          // The files are in the new folder now: writes to the old one would be lost.
          awaitingRestart = copied = true;
          writeLocalSettings({ migration: { from: oldDir, to: dataDir, copied: true } });
        });
      } catch (err) {
        // Before the copy completed, nothing (or only a since-cleared partial copy) moved, so `from`
        // still holds the real data. After, startup recovery must finish the move.
        if (!copied) writeLocalSettings({ migration: undefined });
        throw new Error(`Couldn't move your library: ${(err as Error).message}`, { cause: err });
      }
      ctx.update({ phase: "relinking" });
      // On failure the marker stays: the files already moved, so startup recovery finishes it.
      await withTransaction((client) => relinkAbsolutePaths(client, oldDir, dataDir));
    } else {
      await mkdir(dataDir, { recursive: true });
      // The old folder is gone, so this is the person pointing Lifer at where they moved it.
      if (oldMissing) await withTransaction((client) => relinkAbsolutePaths(client, oldDir, dataDir));
    }

    writeLocalSettings({ dataDir, migration: undefined });
    awaitingRestart = true;
    return { dataDir, previousDataDir: oldDir, filesMoved: hadExistingContent, restartRequired: true };
  }

  // Moves everything under DATA_DIR to the chosen folder and rewrites stored paths to match.
  // Picking the old location again moves it back. Confirmation lives in the Settings UI.
  app.put(
    "/settings/storage",
    {
      preValidation: [requireAuth, desktopOnly],
      schema: {
        // Absolute is checked in the handler, where path.isAbsolute knows this platform's rules.
        body: Type.Object(
          {
            dataDir: Type.String({ minLength: 1 }),
            merge: Type.Optional(
              Type.Boolean({
                description:
                  "Into a folder that already has files (another library): add to it, never replacing a file, and import its photos in place after the restart",
              }),
            ),
          },
          { additionalProperties: false },
        ),
        querystring: Type.Object({ background: Flag("1 to start the move and return at once, for polling") }),
        response: replies(StorageMoveOutcome),
      },
    },
    async (request, reply) => {
      const { dataDir } = request.body;
      if (!path.isAbsolute(dataDir)) {
        return reply.code(400).send({ error: "dataDir must be an absolute path" });
      }
      const clash = overlap(dataDir, DATA_DIR);
      if (clash === "same") {
        return reply
          .code(400)
          .send({ error: "That's already the current storage location", code: "already_library_folder" });
      }
      if (clash) {
        return reply.code(400).send({
          error: "Choose a folder that isn't inside your library and doesn't contain it",
          code: "library_folder_overlap",
        });
      }
      const { running, result, error } = storageMoveJob.status;
      if (running || result || (error && awaitingRestart)) {
        // A finished move (or one that failed after its copy) still needs a restart before DATA_DIR
        // reflects it; moving again from the stale DATA_DIR would move a folder that is already gone.
        return reply.code(409).send({
          error: running
            ? "Your library is already being moved"
            : `Restart ${appName()} before moving the library again`,
        });
      }

      // Review's background imports write originals too, though they are not jobs.
      if ([...runningJobNames].some((name) => FILE_JOBS.test(name)) || setAsideImporting()) {
        return reply
          .code(409)
          .send({ error: `Wait for ${appName()} to finish moving or importing files, then move the library` });
      }
      const oldDir = DATA_DIR;
      const hadExistingContent = await hasEntries(oldDir);
      const oldMissing = await stat(oldDir).then(
        () => false,
        () => true,
      );
      if (oldMissing && !(await holdsLibrary(oldDir, dataDir))) {
        return reply.code(409).send({
          error:
            "That folder doesn't hold your library. Connect your library's drive, or choose the folder you moved it to.",
        });
      }
      const merge = request.body.merge === true;
      if (hadExistingContent && !merge && (await hasEntries(dataDir))) {
        return reply.code(409).send({
          error: "That folder already has files in it. Merge your library into it, or choose an empty folder",
          code: "folder_not_empty",
        });
      }

      if (
        !storageMoveJob.start((ctx) => runStorageMove(ctx, oldDir, dataDir, hadExistingContent, oldMissing, merge), {
          phase: "preparing",
          currentItem: dataDir,
        })
      ) {
        return reply.code(409).send({ error: "Your library is already being moved" });
      }
      if (request.query.background === "1") return { started: true };
      await storageMoveJob.settled();
      const status = storageMoveJob.status;
      if (status.result) return status.result;
      // The job's error is already a user-facing message, so it's sent as is.
      return reply.code(500).send({ error: status.error ?? "Couldn't move this library", code: "storage_move_failed" });
    },
  );

  app.get(
    "/settings/storage/status",
    { preValidation: [requireAuth, desktopOnly], schema: { response: replies(AnyJobStatus) } },
    async () => storageMoveJob.status,
  );
}
