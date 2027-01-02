// Photos an import set aside because it couldn't settle their species (none, or several). Kept in
// set_aside_files so they're tried again, in the background, once the matching rules
// (MATCHER_VERSION) or the catalog change, and listed in Settings > Library for the user to settle.
// A file on an unplugged drive waits until the drive is back.
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type, type Static } from "typebox";
import type { CullMarksOption, Mode } from "@lifer/shared";
import { pool, withTransaction } from "@lifer/core/db.js";
import { log } from "@lifer/core/lib/log.js";
import { mapWithConcurrency } from "@lifer/core/lib/concurrency.js";
import { moveToFolder } from "@lifer/core/lib/safeFs.js";
import { isRawFile, VENDOR_RAW_EXTENSIONS } from "@lifer/core/uploads/formats.js";
import { PhotoSuggestions } from "../captures/responses.js";
import { identifyFile, MODELS_NOT_READY, UNREADABLE } from "../imports/identifyRoutes.js";
import { requireAuth } from "../auth/session.js";
import { friendlyFsErrorMessage } from "../lib/friendlyFsError.js";
import { restoreCaptures, trashCaptures } from "../captures/trash.js";
import { sendFilePreview } from "../lib/filePreview.js";
import { createJob, runningJobNames, type JobContext } from "../lib/job.js";
import { installHasMode, userModes } from "../lib/modes.js";
import { Nullable, Ok, Uuid, replies, withSchemas } from "../lib/schema.js";
import { getAppliedCatalogVersion } from "../species/catalogSeedUpdate.js";
import { catchUpPhotoBackfills } from "../species/embeddingBackfill.js";
import { MATCHER_VERSION } from "../species/matchByKeywords.js";
import {
  isReadableDir,
  resolveChosenVolumeDestination,
  resolveOriginalPath,
  resolveOriginalPaths,
  VOLUME_ORIGINALS_SUBDIR,
} from "../storageVolumes/resolve.js";
import { DATA_DIR, ORIGINALS_DIR } from "@lifer/core/config.js";
import { stemOf } from "../trips/rawLink.js";
import { immichReachable, immichThumbnail, retryImmichAsset } from "../integrations/immich/sync.js";
import {
  folderKey,
  recoverJpeg,
  recoverRaw,
  recoveredVolumeTag,
  type JpegOutcome,
  type VolumeContext,
} from "./reimport.js";
import { isAppStaging, tidyStaging } from "./appStaging.js";
import { appName } from "../lib/appBuild.js";

type Tried = { row: Row; status: string };
// Held while an undo moves photos back into staging, for the next pass.
let tidyLater: Tried[] = [];

/** Once photos staged for an app import are settled, their leftover copies and sidecars go, with
 *  the ones a retry left out on purpose. */
async function tidyStagedRoots(tried: Tried[]): Promise<void> {
  if (undoing > 0) return void tidyLater.push(...tried);
  const all = [...tidyLater, ...tried];
  tidyLater = [];
  const roots = new Map<string, { userId: string; skipped: string[] }>();
  for (const { row, status } of all) {
    if (!isAppStaging(row.root)) continue;
    const at = roots.get(row.root) ?? { userId: row.user_id, skipped: [] };
    if (["rejected", "ignored", "already-known"].includes(status)) at.skipped.push(row.path);
    roots.set(row.root, at);
  }
  for (const [root, { userId, skipped }] of roots)
    await tidyStaging(root, userId, skipped).catch((err: unknown) =>
      log.warn({ err }, "[set-aside] Couldn't tidy a staging folder"),
    );
}

/** How a walk imports, kept with each file it sets aside so a retry or a pick goes the same way. */
export interface ImportContext {
  root: string;
  volumeContext: VolumeContext | null;
  organize: boolean;
  foreign: boolean;
  cullOption: CullMarksOption;
}

export interface Versions {
  matcher: number;
  catalog: number | null;
}

export async function currentVersions(): Promise<Versions> {
  return { matcher: MATCHER_VERSION, catalog: await getAppliedCatalogVersion(pool) };
}

/** Keeps a file the import couldn't settle, or forgets it once it's settled (imported, already
 *  known, or left out as a reject). An ignored file keeps its row, so it can be brought back. */
export async function noteOutcome(
  userId: string,
  absolutePath: string,
  outcome: JpegOutcome,
  ctx: ImportContext,
  versions: Versions,
  /** Why it couldn't be brought in, for a staged photo whose import failed. */
  error: string | null = null,
): Promise<void> {
  if (outcome.status === "ignored") return;
  if (outcome.status !== "ambiguous" && outcome.status !== "unrecognized" && outcome.status !== "not-wildlife") {
    await pool.query(`DELETE FROM set_aside_files WHERE user_id = $1 AND path = $2`, [userId, absolutePath]);
    return;
  }
  const tag = await recoveredVolumeTag(userId, absolutePath, ctx.volumeContext, false, ctx.foreign);
  await pool.query(
    `INSERT INTO set_aside_files (user_id, path, root, volume_id, volume_relative_path, volume_walk, content_hash,
       status, scientific_names, keywords, organize, foreign_folder, cull_option, matcher_version, catalog_version,
       looks_like, wildlife_checked, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
     ON CONFLICT (user_id, path) DO UPDATE SET
       root = EXCLUDED.root, volume_id = EXCLUDED.volume_id, volume_relative_path = EXCLUDED.volume_relative_path,
       volume_walk = EXCLUDED.volume_walk, status = EXCLUDED.status, scientific_names = EXCLUDED.scientific_names,
       keywords = EXCLUDED.keywords, organize = EXCLUDED.organize, foreign_folder = EXCLUDED.foreign_folder,
       cull_option = EXCLUDED.cull_option, matcher_version = EXCLUDED.matcher_version,
       catalog_version = EXCLUDED.catalog_version, last_tried_at = now(), looks_like = EXCLUDED.looks_like,
       wildlife_checked = EXCLUDED.wildlife_checked, error = EXCLUDED.error,
       -- A guess about other bytes (the file was edited since) no longer applies.
       suggestion = CASE WHEN set_aside_files.content_hash = EXCLUDED.content_hash THEN set_aside_files.suggestion END,
       content_hash = EXCLUDED.content_hash`,
    [
      userId,
      absolutePath,
      ctx.root,
      tag.volumeId,
      tag.volumeRelativePath,
      ctx.volumeContext != null,
      outcome.contentHash,
      outcome.status === "not-wildlife" ? (outcome.sure ? "not_wildlife" : "maybe_wildlife") : outcome.status,
      outcome.status === "ambiguous" ? outcome.scientificNames : [],
      outcome.candidates,
      ctx.organize,
      ctx.foreign,
      ctx.cullOption,
      versions.matcher,
      versions.catalog,
      outcome.status === "not-wildlife" ? outcome.looksLike : null,
      outcome.status === "unrecognized" && !!outcome.wildlifeChecked,
      error,
    ],
  );
}

/** iNaturalist's guess for a set-aside file, from the import's lookup. */
export async function saveSuggestion(userId: string, contentHash: string, suggestion: unknown): Promise<void> {
  await pool.query(`UPDATE set_aside_files SET suggestion = $3 WHERE user_id = $1 AND content_hash = $2`, [
    userId,
    contentHash,
    JSON.stringify(suggestion),
  ]);
}

interface Row {
  id: string;
  user_id: string;
  path: string;
  root: string;
  volume_id: string | null;
  volume_relative_path: string | null;
  volume_walk: boolean;
  organize: boolean;
  foreign_folder: boolean;
  cull_option: CullMarksOption;
  import_batch_id: string | null;
  immich_asset_id: string | null;
}
const ROW_COLUMNS = `id, user_id, path, root, volume_id, volume_relative_path, volume_walk, organize, foreign_folder, cull_option, import_batch_id, immich_asset_id`;

/** Where a row's file is now; null while its drive or folder isn't connected; "gone" when the
 *  drive is there but the file isn't. */
async function locate(row: Row): Promise<{ path: string; volumeContext: VolumeContext | null } | null | "gone"> {
  // An Immich photo's file is in Immich: there while the server answers.
  if (row.immich_asset_id) return (await immichReachable(row.user_id)) ? { path: row.path, volumeContext: null } : null;
  let file = row.path;
  if (row.volume_id) {
    const resolved = await resolveOriginalPath({
      ref: row.path,
      volume_id: row.volume_id,
      volume_relative_path: row.volume_relative_path,
    });
    if (!resolved.connected || !resolved.path) return null;
    file = resolved.path;
  } else if (!isReadableDir(row.root)) return null;
  // An empty root is most likely an unmounted mount point, not a folder whose photos were deleted.
  if (!existsSync(file)) return (await readdir(row.root).catch(() => [])).length > 0 ? "gone" : null;
  const volumeContext =
    row.volume_walk && row.volume_id ? await resolveChosenVolumeDestination(row.user_id, row.volume_id) : null;
  return { path: file, volumeContext };
}

// The photo's RAW, which the walk couldn't pair while the photo had no species: in the photo's
// folder or a RAW folder beside it, as Lifer and most layouts keep them.
async function attachRawTwin(userId: string, photoPath: string, ctx: ImportContext): Promise<void> {
  const dir = path.dirname(photoPath);
  const parent = path.dirname(dir);
  const stem = stemOf(path.basename(photoPath));
  const siblings = (await readdir(parent, { withFileTypes: true }).catch(() => []))
    .filter((d) => d.isDirectory() && /raw/i.test(d.name))
    .map((d) => path.join(parent, d.name));
  for (const folder of new Set([dir, ...siblings]))
    for (const name of await readdir(folder).catch(() => [] as string[])) {
      if (stemOf(name) !== stem || !VENDOR_RAW_EXTENSIONS.has(path.extname(name).toLowerCase())) continue;
      await recoverRaw(userId, path.join(folder, name), ctx.volumeContext, ctx.organize, ctx.foreign).catch(
        (err: unknown) => log.warn({ err, file: name }, "[set-aside] Couldn't add the photo's RAW"),
      );
    }
}

// Undos in progress: no retry pass starts under one.
let undoing = 0;

// Files being tried right now, by the retry or a pick, so one file is never imported twice at once.
const busy = new Set<string>();

/** Tries one set-aside file again, as the species the user picked when given. Returns the outcome,
 *  "waiting" while its drive isn't connected, or "gone" (and forgets it) when the file is. */
async function tryAgain(
  row: Row,
  versions: Versions,
  forcedSpeciesId: string | null = null,
  forcedMode: Exclude<Mode, "wildlife"> | null = null,
): Promise<JpegOutcome["status"] | "waiting" | "gone" | "busy"> {
  if (row.immich_asset_id) {
    if (busy.has(row.immich_asset_id)) return "busy";
    busy.add(row.immich_asset_id);
    try {
      return await retryImmichAsset(row.user_id, row.immich_asset_id, row.path, forcedSpeciesId, forcedMode);
    } finally {
      busy.delete(row.immich_asset_id);
    }
  }
  const where = await locate(row);
  if (where === null) return "waiting";
  if (where === "gone") {
    await pool.query(`DELETE FROM set_aside_files WHERE id = $1`, [row.id]);
    return "gone";
  }
  if (busy.has(where.path)) return "busy";
  busy.add(where.path);
  try {
    const ctx: ImportContext = {
      root: row.root,
      volumeContext: where.volumeContext,
      organize: row.organize,
      foreign: row.foreign_folder,
      cullOption: row.cull_option,
    };
    // A RAW whose edited copy is in Lifer joins that photo rather than becoming another.
    if (await isRawFile(where.path)) {
      const raw = await recoverRaw(row.user_id, where.path, ctx.volumeContext, ctx.organize, ctx.foreign);
      if (raw.status === "recovered") {
        await pool.query(`DELETE FROM set_aside_files WHERE id = $1`, [row.id]);
        return raw.status;
      }
    }
    const outcome = await recoverJpeg(
      row.user_id,
      where.path,
      ctx.volumeContext,
      ctx.organize,
      ctx.foreign,
      { option: ctx.cullOption },
      forcedSpeciesId,
      null,
      forcedMode,
    );
    // Its drive came back under another name: the row moves to the file's path now.
    if (where.path !== row.path) await pool.query(`DELETE FROM set_aside_files WHERE id = $1`, [row.id]);
    await noteOutcome(row.user_id, where.path, outcome, ctx, versions);
    if (outcome.status === "recovered") await attachRawTwin(row.user_id, where.path, ctx);
    const captureId = "captureId" in outcome ? outcome.captureId : null;
    // Only a photo this import brings in is the batch's to undo. One already in Lifer counts only
    // when it's this file's own photo an earlier undo put in the Trash: it comes back from there.
    let ours = outcome.status === "recovered";
    if (!ours && row.import_batch_id && captureId) {
      const undone = await pool.query(
        `SELECT 1 FROM originals o JOIN captures_all c ON c.id = o.capture_id
          WHERE o.capture_id = $1 AND o.ref = $2 AND c.deleted_at IS NOT NULL`,
        [captureId, where.path],
      );
      ours = undone.rows.length > 0 && (await restoreCaptures(row.user_id, [captureId])).length > 0;
    }
    if (ours && row.import_batch_id && captureId) {
      await pool.query(
        `UPDATE set_aside_import_batch_files SET capture_id = $3 WHERE batch_id = $1 AND set_aside_id = $2`,
        [row.import_batch_id, row.id, captureId],
      );
    }
    return outcome.status;
  } finally {
    busy.delete(where.path);
  }
}

// The folder a path is in, as folderOf in the web app reads it.
const folderSql = (p: string) => `regexp_replace(${p}, '[\\\\/][^\\\\/]*$', '')`;
// Every folder above a path ("" for a drive's root, with from = 1): matched by equality, so a rule is
// one index lookup per level rather than a prefix test of every rule against every photo. Wrapped in
// ARRAY(...) where matched, so it's listed once per photo, not once per rule.
const ancestorsSql = (p: string, from = 2) =>
  `(SELECT left(${p}, n - 1) FROM generate_series(${from}, length(${p})) n WHERE substr(${p}, n, 1) IN ('/', '\\'))`;
// In an ignored folder, by path or, on a drive mounted under another name now, by drive-relative path.
// The rules are an uncorrelated IN, hashed once per query; IS TRUE keeps Postgres from turning it into
// a join that probes the rules' index for every folder of every photo, which is slower.
export const inIgnoredFolder = (f: string) => `(EXISTS (SELECT 1 FROM ${ancestorsSql(`${f}.path`)} a(dir)
    WHERE ((${f}.user_id, a.dir) IN (SELECT d.user_id, d.path FROM ignored_library_folders d)) IS TRUE)
  OR (${f}.volume_id IS NOT NULL AND EXISTS (SELECT 1 FROM ${ancestorsSql(`${f}.volume_relative_path`, 1)} a(dir)
    WHERE ((${f}.user_id, ${f}.volume_id, a.dir) IN
      (SELECT d.user_id, d.volume_id, d.volume_relative_path FROM ignored_library_folders d)) IS TRUE)))`;

// Photos left out as not wildlife wait for the person ("Import anyway"), never a retry; ignored ones too.
const STALE = `(status IN ('ambiguous', 'unrecognized') AND (matcher_version < $1 OR catalog_version IS DISTINCT FROM $2)
  AND NOT EXISTS (SELECT 1 FROM ignored_library_files i
    WHERE i.user_id = set_aside_files.user_id AND i.content_hash = set_aside_files.content_hash)
  AND NOT ${inIgnoredFolder("set_aside_files")})`;
const BATCH = 100;
// Jobs that rewrite paths or the catalog under a retry's feet, or a walk that writes these rows.
const PAUSE_JOBS = [
  "library-reimport",
  "catalog-update",
  "storage-move",
  "reorganize-originals",
  "refile-originals",
  "pack-removal",
];

const retryJob = createJob<{ imported: number }>("set-aside-retry", undefined, { silent: true });

// Resumable as it goes: each file tried is stamped with the current versions, so a restart picks
// up with the rest. Files on unplugged drives keep their old versions and wait.
async function runRetry(signal: AbortSignal): Promise<{ imported: number }> {
  const versions = await currentVersions();
  let imported = 0;
  let after = "00000000-0000-0000-0000-000000000000";
  const tried: Tried[] = [];
  for (;;) {
    const rows = await pool.query<Row>(
      `SELECT ${ROW_COLUMNS} FROM set_aside_files WHERE ${STALE} AND id > $3 ORDER BY id LIMIT ${BATCH}`,
      [versions.matcher, versions.catalog, after],
    );
    if (rows.rows.length === 0) break;
    for (const row of rows.rows) {
      if (signal.aborted) return { imported };
      after = row.id;
      try {
        const status = await tryAgain(row, versions);
        tried.push({ row, status });
        if (status === "recovered") imported++;
      } catch (err) {
        log.warn({ err, file: row.path }, "[set-aside] Couldn't try a set-aside photo again");
        // Not again until the next matcher or catalog change.
        await pool.query(
          `UPDATE set_aside_files SET matcher_version = $2, catalog_version = $3, last_tried_at = now() WHERE id = $1`,
          [row.id, versions.matcher, versions.catalog],
        );
      }
    }
  }
  await tidyStagedRoots(tried);
  if (imported > 0) {
    log.info({ imported }, "[set-aside] Imported photos that now match a species");
    catchUpPhotoBackfills();
  }
  return { imported };
}

/** One retry pass now, waiting for it: for tests. */
export async function retrySetAside(): Promise<{ imported: number } | null> {
  retryJob.start((ctx) => runRetry(ctx.signal));
  await retryJob.settled();
  return retryJob.status.result;
}

// Photos the user is adding as General or Vehicles: they keep their left-out status until imported,
// so the list still shows them, and carry their batch's mode, so a restart resumes each as its own.
const PENDING_MODE = `f.status IN ('not_wildlife', 'maybe_wildlife')
  AND EXISTS (SELECT 1 FROM set_aside_import_batches b WHERE b.id = f.import_batch_id AND b.mode IS NOT NULL)`;
type AddMode = "general" | "vehicles";

const generalJob = createJob<{ added: number }>("set-aside-general");
// One run adds every user's pending photos; each user's own count, for their status.
let addedByUser = new Map<string, number>();

async function runAddToMode(ctx: JobContext<{ added: number }>): Promise<{ added: number }> {
  const versions = await currentVersions();
  const total = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM set_aside_files f WHERE ${PENDING_MODE}`,
  );
  ctx.update({ processed: 0, total: total.rows[0].n });
  addedByUser = new Map();
  let added = 0;
  let processed = 0;
  let after = "00000000-0000-0000-0000-000000000000";
  const tried: Tried[] = [];
  for (;;) {
    const rows = await pool.query<Row & { mode: AddMode }>(
      `SELECT ${ROW_COLUMNS}, (SELECT b.mode FROM set_aside_import_batches b WHERE b.id = f.import_batch_id) AS mode
         FROM set_aside_files f WHERE ${PENDING_MODE} AND f.id > $1 ORDER BY f.id LIMIT ${BATCH}`,
      [after],
    );
    if (rows.rows.length === 0) break;
    for (const row of rows.rows) {
      if (ctx.signal.aborted) return { added };
      after = row.id;
      let status: Awaited<ReturnType<typeof tryAgain>> | "failed" = "failed";
      try {
        status = await tryAgain(row, versions, null, row.mode);
      } catch (err) {
        log.warn({ err, file: row.path, mode: row.mode }, "[set-aside] Couldn't add a photo to a mode");
      }
      tried.push({ row, status });
      if (status === "recovered") {
        added++;
        addedByUser.set(row.user_id, (addedByUser.get(row.user_id) ?? 0) + 1);
      }
      // Waiting for its drive (or another import): picked up on a later pass. Anything else stays
      // left out, listed as before, and isn't tried again on its own.
      else if (status !== "waiting" && status !== "busy")
        await pool.query(`UPDATE set_aside_files SET import_batch_id = NULL WHERE id = $1`, [row.id]);
      ctx.update({ processed: ++processed });
    }
  }
  await tidyStagedRoots(tried);
  if (added > 0) catchUpPhotoBackfills();
  return { added };
}

/** "Add as General photos" (or Vehicle photos): set-aside photos by id (Review's too), or a whole
 *  left-out group. One background job, resumed after a restart; undone, as one batch, by undoImportAnyway. */
export async function addAsGeneral(
  userId: string,
  ids: string[] | null,
  kind: "notWildlife" | "maybeWildlife" | null,
  mode: AddMode = "general",
): Promise<{ queued: number; batchId: string | null }> {
  const result = await withTransaction(async (client) => {
    await client.query(
      `DELETE FROM set_aside_import_batches WHERE user_id = $1 AND created_at < now() - interval '1 day'`,
      [userId],
    );
    const batch = await client.query<{ id: string }>(
      `INSERT INTO set_aside_import_batches (user_id, mode) VALUES ($1, $2) RETURNING id`,
      [userId, mode],
    );
    const batchId = batch.rows[0].id;
    const res = await client.query(
      `WITH picked AS (
         SELECT f.* FROM set_aside_files f
          WHERE ${STILL_SET_ASIDE} AND f.status = ANY($5)
            AND ($2::uuid[] IS NULL OR f.id = ANY($2)) AND ($3::text[] IS NULL OR f.status = ANY($3))
          FOR UPDATE OF f),
       kept AS (
         INSERT INTO set_aside_import_batch_files (batch_id, set_aside_id, snapshot)
         SELECT $4, id, to_jsonb(picked) FROM picked)
       -- A Review photo the person filed in a mode is no longer retried as wildlife; Undo restores its status.
       UPDATE set_aside_files f SET import_batch_id = $4,
              status = CASE WHEN f.status IN ('ambiguous', 'unrecognized') THEN 'not_wildlife' ELSE f.status END
         FROM picked WHERE f.id = picked.id`,
      [
        userId,
        ids,
        kind ? STATUSES[kind] : null,
        batchId,
        ids ? STATUSES.ignored : [...STATUSES.notWildlife, ...STATUSES.maybeWildlife],
      ],
    );
    const queued = res.rowCount ?? 0;
    if (queued === 0) await client.query(`DELETE FROM set_aside_import_batches WHERE id = $1`, [batchId]);
    return { queued, batchId: queued > 0 ? batchId : null };
  });
  if (result.queued) generalJob.start(runAddToMode);
  return result;
}

/** Stops adding this user's photos to a mode. Photos already added stay (Undo still takes them
 *  back); the rest are left out again exactly as before, so no later pass picks them up. */
export async function cancelAddToMode(userId: string): Promise<void> {
  // One run serves every user: stop it, put this user's back, then resume anyone else's. The
  // guard keeps tick() from starting a run that re-adds them in between.
  undoing++;
  try {
    generalJob.cancel();
    await generalJob.settled();
    await pool.query(
      `UPDATE set_aside_files f SET import_batch_id = NULL, status = COALESCE(s.snapshot->>'status', f.status)
         FROM set_aside_import_batch_files s
        WHERE s.batch_id = f.import_batch_id AND s.set_aside_id = f.id AND f.user_id = $1 AND ${PENDING_MODE}`,
      [userId],
    );
    const others = await pool.query(`SELECT 1 FROM set_aside_files f WHERE ${PENDING_MODE} LIMIT 1`);
    if (others.rows.length > 0) generalJob.start(runAddToMode);
  } finally {
    undoing--;
  }
}

// Starts a pass when a file tried with older rules or an older catalog can be reached.
async function tick(): Promise<void> {
  if (undoing > 0 || retryJob.status.running || PAUSE_JOBS.some((name) => runningJobNames.has(name))) return;
  if (!generalJob.status.running) {
    const pending = await pool.query<Row>(
      `SELECT DISTINCT ON (root, volume_id) ${ROW_COLUMNS} FROM set_aside_files f WHERE ${PENDING_MODE}`,
    );
    for (const row of pending.rows)
      if ((await locate(row)) !== null) {
        if (undoing > 0) return;
        generalJob.start(runAddToMode);
        break;
      }
  }
  const versions = await currentVersions();
  const places = await pool.query<Row>(
    `SELECT DISTINCT ON (root, volume_id) ${ROW_COLUMNS} FROM set_aside_files WHERE ${STALE}`,
    [versions.matcher, versions.catalog],
  );
  for (const row of places.rows)
    if ((await locate(row)) !== null) {
      // An undo may have begun during the looks above; a pass now would import what it takes back.
      if (undoing > 0) return;
      retryJob.start((ctx) => runRetry(ctx.signal));
      return;
    }
}

const POLL_MS = 60_000;

// Skipped while Wildlife is off, so turning it off stops the retries without a restart.
const retrySoon = () =>
  void installHasMode("wildlife")
    .then((on) => (on ? tick() : undefined))
    .catch((err: unknown) => log.warn({ err }, "[set-aside] check failed"));

/** Tries set-aside files again now and whenever the matcher, the catalog (an update applied) or a
 *  drive (plugged back in) changes. A look a minute is one small query. */
export function startSetAsideRetries(): void {
  setInterval(retrySoon, POLL_MS).unref();
  retrySoon();
}

/** Imports set-aside files as the species the user picked: how many were, and how many were no
 *  longer in their folder (dropped from the list). The rest stay listed. */
// Set-aside photos an importAs is bringing in: no longer listed as waiting.
const importing = new Set<string>();
const IMPORT_CONCURRENCY = 4;
let importRuns = 0;
/** True while photos picked in Review import: a library scan then would race them for the same files. */
export const setAsideImporting = (): boolean => importRuns > 0;

export async function importAs(
  userId: string,
  ids: string[],
  speciesId: string,
): Promise<{ imported: number; gone: number }> {
  const fresh = ids.filter((id) => !importing.has(id));
  for (const id of fresh) importing.add(id);
  importRuns++;
  try {
    const rows = await pool.query<Row>(
      `SELECT ${ROW_COLUMNS} FROM set_aside_files WHERE user_id = $1 AND id = ANY($2)`,
      [userId, fresh],
    );
    const versions = await currentVersions();
    let settled = 0;
    let gone = 0;
    const tried: Tried[] = [];
    const tryOne = async (row: Row) => {
      // One bad file (a corrupt JPEG) mustn't stop the rest, nor the RAWs after them.
      try {
        const status = await tryAgain(row, versions, speciesId);
        tried.push({ row, status });
        if (status === "gone") gone++;
        else if (!["waiting", "busy", "ambiguous", "unrecognized"].includes(status)) settled++;
      } catch (err) {
        log.warn({ err, file: row.path }, "[set-aside] Couldn't import a set-aside photo");
      }
      importing.delete(row.id);
    };
    // JPEGs first, as a reimport does: a RAW joins the edited copy already in Lifer.
    const raw = (r: Row) => VENDOR_RAW_EXTENSIONS.has(path.extname(r.path).toLowerCase());
    await mapWithConcurrency(
      rows.rows.filter((r) => !raw(r)),
      IMPORT_CONCURRENCY,
      tryOne,
    );
    await mapWithConcurrency(rows.rows.filter(raw), IMPORT_CONCURRENCY, tryOne);
    await tidyStagedRoots(tried);
    if (settled > 0) catchUpPhotoBackfills();
    return { imported: settled, gone };
  } finally {
    importRuns--;
    for (const id of fresh) importing.delete(id);
  }
}

const Suggestion = Type.Object({
  inatTaxonId: Type.Integer(),
  scientificName: Type.String(),
  commonName: Nullable(Type.String()),
  exact: Type.Boolean(),
});

const SetAsideFile = Type.Object({
  id: Uuid(),
  path: Type.String({ description: "Where the file was when last tried" }),
  contentHash: Type.String(),
  status: Type.Union([
    Type.Literal("ambiguous"),
    Type.Literal("unrecognized"),
    Type.Literal("not_wildlife"),
    Type.Literal("maybe_wildlife"),
  ]),
  looksLike: Nullable(Type.String({ description: "What a photo left out as not wildlife looks like instead" })),
  keywords: Type.Array(Type.String(), { description: "The tags it carries" }),
  matchedTags: Type.Array(Type.String(), { description: "Its tags that name the species it could be" }),
  candidates: Type.Array(
    Type.Object({ id: Uuid(), scientificName: Type.String(), commonName: Nullable(Type.String()) }),
    { description: "The species it could be, when several matched" },
  ),
  suggestion: Nullable(Suggestion),
  error: Nullable(Type.String({ description: "Why its import failed, when it did" })),
  groupSize: Type.Integer({ description: "Photos like it in its folder waiting for the same answer, itself included" }),
  groupKey: Type.String({ description: "Equal for photos like each other in their folder" }),
});

const PAGE = 50;

export const LikeId = Uuid({
  description: "Instead of a list: every photo waiting for a species like this one in its folder, loaded or not",
});
export const ImportReply = Type.Object({
  imported: Type.Integer(),
  gone: Type.Integer({ description: "Files no longer in their folder, dropped from the list" }),
  queued: Type.Optional(Type.Integer({ description: "With like: how many are importing in the background" })),
});

// Already in Lifer since (another import, a drop): not worth listing, and the next retry forgets
// them. A photo in the Trash (an undone import) is listed again.
const NOT_IN_LIFER = `f.user_id = $1
  AND NOT EXISTS (SELECT 1 FROM originals o LEFT JOIN captures_all c ON c.id = o.capture_id
    WHERE o.user_id = f.user_id AND o.content_hash = f.content_hash AND c.deleted_at IS NULL)`;
const IGNORED_FILE = `EXISTS (SELECT 1 FROM ignored_library_files i WHERE i.user_id = f.user_id AND i.content_hash = f.content_hash)`;
const IGNORED = `(${IGNORED_FILE} OR ${inIgnoredFolder("f")})`;
export const STILL_SET_ASIDE = `${NOT_IN_LIFER} AND NOT ${IGNORED}`;

const STATUSES = {
  review: ["ambiguous", "unrecognized"],
  notWildlife: ["not_wildlife"],
  maybeWildlife: ["maybe_wildlife"],
  ignored: ["ambiguous", "unrecognized", "not_wildlife", "maybe_wildlife"],
} as const;
type Kind = keyof typeof STATUSES;
// A path filter as typed, escaped so a % or _ matches itself.
const pathLike = (q: string | undefined) => (q?.trim() ? `%${q.trim().replace(/[\\%_]/g, "\\$&")}%` : null);

// Ignored photos are listed apart, so they can be brought back; those in an ignored folder come back with it.
const ofKind = (kind: Kind) =>
  `${kind === "ignored" ? `${NOT_IN_LIFER} AND ${IGNORED_FILE} AND NOT ${inIgnoredFolder("f")}` : STILL_SET_ASIDE} AND f.status = ANY($2)`;

/** Photos waiting for a species: the Review badge. Those left out as not wildlife don't count, nor
 *  those being imported. */
export async function setAsideCount(userId: string, kind: Kind = "review"): Promise<number> {
  const res = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM set_aside_files f WHERE ${ofKind(kind)} AND f.id <> ALL($3::uuid[])`,
    [userId, STATUSES[kind], [...importing]],
  );
  return res.rows[0].n;
}

// "Like this one in its folder", for All like this and Review's sameGroup: same folder, same reason, the same species it
// could be, the same iNaturalist suggestion.
const groupKey = (f: string) =>
  `concat_ws(chr(31), ${folderSql(`${f}.path`)}, ${f}.status,
     (SELECT string_agg(n, ',' ORDER BY n) FROM unnest(${f}.scientific_names) n), ${f}.suggestion->>'inatTaxonId')`;

/** Every photo waiting for a species like `id` in its folder, itself included, loaded or not. */
async function filesLike(userId: string, id: string): Promise<{ id: string; content_hash: string }[]> {
  const res = await pool.query<{ id: string; content_hash: string }>(
    `SELECT f.id, f.content_hash FROM set_aside_files f, set_aside_files o
      WHERE o.id = $3 AND o.user_id = $1 AND ${ofKind("review")} AND f.id <> ALL($4::uuid[])
        AND ${groupKey("f")} = ${groupKey("o")}
      ORDER BY f.path`,
    [userId, STATUSES.review, id, [...importing]],
  );
  return res.rows;
}

/** Imports every photo like `like` in its folder as the species, in the background: a folder can
 *  hold thousands. They leave the list at once. Answers how many. */
export async function importLike(userId: string, like: string, speciesId: string): Promise<number> {
  // Held from the lookup on, so no scan starts before importAs takes over.
  importRuns++;
  try {
    const ids = (await filesLike(userId, like)).map((f) => f.id);
    if (ids.length > 0)
      void importAs(userId, ids, speciesId).catch((err: unknown) =>
        log.warn({ err }, "[set-aside] Couldn't import photos like this one"),
      );
    return ids.length;
  } finally {
    importRuns--;
  }
}

/** Ignores every photo like `like` in its folder. Answers their content hashes. */
export async function ignoreLike(userId: string, like: string): Promise<string[]> {
  const hashes = [...new Set((await filesLike(userId, like)).map((f) => f.content_hash))];
  await pool.query(
    `INSERT INTO ignored_library_files (user_id, content_hash) SELECT $1, unnest($2::text[])
     ON CONFLICT (user_id, content_hash) DO NOTHING`,
    [userId, hashes],
  );
  return hashes;
}

/** The folders photos waiting for a species are in, with how many each holds. */
export async function waitingFolders(userId: string): Promise<{ path: string; count: number }[]> {
  const res = await pool.query<{ path: string; count: number }>(
    `SELECT ${folderSql("f.path")} AS path, count(*)::int AS count FROM set_aside_files f
      WHERE ${ofKind("review")} AND f.id <> ALL($3::uuid[]) GROUP BY 1 ORDER BY 1`,
    [userId, STATUSES.review, [...importing]],
  );
  return res.rows;
}

/** An ignore rule as stored, so one taken away can come back as it was, drive and all. */
export interface FolderRule {
  path: string;
  volumeId: string | null;
  volumeRelativePath: string | null;
}
/** What choosing a folder changed: the rules it took away and the paths of those it added. */
export interface ChosenFolder {
  removed: FolderRule[];
  /** A folder on the way down couldn't be listed (its drive unplugged), so nothing changed. */
  unreadable?: boolean;
  added: string[];
}

/** Puts ignore rules back as they were. */
export async function restoreFolderRules(userId: string, rules: FolderRule[]): Promise<void> {
  if (rules.length === 0) return;
  await pool.query(
    `INSERT INTO ignored_library_folders (user_id, path, volume_id, volume_relative_path)
     SELECT $1, x.path, v.id, CASE WHEN v.id IS NOT NULL THEN x.rel END
       FROM unnest($2::text[], $3::uuid[], $4::text[]) x(path, volume, rel)
       -- Only the user's own drives or install roots: the rules come back from the web app.
       LEFT JOIN storage_volumes v ON v.id = x.volume AND (v.user_id = $1 OR v.user_id IS NULL)
     ON CONFLICT (user_id, path) DO NOTHING`,
    [userId, rules.map((r) => r.path), rules.map((r) => r.volumeId), rules.map((r) => r.volumeRelativePath)],
  );
}

/** Several chooseFolder results in order, as one: a rule one added and a later one removed was never there. */
export function netChosen(chosen: ChosenFolder[]): ChosenFolder {
  const net: ChosenFolder = { removed: [], added: [] };
  for (const { removed, added } of chosen) {
    const gone = removed.map((r) => r.path);
    net.removed.push(...removed.filter((r) => !net.added.includes(r.path)));
    net.added = net.added.filter((p) => !gone.includes(p)).concat(added);
  }
  return net;
}

/** chooseFolder for each of `dirs` in turn. One inside an ignored folder that can't be listed (an
 *  unplugged or unreadable drive) would count as chosen yet stay ignored, so the ones chosen so far go
 *  back and its name is answered instead, with `unreadableReply` for the 409. */
export async function chooseFolders(
  userId: string,
  dirs: string[],
): Promise<{ chosen: ChosenFolder[]; unreadable?: string }> {
  const chosen: ChosenFolder[] = [];
  for (const dir of dirs) {
    const result = await chooseFolder(userId, dir);
    if (result.unreadable) {
      await unchooseFolders(userId, chosen);
      return { chosen: [], unreadable: path.basename(dir) };
    }
    chosen.push(result);
  }
  return { chosen };
}

export const unreadableReply = (name: string) => ({
  error: `${name} is inside an ignored folder ${appName()} can't read.`,
  code: "ignored_folder_unreadable",
});

/** Takes back what chooseFolder changed, when the scan it was for didn't start. */
export async function unchooseFolders(userId: string, chosen: ChosenFolder[]): Promise<void> {
  const { removed, added } = netChosen(chosen);
  await pool.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path = ANY($2)`, [userId, added]);
  await restoreFolderRules(userId, removed);
}

/** Choosing a folder wins over an ignore holding it: that rule gives way to rules for the folders
 *  beside the way down to the chosen one (on disk, and those photos wait in), so only the chosen
 *  folder comes back. A rule also holds it
 *  through its drive mounted under another name now, and the rules made in its place keep that
 *  drive. Answers the rules removed and added, for Undo.
 *  shortcut: photos straight in a folder between the rule and the chosen one come back too, since a
 *  folder rule can't leave them out alone; add a no-subfolders rule if anyone minds. */
export async function chooseFolder(userId: string, root: string): Promise<ChosenFolder> {
  const rules = (
    await pool.query<{ path: string; volume_id: string | null; volume_relative_path: string | null }>(
      `SELECT path, volume_id, volume_relative_path FROM ignored_library_folders WHERE user_id = $1`,
      [userId],
    )
  ).rows;
  const remounted = await resolveOriginalPaths(rules.map((r) => ({ ref: r.path, ...r })));
  const chosen = folderKey(root);
  // Each holding rule with the spelling it holds the chosen folder by: as stored, or where its drive is now.
  const holding = rules
    .flatMap((r, i) => {
      const base = [r.path, remounted[i].path].find((b) => b && chosen.startsWith(folderKey(b)));
      return base ? [{ ...r, base }] : [];
    })
    // Deepest first: a folder beside the chosen one takes the drive of the rule nearest it.
    .sort((a, b) => b.base.length - a.base.length);
  if (holding.length === 0) return { removed: [], added: [] };
  const holderOf = (k: string) => holding.find((h) => k.startsWith(folderKey(h.base)));
  const beside = new Set<string>();
  for (let dir = root; path.dirname(dir) !== dir && holderOf(folderKey(path.dirname(dir))); dir = path.dirname(dir)) {
    const parent = path.dirname(dir);
    // Unreadable (an unplugged drive): its folders can't be listed to keep ignored, so the rule stays whole.
    const entries = await readdir(parent, { withFileTypes: true }).catch(() => null);
    if (!entries) return { removed: [], added: [], unreadable: true };
    for (const e of entries)
      if (e.isDirectory() && folderKey(path.join(parent, e.name)) !== folderKey(dir))
        beside.add(path.join(parent, e.name));
  }
  // Unplugged ones too: the folders photos wait in.
  const waiting = await pool.query<{ path: string }>(
    `SELECT DISTINCT ${folderSql("path")} AS path FROM set_aside_files WHERE user_id = $1`,
    [userId],
  );
  for (const { path: p } of waiting.rows) {
    const k = folderKey(p);
    if (holderOf(k) && !chosen.startsWith(k) && !k.startsWith(chosen)) beside.add(p);
  }
  const removed = holding.map((h) => ({
    path: h.path,
    volumeId: h.volume_id,
    volumeRelativePath: h.volume_relative_path,
  }));
  await pool.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path = ANY($2)`, [
    userId,
    removed.map((r) => r.path),
  ]);
  const existing = new Set(rules.map((r) => r.path));
  const added = [...beside].filter((p) => !existing.has(p));
  if (added.length > 0) {
    await ignoreFolders(userId, added);
    // Ones no set-aside photo tied to a drive take the removed rule's drive, so a remount still matches.
    const onDrive = added.flatMap((p) => {
      const h = holderOf(folderKey(p));
      return h?.volume_id && h.volume_relative_path !== null
        ? [{ p, volume: h.volume_id, rel: h.volume_relative_path + p.slice(h.base.length) }]
        : [];
    });
    if (onDrive.length > 0)
      await pool.query(
        `UPDATE ignored_library_folders d SET volume_id = x.volume, volume_relative_path = x.rel
           FROM unnest($2::text[], $3::uuid[], $4::text[]) x(path, volume, rel)
          WHERE d.user_id = $1 AND d.path = x.path AND d.volume_id IS NULL`,
        [userId, onDrive.map((o) => o.p), onDrive.map((o) => o.volume), onDrive.map((o) => o.rel)],
      );
  }
  return { removed, added };
}

/** The first of `paths` that is one of Lifer's library folders (the library, a drive's Lifer
 *  Originals) or holds one: ignoring it would empty every rescan. One inside is only skipped by rescans. */
async function libraryFolderAmong(userId: string, paths: string[]): Promise<string | undefined> {
  // Install roots (LIFER_LIBRARY_ROOTS) hold a Lifer Originals folder too.
  const drives = await pool.query<{ mount: string }>(
    `SELECT coalesce(last_known_mount_path, root_path) AS mount FROM storage_volumes
      WHERE ((user_id = $1 AND kind = 'drive') OR kind = 'root')
        AND coalesce(last_known_mount_path, root_path) IS NOT NULL`,
    [userId],
  );
  const library = [DATA_DIR, ORIGINALS_DIR, ...drives.rows.map((d) => path.join(d.mount, VOLUME_ORIGINALS_SUBDIR))].map(
    folderKey,
  );
  return paths.find((p) => library.some((l) => l.startsWith(folderKey(p))));
}

/** Ignores folders (and their subfolders), for this and every later scan. Each keeps its
 *  drive-relative path when a set-aside photo in it has one, so it still matches on a drive mounted
 *  under another name. Answers how many waiting photos that took out of Review. */
export async function ignoreFolders(userId: string, paths: string[]): Promise<number> {
  const before = await setAsideCount(userId);
  await pool.query(
    `INSERT INTO ignored_library_folders (user_id, path, volume_id, volume_relative_path)
     WITH v AS (
       SELECT DISTINCT ON (a.dir) a.dir, f.volume_id,
              left(f.volume_relative_path, length(f.volume_relative_path) - length(f.path) + length(a.dir)) AS rel
         FROM set_aside_files f, LATERAL ${ancestorsSql("f.path")} a(dir)
        WHERE f.user_id = $1 AND f.volume_id IS NOT NULL AND a.dir = ANY($2)
          AND right(f.path, length(f.path) - length(a.dir)) = right(f.volume_relative_path, length(f.path) - length(a.dir)))
     SELECT $1, p, v.volume_id, v.rel FROM unnest($2::text[]) p LEFT JOIN v ON v.dir = p
     ON CONFLICT (user_id, path) DO NOTHING`,
    [userId, paths],
  );
  return before - (await setAsideCount(userId));
}

/** Hands photos left out as not wildlife back to the import, unchecked: they're tried in the
 *  background (filed when a species matches, else listed for review). Recorded as one batch, so
 *  undoImportAnyway can take it back. */
export async function importAnyway(
  userId: string,
  ids: string[] | null,
  kind: Kind | null,
): Promise<{ queued: number; batchId: string | null }> {
  const result = await withTransaction(async (client) => {
    // Undo is offered right after, so a day's batches are plenty.
    await client.query(
      `DELETE FROM set_aside_import_batches WHERE user_id = $1 AND created_at < now() - interval '1 day'`,
      [userId],
    );
    const batch = await client.query<{ id: string }>(
      `INSERT INTO set_aside_import_batches (user_id) VALUES ($1) RETURNING id`,
      [userId],
    );
    const batchId = batch.rows[0].id;
    const res = await client.query(
      `WITH picked AS (
         SELECT f.* FROM set_aside_files f
          WHERE ${STILL_SET_ASIDE} AND f.status IN ('not_wildlife', 'maybe_wildlife')
            AND ($2::uuid[] IS NULL OR f.id = ANY($2)) AND ($3::text[] IS NULL OR f.status = ANY($3))
          FOR UPDATE OF f),
       kept AS (
         INSERT INTO set_aside_import_batch_files (batch_id, set_aside_id, snapshot)
         SELECT $4, id, to_jsonb(picked) FROM picked)
       UPDATE set_aside_files f
          SET status = 'unrecognized', wildlife_checked = true, looks_like = NULL, matcher_version = 0,
              import_batch_id = $4
         FROM picked WHERE f.id = picked.id`,
      [userId, ids, kind ? STATUSES[kind] : null, batchId],
    );
    const queued = res.rowCount ?? 0;
    if (queued === 0) await client.query(`DELETE FROM set_aside_import_batches WHERE id = $1`, [batchId]);
    return { queued, batchId: queued > 0 ? batchId : null };
  });
  if (result.queued) retrySoon();
  return result;
}

/** Before an undo trashes a batch's photos: a file moved into the library goes back where it was
 *  found, and none is Lifer's to delete any more, so emptying the Trash never removes the user's copy. */
async function handBackFiles(batchId: string): Promise<void> {
  const moved = await pool.query<{ id: string; ref: string; set_aside_id: string; path: string; root: string }>(
    `SELECT o.id, o.ref, b.set_aside_id, b.snapshot->>'path' AS path, b.snapshot->>'root' AS root
       FROM set_aside_import_batch_files b JOIN originals o ON o.capture_id = b.capture_id AND o.kind <> 'raw'
      WHERE b.batch_id = $1 AND o.managed AND (b.snapshot->>'organize')::boolean AND o.ref <> b.snapshot->>'path'`,
    [batchId],
  );
  for (const row of moved.rows) {
    // Never into an empty (likely unmounted) folder; the import may have pruned the root itself.
    const anchor = existsSync(row.root) ? row.root : path.dirname(row.root);
    const reachable = (await readdir(anchor).catch(() => [])).length > 0;
    // If it can't go back, the left-out row points at it in the library instead, so it isn't lost.
    const now = reachable
      ? await moveToFolder(row.ref, path.dirname(row.path), path.basename(row.path)).catch((err: unknown) => {
          log.warn({ err, file: row.ref }, "[set-aside] Couldn't move a photo back on undo");
          return row.ref;
        })
      : row.ref;
    await pool.query(`UPDATE originals SET ref = $2 WHERE id = $1`, [row.id, now]);
    if (now !== row.path)
      await pool.query(
        `UPDATE set_aside_import_batch_files SET snapshot = jsonb_set(snapshot, '{path}', to_jsonb($3::text))
          WHERE batch_id = $1 AND set_aside_id = $2`,
        [batchId, row.set_aside_id, now],
      );
  }
  await pool.query(
    `UPDATE originals SET managed = false
      WHERE capture_id IN (SELECT capture_id FROM set_aside_import_batch_files WHERE batch_id = $1)`,
    [batchId],
  );
}

/** Takes back one "Import anyway": stops its import, moves the photos it added to the Trash (their
 *  files stay where they are) and leaves every photo out again as before. Null when there's no
 *  such batch. */
export async function undoImportAnyway(
  userId: string,
  batchId: string,
): Promise<{ restored: number; trashed: number } | null> {
  const owned = await pool.query(`SELECT 1 FROM set_aside_import_batches WHERE id = $1 AND user_id = $2`, [
    batchId,
    userId,
  ]);
  if (owned.rows.length === 0) return null;
  undoing++;
  try {
    retryJob.cancel();
    generalJob.cancel();
    await Promise.all([retryJob.settled(), generalJob.settled()]);
    const made = await pool.query<{ capture_id: string }>(
      `SELECT capture_id FROM set_aside_import_batch_files WHERE batch_id = $1 AND capture_id IS NOT NULL`,
      [batchId],
    );
    await handBackFiles(batchId);
    const { trashedIds } = await trashCaptures(
      userId,
      made.rows.map((r) => r.capture_id),
      false,
    );
    const restored = await withTransaction(async (client) => {
      await client.query(
        `DELETE FROM set_aside_files f USING set_aside_import_batch_files b
          WHERE b.batch_id = $1 AND f.user_id = $2 AND (f.id = b.set_aside_id OR f.path = b.snapshot->>'path')`,
        [batchId, userId],
      );
      const res = await client.query(
        `INSERT INTO set_aside_files
         SELECT (jsonb_populate_record(NULL::set_aside_files, snapshot)).* FROM set_aside_import_batch_files
          WHERE batch_id = $1`,
        [batchId],
      );
      await client.query(`DELETE FROM set_aside_import_batches WHERE id = $1`, [batchId]);
      return res.rowCount ?? 0;
    });
    return { restored, trashed: trashedIds.length };
  } finally {
    undoing--;
  }
}

export async function setAsideRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.get(
    "/library/set-aside",
    {
      preValidation: requireAuth,
      schema: {
        querystring: Type.Object({
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
          kind: Type.Optional(
            Type.Union(
              [
                Type.Literal("review"),
                Type.Literal("notWildlife"),
                Type.Literal("maybeWildlife"),
                Type.Literal("ignored"),
              ],
              {
                description:
                  "Waiting for a species (the default), left out as not wildlife (sure or maybe), or ignored",
              },
            ),
          ),
          q: Type.Optional(Type.String({ maxLength: 200, description: "Only paths containing this" })),
          after: Type.Optional(
            Type.String({ description: "The next page: files whose path sorts after this one (instead of offset)" }),
          ),
        }),
        response: replies(
          Type.Object({
            total: Type.Integer({ description: "Files of this kind matching q" }),
            files: Type.Array(SetAsideFile),
            leftOut: Type.Object({ notWildlife: Type.Integer(), maybeWildlife: Type.Integer() }),
            ignored: Type.Integer({
              description: "Photos ignored in Review: listed with kind=ignored, or in an ignored folder",
            }),
            ignoredFolders: Type.Integer({ description: "Folders ignored in Review" }),
          }),
        ),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const kind = request.query.kind ?? "review";
      const q = pathLike(request.query.q);
      const matching = `${ofKind(kind)} AND ($3::text IS NULL OR f.path ILIKE $3) AND f.id <> ALL($4::uuid[])`;
      const inFlight = [...importing];
      const files = await pool.query<{
        id: string;
        path: string;
        content_hash: string;
        status: Static<typeof SetAsideFile>["status"];
        looks_like: string | null;
        keywords: string[];
        scientific_names: string[];
        suggestion: Static<typeof Suggestion> | null;
        error: string | null;
      }>(
        `SELECT id, path, content_hash, status, looks_like, keywords, scientific_names, suggestion, error FROM set_aside_files f
          WHERE ${matching} AND ($6::text IS NULL OR f.path > $6) ORDER BY path LIMIT ${PAGE} OFFSET $5`,
        [userId, STATUSES[kind], q, inFlight, request.query.offset ?? 0, request.query.after ?? null],
      );
      // Each reads every waiting photo: run together, the page costs the slowest, not the sum.
      const [total, groups, ignored] = await Promise.all([
        pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM set_aside_files f WHERE ${matching}`, [
          userId,
          STATUSES[kind],
          q,
          inFlight,
        ]),
        pool.query<{ id: string; n: number; key: string }>(
          `WITH k AS (SELECT f.id, ${groupKey("f")} AS key FROM set_aside_files f WHERE ${ofKind(kind)} AND f.id <> ALL($4::uuid[]))
           SELECT a.id, count(*)::int AS n, md5(a.key) AS key FROM k a JOIN k b ON a.key = b.key WHERE a.id = ANY($3) GROUP BY a.id, a.key`,
          [userId, STATUSES[kind], files.rows.map((f) => f.id), inFlight],
        ),
        pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM set_aside_files f WHERE ${NOT_IN_LIFER} AND ${IGNORED}`,
          [userId],
        ),
      ]);
      const names = [...new Set(files.rows.flatMap((f) => f.scientific_names))];
      const species = await pool.query<{ id: string; scientific_name: string; common_name: string | null }>(
        `SELECT id, scientific_name, common_name FROM species WHERE scientific_name = ANY($1) ORDER BY common_name`,
        [names],
      );
      // Which of its tags named those species (a common name, an alias, an old name), for the why.
      const matched = await pool.query<{ id: string; tag: string }>(
        `SELECT DISTINCT f.id, k AS tag
           FROM set_aside_files f, unnest(f.keywords) k, species s
          WHERE f.id = ANY($1) AND s.scientific_name = ANY(f.scientific_names)
            AND (lower(s.common_name) = lower(k) OR lower(s.scientific_name) = lower(k)
              OR EXISTS (SELECT 1 FROM unnest(s.common_name_aliases) a WHERE lower(a) = lower(k))
              OR EXISTS (SELECT 1 FROM species_synonyms syn WHERE syn.species_id = s.id AND lower(syn.synonym_name) = lower(k)))`,
        [files.rows.map((f) => f.id)],
      );
      return {
        total: total.rows[0].n,
        leftOut: {
          notWildlife: await setAsideCount(userId, "notWildlife"),
          maybeWildlife: await setAsideCount(userId, "maybeWildlife"),
        },
        ignored: ignored.rows[0].n,
        ignoredFolders: (
          await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ignored_library_folders WHERE user_id = $1`, [
            userId,
          ])
        ).rows[0].n,
        files: files.rows.map((f) => ({
          id: f.id,
          path: f.path,
          contentHash: f.content_hash,
          status: f.status,
          looksLike: f.looks_like,
          keywords: f.keywords,
          matchedTags: matched.rows.filter((m) => m.id === f.id).map((m) => m.tag),
          candidates: species.rows
            .filter((s) => f.scientific_names.includes(s.scientific_name))
            .map((s) => ({ id: s.id, scientificName: s.scientific_name, commonName: s.common_name })),
          suggestion: f.suggestion,
          error: f.error,
          groupSize: groups.rows.find((g) => g.id === f.id)?.n ?? 1,
          groupKey: groups.rows.find((g) => g.id === f.id)?.key ?? f.id,
        })),
      };
    },
  );

  // A preview from the row's own path, never a client-supplied one: small, or full for Review.
  app.get(
    "/library/set-aside/:id/preview",
    {
      preValidation: requireAuth,
      schema: {
        params: Type.Object({ id: Uuid() }),
        querystring: Type.Object({
          size: Type.Optional(Type.Enum(["thumb", "full"], { description: "thumb (the default) or full" })),
        }),
      },
    },
    async (request, reply) => {
      const row = await pool.query<Row>(`SELECT ${ROW_COLUMNS} FROM set_aside_files WHERE id = $1 AND user_id = $2`, [
        request.params.id,
        request.user!.id,
      ]);
      const immichId = row.rows[0]?.immich_asset_id;
      if (immichId) {
        const thumb = await immichThumbnail(request.user!.id, immichId);
        if (!thumb) return reply.code(404).send({ error: "Not found" });
        return reply.type(thumb.type).header("cache-control", "private, max-age=3600").send(thumb.body);
      }
      const found = row.rows[0];
      if (!found) return reply.code(404).send({ error: "Not found" });
      const where = await locate(found);
      if (where === "gone") return reply.code(404).send({ error: "This file isn't in its folder anymore" });
      if (!where) {
        // Why the folder can't be read: not allowed (macOS privacy), or not there (a drive unplugged).
        const why = await readdir(found.root).then(
          () => "Its folder isn't available right now",
          (err: unknown) => friendlyFsErrorMessage(err),
        );
        return reply.code(404).send({ error: why });
      }
      return sendFilePreview(where.path, reply, request.query.size === "full" ? 2048 : 300);
    },
  );

  // Lifer's own guesses from the picture, for a photo whose folders and keywords named nothing: the
  // same ranking the Import page gives a new photo. Never assigns.
  app.get(
    "/library/set-aside/:id/suggestions",
    {
      preValidation: requireAuth,
      schema: {
        params: Type.Object({ id: Uuid() }),
        querystring: Type.Object({
          regionId: Type.Optional(Uuid({ description: "Where to rank for when the photo has no GPS" })),
        }),
        response: replies(PhotoSuggestions),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const res = await pool.query<Row>(`SELECT ${ROW_COLUMNS} FROM set_aside_files WHERE id = $1 AND user_id = $2`, [
        request.params.id,
        userId,
      ]);
      const row = res.rows[0];
      if (!row) return reply.code(404).send({ error: "Not found" });
      const user = await pool.query<{ species_suggest_enabled: boolean }>(
        `SELECT species_suggest_enabled FROM users WHERE id = $1`,
        [userId],
      );
      if (user.rows[0]?.species_suggest_enabled === false || row.immich_asset_id) return { suggestions: [] };
      const where = await locate(row);
      if (!where || where === "gone") return { suggestions: [], code: "unavailable" };
      try {
        const found = await identifyFile(userId, where.path, path.basename(where.path), null, {
          regionId: request.query.regionId,
        });
        return { suggestions: found.suggestions };
      } catch (err) {
        if (err === UNREADABLE) return { suggestions: [], code: "unreadable" };
        // Usually the identification model isn't downloaded yet.
        if (err !== MODELS_NOT_READY) request.log.warn({ err }, "Species suggestion failed");
        return { suggestions: [], code: "suggestion_failed" };
      }
    },
  );

  // "Import anyway" on photos left out as not wildlife: some by id, or a whole group.
  app.post(
    "/library/set-aside/import-anyway",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            ids: Type.Optional(Type.Array(Uuid(), { minItems: 1, maxItems: 500 })),
            kind: Type.Optional(Type.Union([Type.Literal("notWildlife"), Type.Literal("maybeWildlife")])),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            queued: Type.Integer({ description: "Photos handed back to the import" }),
            batchId: Nullable(Uuid({ description: "Undoes this import: POST .../import-anyway/:batchId/undo" })),
          }),
        ),
      },
    },
    async (request, reply) => {
      const { ids, kind } = request.body;
      if (!ids && !kind) return reply.code(400).send({ error: "Pick photos or a group" });
      return importAnyway(request.user!.id, ids ?? null, kind ?? null);
    },
  );

  // "Add as General photos" (or Vehicle photos) on photos left out as not wildlife: some by id, or a
  // whole group. Undo is the import-anyway undo with the batch id.
  app.post(
    "/library/set-aside/add-as-general",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            ids: Type.Optional(Type.Array(Uuid(), { minItems: 1, maxItems: 500 })),
            kind: Type.Optional(Type.Union([Type.Literal("notWildlife"), Type.Literal("maybeWildlife")])),
            mode: Type.Optional(
              Type.Union([Type.Literal("general"), Type.Literal("vehicles")], { description: "Default general" }),
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            queued: Type.Integer({ description: "Photos being added to the mode" }),
            batchId: Nullable(Uuid({ description: "Undoes this: POST .../import-anyway/:batchId/undo" })),
          }),
        ),
      },
    },
    async (request, reply) => {
      const { ids, kind, mode = "general" } = request.body;
      if (!ids && !kind) return reply.code(400).send({ error: "Pick photos or a group" });
      if (!(await userModes(request.user!.id)).includes(mode))
        return reply.code(400).send({ error: mode === "general" ? "Turn on General first" : "Turn on Vehicles first" });
      return addAsGeneral(request.user!.id, ids ?? null, kind ?? null, mode);
    },
  );

  app.post(
    "/library/set-aside/add-as-general/cancel",
    {
      preValidation: requireAuth,
      schema: {
        description: "Stops adding photos to a mode; those already added stay, the rest are left out again.",
        response: replies(Ok),
      },
    },
    async (request) => {
      await cancelAddToMode(request.user!.id);
      return { ok: true };
    },
  );

  // Only the asking user's photos: another user's progress and counts stay theirs.
  app.get(
    "/library/set-aside/add-as-general/status",
    {
      preValidation: requireAuth,
      schema: {
        response: {
          200: Type.Object({
            running: Type.Boolean(),
            left: Type.Integer(),
            added: Type.Integer(),
            error: Type.Union([Type.String(), Type.Null()]),
          }),
        },
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const left = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM set_aside_files f WHERE f.user_id = $1 AND ${PENDING_MODE}`,
        [userId],
      );
      const mine = left.rows[0].n > 0;
      const s = generalJob.status;
      return {
        running: s.running && mine,
        left: left.rows[0].n,
        added: addedByUser.get(userId) ?? 0,
        error: mine ? s.error : null,
      };
    },
  );

  // The folders photos waiting for a species are in, for Review's folder view; and the ignored ones.
  app.get(
    "/library/set-aside/folders",
    {
      preValidation: requireAuth,
      schema: {
        response: replies(
          Type.Object({
            folders: Type.Array(Type.Object({ path: Type.String(), count: Type.Integer() })),
            ignored: Type.Array(
              Type.Object({
                path: Type.String(),
                count: Type.Integer({ description: "Photos in it and its subfolders Lifer set aside" }),
              }),
            ),
          }),
        ),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const ignored = await pool.query<{ path: string; count: number }>(
        `WITH hit AS (
           SELECT d.id, f.id AS file
             FROM set_aside_files f, LATERAL ${ancestorsSql("f.path")} a(dir), ignored_library_folders d
            WHERE ${NOT_IN_LIFER} AND d.user_id = $1 AND d.path = a.dir
           UNION
           SELECT d.id, f.id
             FROM set_aside_files f, LATERAL ${ancestorsSql("f.volume_relative_path", 1)} a(dir), ignored_library_folders d
            WHERE ${NOT_IN_LIFER} AND f.volume_id IS NOT NULL AND d.user_id = $1
              AND d.volume_id = f.volume_id AND d.volume_relative_path = a.dir)
         SELECT d.path, count(hit.file)::int AS count
           FROM ignored_library_folders d LEFT JOIN hit ON hit.id = d.id
          WHERE d.user_id = $1 GROUP BY d.id, d.path ORDER BY d.path`,
        [userId],
      );
      return { folders: await waitingFolders(userId), ignored: ignored.rows };
    },
  );

  const FolderPaths = Type.Object(
    { paths: Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), { minItems: 1, maxItems: 5000 }) },
    { additionalProperties: false },
  );

  // Ignore folders: their photos leave Review, and later scans skip them and their subfolders.
  app.post(
    "/library/set-aside/folders/ignore",
    {
      preValidation: requireAuth,
      schema: {
        body: FolderPaths,
        response: replies(Type.Object({ ignored: Type.Integer({ description: "Photos taken out of Review" }) })),
      },
    },
    async (request, reply) => {
      if (await libraryFolderAmong(request.user!.id, request.body.paths))
        return reply.code(400).send({ error: `${appName()}'s library folders can't be ignored.` });
      return { ignored: await ignoreFolders(request.user!.id, request.body.paths) };
    },
  );

  // Undo of a Lightroom folder choice: the ignored folders it lifted come back as they were, drive and all.
  app.post(
    "/library/set-aside/folders/restore",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            rules: Type.Array(
              Type.Object(
                {
                  path: Type.String({ minLength: 1, maxLength: 4096 }),
                  volumeId: Nullable(Uuid()),
                  volumeRelativePath: Nullable(Type.String({ maxLength: 4096 })),
                },
                { additionalProperties: false },
              ),
              { minItems: 1, maxItems: 5000 },
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request) => {
      await restoreFolderRules(request.user!.id, request.body.rules);
      return { ok: true };
    },
  );

  app.post(
    "/library/set-aside/folders/unignore",
    { preValidation: requireAuth, schema: { body: FolderPaths, response: replies(Ok) } },
    async (request) => {
      await pool.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path = ANY($2)`, [
        request.user!.id,
        request.body.paths,
      ]);
      retrySoon();
      return { ok: true };
    },
  );

  // "Stop ignoring": the photos are waiting again, and every scan offers them again.
  app.post(
    "/library/set-aside/unignore",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            ids: Type.Optional(Type.Array(Uuid(), { minItems: 1, maxItems: 500 })),
            all: Type.Optional(Type.Literal(true, { description: "Every ignored photo, or every one matching q" })),
            q: Type.Optional(Type.String({ maxLength: 200, description: "Only paths containing this" })),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const { ids, all, q } = request.body;
      if (!ids && !all) return reply.code(400).send({ error: "Pick photos or all" });
      // All with no filter also clears ignored files Lifer has no row for, so a scan offers them again.
      await pool.query(
        `DELETE FROM ignored_library_files i WHERE i.user_id = $1 AND (($3 AND $4::text IS NULL) OR i.content_hash IN
           (SELECT content_hash FROM set_aside_files
             WHERE user_id = $1 AND (id = ANY($2::uuid[]) OR ($3 AND path ILIKE $4))))`,
        [request.user!.id, ids ?? [], all === true, pathLike(q)],
      );
      return { ok: true };
    },
  );

  // Undo of one "Import anyway", even while its import is still running.
  app.post(
    "/library/set-aside/import-anyway/:batchId/undo",
    {
      preValidation: requireAuth,
      schema: {
        params: Type.Object({ batchId: Uuid() }),
        response: replies(
          Type.Object({
            restored: Type.Integer({ description: "Photos left out again" }),
            trashed: Type.Integer({ description: "Photos the import had added, now in the Trash" }),
          }),
        ),
      },
    },
    async (request, reply) => {
      const undone = await undoImportAnyway(request.user!.id, request.params.batchId);
      if (!undone) return reply.code(404).send({ error: "Nothing to undo" });
      return undone;
    },
  );

  app.post(
    "/library/set-aside/import",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            ids: Type.Optional(Type.Array(Uuid(), { minItems: 1, maxItems: 500 })),
            like: Type.Optional(LikeId),
            speciesId: Uuid(),
          },
          { additionalProperties: false },
        ),
        response: replies(ImportReply),
      },
    },
    async (request, reply) => {
      const { ids, like, speciesId } = request.body;
      if (!ids === !like) return reply.code(400).send({ error: "Send ids or like" });
      if (runningJobNames.has("library-reimport"))
        return reply.code(409).send({ error: "Wait for the import to finish" });
      const species = await pool.query(`SELECT 1 FROM species WHERE id = $1`, [speciesId]);
      if (species.rows.length === 0) return reply.code(404).send({ error: `That species isn't in ${appName()}` });
      // Again: a scan may have started during the lookup.
      if (runningJobNames.has("library-reimport"))
        return reply.code(409).send({ error: "Wait for the import to finish" });
      if (like) return { imported: 0, gone: 0, queued: await importLike(request.user!.id, like, speciesId) };
      return importAs(request.user!.id, ids!, speciesId);
    },
  );
}
