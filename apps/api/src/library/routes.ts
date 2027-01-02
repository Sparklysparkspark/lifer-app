// Library reimport. Reading every file's EXIF and rebuilding derivatives takes minutes, so it's a
// single background job the client polls.
import { libraryMoving } from "../settings/storageMove.js";
import { CULL_MARKS_OPTIONS, idleJobStatus, outermostFolders, type CullMarksOption, type Mode } from "@lifer/shared";
import { createHash, randomUUID } from "node:crypto";
import { cp, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { requireAuth } from "../auth/session.js";
import { allowedRootFor, assertAllowedPath, isDirectory } from "@lifer/core/lib/allowedPaths.js";
import { Nullable, Ok, Uuid, replies, withSchemas } from "../lib/schema.js";
import { matchSpeciesFromFilename } from "../species/matchByFilename.js";
import { DATA_DIR, ORIGINALS_DIR } from "@lifer/core/config.js";
import { mapWithConcurrency } from "@lifer/core/lib/concurrency.js";
import { ACCEPTED_PHOTO_EXTENSIONS, VENDOR_RAW_EXTENSIONS } from "@lifer/core/uploads/formats.js";
import { walkFiles } from "./walkFiles.js";
import { computeContentHash } from "../uploads/fileFingerprint.js";
import { releaseStaging, stageFolderFor } from "./appStaging.js";
import {
  listManagedFiles,
  ignoredFolderTest,
  recoverJpeg,
  recoverRaw,
  findMissingReferenceData,
  ignoreLibraryFile,
  type VolumeContext,
} from "./reimport.js";
import { resolveChosenVolumeDestination } from "../storageVolumes/resolve.js";
import { friendlyFsErrorMessage } from "../lib/friendlyFsError.js";
import {
  LibraryFolderUnavailableError,
  checkLibraryFolder,
  knownLibraryProblem,
  libraryUnplugged,
} from "@lifer/core/lib/libraryFolder.js";
import {
  isLiferLibrary,
  libraryRecord,
  mergeLibraryRecord,
  restoreCards,
  restoreCollectionState,
  restoreOtherTaxa,
} from "../lib/collectionState.js";
import { pool } from "@lifer/core/db.js";
import { getInstallSetting, setInstallSetting } from "../lib/installSettings.js";
import { candidateNames, lookUpName, type SpeciesSuggestion } from "./unmatchedSuggestions.js";
import { fetchPackIndex } from "../offlinePacks/index.js";
import { restoreLibraryRecords, tripFoldersOutside } from "../lib/libraryRecords.js";
import { createJob, describeError, runningJobNames, type JobContext } from "../lib/job.js";
import { userModes } from "../lib/modes.js";
import { log } from "@lifer/core/lib/log.js";
import { stemOf } from "../trips/rawLink.js";
import { catchUpPhotoBackfills } from "../species/embeddingBackfill.js";
import { markImportedByKey } from "../uploads/captureRows.js";
import { applySourceTags, type SourceTagInput } from "../captures/tagSources.js";
import {
  ImportReply,
  LikeId,
  chooseFolders,
  unchooseFolders,
  unreadableReply,
  type ChosenFolder,
  currentVersions,
  ignoreLike,
  importAs,
  importLike,
  noteOutcome,
  saveSuggestion,
  setAsideImporting,
  setAsideRoutes,
} from "./setAside.js";

// Each file costs an exiftool round-trip and often a resize, so files run in parallel.
const CONCURRENCY = 4;

interface UnmatchedFile {
  relativePath: string;
  contentHash: string | null;
  /** Set only when several species matched; null means no species tag was found. */
  scientificNames: string[] | null;
  /** iNaturalist's guess from the photo's tags or folder, for the user to confirm. */
  suggestion?: SpeciesSuggestion | null;
}

// Live counters, top-level on the status next to the shared JobStatus fields. Phases are
// "jpegs" then "raws"; processed/total track the current phase.
interface ReimportExtra {
  processedJpegs: number;
  totalJpegs: number;
  processedRaws: number;
  totalRaws: number;
  jpegsRecovered: number;
  jpegsAlreadyKnown: number;
  jpegsRelinked: number;
  /** Left in place by an earlier import, now moved into the library. */
  jpegsMoved: number;
  jpegsIgnored: number;
  /** Rejected in a culling app and left out, as the reimport's cullMarks option asked. */
  jpegsRejected: number;
  /** Rejected in a culling app and recovered hidden. */
  jpegsHidden: number;
  /** No wildlife in them: left out, listed apart in Photos set aside. */
  jpegsNotWildlife: number;
  /** Probably no wildlife: left out too, listed apart so they can be imported. */
  jpegsMaybeWildlife: number;
  /** Photos added as General (no wildlife, or Wildlife off): the summary offers Move to Wildlife,
   *  with their ids from GET /library/reimport/general-ids (kept out of the polled status). */
  generalCount: number;
  // Unrecognized and ambiguous files form one review list; both can be ignored so they stop
  // resurfacing.
  unmatched: UnmatchedFile[];
  rawsRecovered: number;
  rawsAlreadyKnown: number;
  rawsRelinked: number;
  rawsMoved: number;
  rawsUnmatched: number;
  /** Several folders imported together: which one is being read (1-based), and each one's counts. */
  currentFolder: number;
  folders: ReimportFolder[];
  /** Photos found so far while the folders are listed. */
  found: number;
  /** An app's folder being copied into the library first: bytes copied and to copy. */
  copied: number;
  copyTotal: number;
  paused: boolean;
}

interface ReimportFolder {
  path: string;
  /** Photos and RAWs found in it; null until counted. */
  files: number | null;
  added: number;
  alreadyKnown: number;
  /** No wildlife, or probably none: left out. */
  leftOut: number;
  /** Not there when its turn came (a drive unplugged): skipped, the rest carried on. */
  missing: boolean;
}

// Distinct scientific names this run recovered that have no reference photo/description in
// the current catalog, the direct input to the pack-recommendation feature.
interface ReimportResult {
  missingReferenceData: string[];
}

function freshExtra(): ReimportExtra {
  return {
    processedJpegs: 0,
    totalJpegs: 0,
    processedRaws: 0,
    totalRaws: 0,
    jpegsRecovered: 0,
    jpegsAlreadyKnown: 0,
    jpegsRelinked: 0,
    jpegsMoved: 0,
    jpegsIgnored: 0,
    jpegsRejected: 0,
    jpegsHidden: 0,
    jpegsNotWildlife: 0,
    jpegsMaybeWildlife: 0,
    generalCount: 0,
    unmatched: [],
    rawsRecovered: 0,
    rawsAlreadyKnown: 0,
    rawsRelinked: 0,
    rawsMoved: 0,
    rawsUnmatched: 0,
    currentFolder: 0,
    folders: [],
    found: 0,
    copied: 0,
    copyTotal: 0,
    paused: false,
  };
}

const reimportJob = createJob<ReimportResult, ReimportExtra>("library-reimport", freshExtra());
// The run's General photos, for Move to Wildlife on the whole batch.
let generalCaptureIds: string[] = [];

// The run's row in import_jobs (imports/importJobs.ts), listed with the other imports. Pause holds
// new files back until Resume; the ones being read finish.
let currentJob: { id: string; kind: "library" | "watched"; paths: string[] } | null = null;
// Its row being written, so a reply waits until the list has it.
let listing: Promise<unknown> = Promise.resolve();
// Several files can be waiting on a pause at once.
const waits: Array<() => void> = [];
const wake = () => waits.splice(0).forEach((go) => go());
async function whilePaused(signal: AbortSignal): Promise<void> {
  while (reimportJob.status.paused && !signal.aborted) await new Promise<void>((r) => waits.push(r));
}
async function setPaused(paused: boolean): Promise<void> {
  reimportJob.status.paused = paused;
  if (!paused) wake();
  if (currentJob)
    await pool
      .query(`UPDATE import_jobs SET state = $2 WHERE id = $1`, [currentJob.id, paused ? "paused" : "running"])
      .catch((err: unknown) => log.warn({ err }, "[import-jobs] couldn't save a pause"));
}

/** A connected app's folder import: the key that asked, and each file filed or already in Lifer
 *  with its capture, relative to the folder. */
export interface AppImport {
  keyId: string | null;
  filed: { relativePath: string; captureId: string; domainSkipped?: "mode_off" }[];
  /** Files it left out on purpose (culling rejects, ignored photos): their staged copies can go. */
  skipped: string[];
  /** The mode every photo is filed in, when the app chose one. */
  domain: Exclude<Mode, "wildlife"> | null;
  /** Per-file modes by relativeKey, over `domain` (null: as Lifer decides); `off` were asked for a
   *  mode that's off, so they fell back to `domain`. */
  domains?: { byPath: Map<string, Exclude<Mode, "wildlife"> | null>; off: Set<string> };
  /** The app's facet tags by file (relativeKey), applied as each file is filed. */
  tagging: { source: string; byPath: Map<string, SourceTagInput[]> } | null;
  /** Run in the job before listing an app's files: those to import, and those left out as copies
   *  Lifer holds elsewhere (kept in `inBoth`). Slow work, such as hashing, belongs here. */
  narrow?: (files: string[]) => Promise<{ keep: string[]; inBoth: { path: string; captureId: string }[] }>;
  inBoth?: { path: string; captureId: string }[];
  /** Every photo is filed as this species, with no matching (a folder of one species). */
  speciesId?: string | null;
}
/** A folder-relative path as the app and the scan both spell it. */
export const relativeKey = (p: string) => p.replace(/\\/g, "/").replace(/^(\.?\/)+/, "");
// The current scan's, when a connected app started it.
let appImport: AppImport | null = null;
/** Still the latest scan's: false once any other scan has started since. */
export const isCurrentAppImport = (app: AppImport) => appImport === app;
/** A library move rewrites paths under a scan's feet: imports wait for it. */
export { libraryMoving };
// Whose scan the shared job belongs to. A server can have several accounts; only the one that
// started it may see its unmatched files (and their previews), cancel it, or ignore from it.
let jobUserId: string | null = null;

function isJobOwner(userId: string): boolean {
  return jobUserId == null || jobUserId === userId;
}

// Looks up a species for each photo nothing matched, from its tags or folder. One lookup per
// distinct name; stops quietly when offline, leaving the rest without a suggestion. Only with
// "Search iNaturalist" on, the setting that tells the user names are sent there.
async function suggestSpecies(
  ctx: JobContext<ReimportResult, ReimportExtra>,
  userId: string,
  unmatched: UnmatchedFile[],
  tagsByPath: Map<string, string[]>,
): Promise<void> {
  const setting = await pool.query<{ any_taxa_search_enabled: boolean }>(
    `SELECT any_taxa_search_enabled FROM users WHERE id = $1`,
    [userId],
  );
  if (!setting.rows[0]?.any_taxa_search_enabled) return;
  const pending = unmatched.filter((f) => f.scientificNames === null && f.contentHash);
  if (pending.length === 0) return;
  ctx.update({ phase: "suggestions", processed: 0, total: pending.length, currentItem: null });
  const byName = new Map<string, SpeciesSuggestion | null>();
  let offline = false;
  for (const [i, file] of pending.entries()) {
    await whilePaused(ctx.signal);
    if (ctx.signal.aborted || offline) break;
    for (const name of candidateNames(file.relativePath, tagsByPath.get(file.relativePath) ?? [])) {
      if (!byName.has(name)) {
        try {
          byName.set(name, await lookUpName(name));
        } catch {
          offline = true;
          break;
        }
      }
      const found = byName.get(name);
      if (found) {
        file.suggestion = found;
        if (found.exact) break;
      }
    }
    if (file.suggestion) await saveSuggestion(userId, file.contentHash!, file.suggestion);
    ctx.update({ processed: i + 1 });
  }
}

// Cancel is checked between files: in-flight files finish, no new one starts.
async function runReimportJob(
  ctx: JobContext<ReimportResult, ReimportExtra>,
  userId: string,
  walkDirs: string[],
  volumeContext: VolumeContext | null,
  organize: boolean,
  foreign: boolean,
  cullOption: CullMarksOption,
  app: AppImport | null = null,
  mergeRecord = false,
  goneAlready: string[] = [],
  only: string[] | null = null,
): Promise<ReimportResult> {
  const job = reimportJob.status;
  const filed = async (relativePath: string, captureId: string | null | undefined) => {
    if (!app || !captureId) return;
    const key = relativeKey(relativePath);
    app.filed.push({
      relativePath,
      captureId,
      ...(app.domains?.off.has(key) && { domainSkipped: "mode_off" as const }),
    });
    const tags = app.tagging?.byPath.get(key);
    // A failure here only leaves the photo untagged, never fails its import.
    if (tags)
      await applySourceTags(userId, captureId, app.tagging!.source, tags).catch((err: unknown) =>
        log.warn({ err, captureId }, "Couldn't apply an app's tags to an imported photo"),
      );
  };
  try {
    // Several folders run as one: every JPEG first, then every RAW, folder by folder. A folder
    // that's gone (now, or mid-run) is skipped with a note and the rest carry on.
    const multi = walkDirs.length + goneAlready.length > 1;
    const roots: { dir: string; entry: ReimportFolder }[] = [];
    const jpegs: { root: number; file: string }[] = [];
    const raws: { root: number; file: string }[] = [];
    // The whole list up front, so a page reloaded mid-run rebuilds every folder from the status. A
    // rescan of the library lists none: there's no folder of the user's to rebuild.
    const entry = (dir: string, missing: boolean): ReimportFolder => ({
      path: dir,
      files: null,
      added: 0,
      alreadyKnown: 0,
      leftOut: 0,
      missing,
    });
    const entries = walkDirs.map((dir) => entry(dir, false));
    if (foreign) job.folders.push(...entries, ...goneAlready.map((dir) => entry(dir, true)));
    const ignored = await ignoredFolderTest(userId, volumeContext);
    if (app?.narrow && only) {
      const narrowed = await app.narrow(only);
      only = narrowed.keep;
      app.inBoth = narrowed.inBoth;
    }
    for (const [i, dir] of walkDirs.entries()) {
      const folder = entries[i];
      if (multi && !(await isDirectory(dir))) {
        folder.missing = true;
        continue;
      }
      const before = job.found;
      const listed = await listManagedFiles(
        dir,
        async (n) => {
          ctx.update({ found: before + n });
          await whilePaused(ctx.signal);
          ctx.throwIfCancelled();
        },
        only,
        ignored,
      );
      const root = roots.push({ dir, entry: folder }) - 1;
      folder.files = listed.jpegs.length + listed.raws.length;
      for (const file of listed.jpegs) jpegs.push({ root, file });
      for (const file of listed.raws) raws.push({ root, file });
    }
    // Relative to its own folder, under that folder's name when there are several.
    const relativeOf = (root: number, file: string) => {
      const rel = path.relative(roots[root].dir, file);
      return multi ? path.join(path.basename(roots[root].dir), rel) : rel;
    };
    const atFolder = (root: number) => {
      const index = job.folders.indexOf(roots[root].entry) + 1;
      if (multi && job.currentFolder !== index) ctx.update({ currentFolder: index });
    };
    // After an error: did the folder itself go away (its drive unplugged)? Its files are then
    // skipped quietly instead of each listed as unreadable.
    const gone = async (root: number) => {
      const entry = roots[root].entry;
      if (!entry.missing) entry.missing = !(await isDirectory(roots[root].dir));
      return entry.missing;
    };
    ctx.update({ totalJpegs: jpegs.length, totalRaws: raws.length, phase: "jpegs", processed: 0, total: jpegs.length });
    // A reject on a photo's RAW twin (same file stem) counts for the photo too, as at upload.
    const rawsByStem = new Map<string, string[]>();
    for (const { file: raw } of raws) {
      const stem = stemOf(path.basename(raw));
      rawsByStem.set(stem, [...(rawsByStem.get(stem) ?? []), raw]);
    }

    const recoveredScientificNames = new Set<string>();
    // Another Lifer library brings its own record; anything else leans on this library's.
    const libraries = foreign ? roots.map((r) => r.dir).filter(isLiferLibrary) : [];
    const recordDirs = libraries.length > 0 ? libraries : [ORIGINALS_DIR];
    // Hand-added species first, so photos filed under them match.
    for (const recordDir of recordDirs)
      await restoreOtherTaxa(userId, recordDir).catch((err) =>
        log.warn(`[collection-state] couldn't re-add hand-added species: ${(err as Error).message}`),
      );
    const tagsByPath = new Map<string, string[]>();
    // Files it can't settle are kept, to be tried again when matching improves (setAside.ts).
    const versions = await currentVersions();
    const importCtx = (root: number) => ({ root: roots[root].dir, volumeContext, organize, foreign, cullOption });
    // A staged photo an app import couldn't bring in waits on Review with the reason, tried again soon.
    const keepFailed = async (root: number, file: string, err: unknown) => {
      if (!app) return;
      // An unreadable file still gets its row, under a stand-in that matches no photo's bytes.
      const contentHash =
        (await computeContentHash(file).catch(() => null)) ??
        createHash("sha256").update(`unreadable:${file}`).digest("hex");
      const outcome = { status: "unrecognized" as const, candidates: [], contentHash };
      await noteOutcome(userId, file, outcome, importCtx(root), { ...versions, matcher: 0 }, describeError(err)).catch(
        (e: unknown) => log.warn({ err: e, file }, "[set-aside] Couldn't keep track of a photo that failed"),
      );
    };

    // One photo as its own capture, counted with the photos: every edited file, and a RAW with none.
    const importPhoto = async (
      root: number,
      absolutePath: string,
      relativePath: string,
      raws?: string[],
      read: Parameters<typeof recoverJpeg>[7] = null,
    ) => {
      const folder = roots[root].entry;
      try {
        const outcome = await recoverJpeg(
          userId,
          absolutePath,
          volumeContext,
          organize,
          foreign,
          { option: cullOption, raws },
          app?.speciesId ?? null,
          read,
          app?.domains?.byPath.has(relativeKey(relativePath))
            ? app.domains.byPath.get(relativeKey(relativePath))!
            : (app?.domain ?? null),
        );
        await noteOutcome(userId, absolutePath, outcome, importCtx(root), versions).catch((err: unknown) =>
          log.warn({ err, file: relativePath }, "[set-aside] Couldn't keep track of a set-aside photo"),
        );
        if ("captureId" in outcome) await filed(relativePath, outcome.captureId);
        if ("captureId" in outcome && outcome.captureId) addEdited(inLifer, absolutePath);
        // A failure here only leaves the app unable to tag the photo, never fails its import.
        if (outcome.status === "recovered" && app?.keyId)
          await markImportedByKey(outcome.captureId, app.keyId).catch((err: unknown) =>
            log.warn({ err, captureId: outcome.captureId }, "Couldn't record which key imported this capture"),
          );
        if (app && ["rejected", "ignored", "already-known"].includes(outcome.status)) app.skipped.push(absolutePath);
        if (outcome.status === "recovered") folder.added++;
        else if (outcome.status === "already-known") folder.alreadyKnown++;
        else if (outcome.status === "not-wildlife") folder.leftOut++;
        if (outcome.status === "recovered") {
          job.jpegsRecovered++;
          if (outcome.hidden) job.jpegsHidden++;
          if (outcome.scientificName) recoveredScientificNames.add(outcome.scientificName);
          if (outcome.mode === "general") {
            job.generalCount++;
            generalCaptureIds.push(outcome.captureId);
          }
        } else if (outcome.status === "rejected") {
          job.jpegsRejected++;
        } else if (outcome.status === "already-known") {
          job.jpegsAlreadyKnown++;
        } else if (outcome.status === "relinked") {
          job.jpegsRelinked++;
        } else if (outcome.status === "moved") {
          job.jpegsMoved++;
        } else if (outcome.status === "ignored") {
          job.jpegsIgnored++;
        } else if (outcome.status === "not-wildlife") {
          if (outcome.sure) job.jpegsNotWildlife++;
          else job.jpegsMaybeWildlife++;
        } else if (outcome.status === "unrecognized") {
          tagsByPath.set(relativePath, outcome.candidates);
          job.unmatched.push({ relativePath, contentHash: outcome.contentHash, scientificNames: null });
        } else {
          job.unmatched.push({
            relativePath,
            contentHash: outcome.contentHash,
            scientificNames: outcome.scientificNames,
          });
        }
      } catch (err) {
        if (await gone(root)) return;
        await keepFailed(root, absolutePath, err);
        job.unmatched.push({
          relativePath: `${relativePath} (error: ${(err as Error).message})`,
          contentHash: null,
          scientificNames: null,
        });
      }
    };
    // A RAW's edited copy (same stem, in its folder or one beside a RAW folder) settles it, imported,
    // set aside or left out, so the RAW never becomes a second photo of it.
    const stemKeys = (file: string) => {
      const stem = stemOf(path.basename(file));
      return [path.join(path.dirname(file), stem), path.join(path.dirname(path.dirname(file)), stem)] as const;
    };
    const editedCopies = { inFolder: new Set<string>(), beside: new Set<string>() };
    // Those now in Lifer: a RAW that still didn't join one is listed for review, not dropped.
    const inLifer = { inFolder: new Set<string>(), beside: new Set<string>() };
    const addEdited = (to: typeof inLifer, file: string) => {
      const [inFolder, beside] = stemKeys(file);
      to.inFolder.add(inFolder);
      to.beside.add(beside);
    };
    for (const { file } of jpegs) addEdited(editedCopies, file);
    const hasEditedCopy = (raw: string, among = editedCopies) => {
      const [inFolder, beside] = stemKeys(raw);
      return (
        among.inFolder.has(inFolder) || (/raw/i.test(path.basename(path.dirname(raw))) && among.beside.has(beside))
      );
    };

    // JPEGs first, in full: RAW recovery matches against already committed JPEG captures.
    await mapWithConcurrency(jpegs, CONCURRENCY, async ({ root, file: absolutePath }) => {
      await whilePaused(ctx.signal);
      if (ctx.signal.aborted) return;
      const folder = roots[root].entry;
      if (folder.missing) return void ctx.update({ processed: ++job.processedJpegs });
      atFolder(root);
      const relativePath = relativeOf(root, absolutePath);
      ctx.update({ currentItem: relativePath });
      try {
        await importPhoto(root, absolutePath, relativePath, rawsByStem.get(stemOf(path.basename(absolutePath))));
      } finally {
        job.processedJpegs++;
        ctx.update({ processed: job.processedJpegs });
      }
    });
    ctx.throwIfCancelled();

    ctx.update({ phase: "raws", processed: 0, total: raws.length });
    await mapWithConcurrency(raws, CONCURRENCY, async ({ root, file: absolutePath }) => {
      await whilePaused(ctx.signal);
      if (ctx.signal.aborted) return;
      const folder = roots[root].entry;
      if (folder.missing) return void ctx.update({ processed: ++job.processedRaws });
      atFolder(root);
      const relativePath = relativeOf(root, absolutePath);
      ctx.update({ currentItem: relativePath });
      try {
        const outcome = await recoverRaw(userId, absolutePath, volumeContext, organize, foreign);
        if ("captureId" in outcome) await filed(relativePath, outcome.captureId);
        if (outcome.status === "recovered") {
          job.rawsRecovered++;
          folder.added++;
        } else if (outcome.status === "already-known") {
          job.rawsAlreadyKnown++;
          app?.skipped.push(absolutePath);
          folder.alreadyKnown++;
        } else if (outcome.status === "relinked") job.rawsRelinked++;
        else if (outcome.status === "moved") job.rawsMoved++;
        else if (hasEditedCopy(absolutePath, inLifer)) {
          const unrecognized = { status: "unrecognized" as const, candidates: [], contentHash: outcome.contentHash };
          await noteOutcome(userId, absolutePath, unrecognized, importCtx(root), versions);
          job.unmatched.push({ relativePath, contentHash: outcome.contentHash, scientificNames: null });
        } else if (hasEditedCopy(absolutePath)) job.rawsUnmatched++;
        else await importPhoto(root, absolutePath, relativePath, undefined, outcome);
      } catch (err) {
        if (await gone(root)) return;
        await keepFailed(root, absolutePath, err);
        job.rawsUnmatched++;
      } finally {
        job.processedRaws++;
        ctx.update({ processed: job.processedRaws });
      }
    });
    ctx.throwIfCancelled();

    await suggestSpecies(ctx, userId, job.unmatched, tagsByPath);

    if (libraries.length === 0 && !mergeRecord) {
      // Pointing a fresh install at an old library: also bring back archived, hidden, seen and
      // target species from the library's own record (only if this install has none of its own).
      await restoreCollectionState(userId).catch((err) =>
        log.warn(`[collection-state] couldn't restore: ${(err as Error).message}`),
      );
      // Card covers and crops, now that the photos they point at are back.
      await restoreCards(userId).catch((err) =>
        log.warn(`[collection-state] couldn't restore card covers: ${(err as Error).message}`),
      );
    } else {
      // Another Lifer library: whatever its record has that this one doesn't, added alongside.
      for (const recordDir of recordDirs)
        await mergeLibraryRecord(userId, recordDir).catch((err) =>
          log.warn(`[collection-state] couldn't merge the library's record: ${(err as Error).message}`),
        );
    }
    // And trips (from each trip folder's .lifer/trip.json) and album details, now that the photos
    // they point at are back.
    for (const { dir, entry } of roots) {
      if (entry.missing) continue;
      await restoreLibraryRecords(userId, dir)
        .then((r) => {
          if (r.trips || r.albums) log.info(r, "[library-records] restored trips and album details");
        })
        .catch((err) => log.warn(`[library-records] couldn't restore: ${(err as Error).message}`));
    }
    if (job.jpegsRecovered > 0) catchUpPhotoBackfills();
    return { missingReferenceData: await findMissingReferenceData([...recoveredScientificNames]) };
  } catch (err) {
    if (ctx.signal.aborted) throw err;
    throw new Error(friendlyFsErrorMessage(err), { cause: err });
  }
}

function startScan(
  userId: string,
  walkDir: string | string[],
  volumeContext: VolumeContext | null,
  organize: boolean,
  foreign: boolean,
  cullOption: CullMarksOption,
  app: AppImport | null = null,
  mergeRecord = false,
  goneAlready: string[] = [],
  record: JobRecord = { kind: "library", params: null },
  only: string[] | null = null,
): boolean {
  if (setAsideImporting()) return false;
  const started = reimportJob.start(
    (ctx) =>
      runReimportJob(
        ctx,
        userId,
        [walkDir].flat(),
        volumeContext,
        organize,
        foreign,
        cullOption,
        app,
        mergeRecord,
        goneAlready,
        only,
      ),
    freshExtra(),
  );
  if (!started) return false;
  generalCaptureIds = [];
  appImport = app;
  jobUserId = userId;
  track(userId, [walkDir].flat(), record);
  return true;
}

/** What starts a library import again after a restart. */
interface ResumeParams {
  walkDirs: string[];
  volumeId: string | null;
  organize: boolean;
  foreign: boolean;
  cullOption: CullMarksOption;
  mergeRecord: boolean;
  goneAlready: string[];
  /** A folder of one species: every photo filed as it, in place or (`copy`) copied in. */
  speciesId?: string;
  copy?: boolean;
}
/** `params` null: not started again after a restart (setup's kept folders restart themselves, and
 *  a connected app's import has no one waiting for it any more). */
interface JobRecord {
  kind: "library" | "watched";
  params: ResumeParams | null;
  id?: string;
  paused?: boolean;
}

// Lists the run with the other imports, and keeps its outcome there until cleared.
function track(userId: string, paths: string[], record: JobRecord): void {
  const id = record.id ?? randomUUID();
  currentJob = { id, kind: record.kind, paths };
  if (record.paused) reimportJob.status.paused = true;
  const saved = (listing = pool
    .query(
      `INSERT INTO import_jobs (id, user_id, kind, paths, state, params) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, error = NULL`,
      [id, userId, record.kind, paths, record.paused ? "paused" : "running", record.params],
    )
    .catch((err: unknown) => log.warn({ err }, "[import-jobs] couldn't list a library import")));
  void reimportJob
    .settled()
    .then(() => saved)
    .then(() => {
      const s = reimportJob.status;
      return s.cancelled
        ? pool.query(`DELETE FROM import_jobs WHERE id = $1`, [id])
        : pool.query(`UPDATE import_jobs SET state = $2, error = $3 WHERE id = $1`, [
            id,
            s.error ? "failed" : "done",
            s.error,
          ]);
    })
    .catch((err: unknown) => log.warn({ err }, "[import-jobs] couldn't save a library import's outcome"));
}

function cancelReimport(): boolean {
  const cancelled = reimportJob.cancel();
  wake();
  return cancelled;
}

/** The current run's progress, when `id` is it. */
export function libraryJobProgress(id: string) {
  if (currentJob?.id !== id) return null;
  const s = reimportJob.status;
  return {
    running: s.running,
    paused: s.paused,
    // Still listing its folders: nothing is being read yet.
    listing: s.running && !s.phase,
    copying: s.running && s.phase === "copying",
    copied: s.copied,
    copyTotal: s.copyTotal,
    found: s.found,
    processed: s.processedJpegs + s.processedRaws,
    total: s.totalJpegs + s.totalRaws,
  };
}

/** Pause, Resume or Cancel from the list of imports. False when `id` isn't running. */
export async function controlLibraryJob(id: string, action: "pause" | "resume" | "cancel"): Promise<boolean> {
  if (currentJob?.id !== id || !reimportJob.status.running) return false;
  if (action === "cancel") return cancelReimport();
  // Saved before the reply, so a quit right after still finds it paused.
  await setPaused(action === "pause");
  return true;
}

/** On startup: a library import or watched folder cut short by a quit starts again (photos already
 *  in are skipped quickly), paused if it was. Finished ones from before are cleared. */
export async function resumeLibraryJobs(): Promise<void> {
  const { rows } = await pool.query<{
    id: string;
    user_id: string;
    kind: "library" | "watched";
    state: string;
    paths: string[];
    params: ResumeParams | null;
  }>(`SELECT id, user_id, kind, state, paths, params FROM import_jobs WHERE kind <> 'folder' ORDER BY created_at`);
  for (const row of rows) {
    const p = row.params;
    // A kept folder restarts from in_place_imports; it comes back paused if it was.
    if (!p && row.state === "paused" && row.paths.length === 1) pausedInPlace.add(`${row.user_id}:${row.paths[0]}`);
    if (!p || (row.state !== "running" && row.state !== "paused") || reimportJob.status.running) {
      await pool.query(`DELETE FROM import_jobs WHERE id = $1`, [row.id]);
      continue;
    }
    const record: JobRecord = { kind: row.kind, params: p, id: row.id, paused: row.state === "paused" };
    if (p.speciesId) {
      const options = { domain: null, tagging: null, speciesId: p.speciesId };
      startFolderImport(row.user_id, p.walkDirs[0], Boolean(p.copy), null, options, null, record);
      continue;
    }
    const volumeContext = p.volumeId ? await resolveChosenVolumeDestination(row.user_id, p.volumeId) : null;
    if (p.volumeId && !volumeContext) {
      await pool.query(`UPDATE import_jobs SET state = 'failed', error = $2 WHERE id = $1`, [
        row.id,
        "That drive isn't connected right now",
      ]);
      continue;
    }
    startScan(
      row.user_id,
      p.walkDirs,
      volumeContext,
      p.organize,
      p.foreign,
      p.cullOption,
      null,
      p.mergeRecord,
      p.goneAlready,
      record,
    );
  }
}

/** The library folder scanned in place, after a merge into a folder that held another library: its
 *  photos Lifer doesn't know yet join as library files (not foreign), culling rejects hidden, and
 *  that library's record (archived, hidden, targets, card covers) is added to this one's. */
export function startLibraryRescan(userId: string): boolean {
  const params: ResumeParams = {
    walkDirs: [DATA_DIR],
    volumeId: null,
    organize: false,
    foreign: false,
    cullOption: "hide",
    mergeRecord: true,
    goneAlready: [],
  };
  return startScan(userId, DATA_DIR, null, false, false, "hide", null, true, [], { kind: "library", params });
}

// Folders kept as they are in setup ("Keep my structure"), imported in place one after another once
// the species lists are in, so matching knows every species. Each stays in in_place_imports until
// its import is done, so a restart picks it up again (a rescan skips the photos already in).
let inPlaceTimer: NodeJS.Timeout | null = null;
let inPlaceScanning: { userId: string; folder: string; jobId: string | undefined } | null = null;
// Kept folders whose import was paused when Lifer quit.
const pausedInPlace = new Set<string>();
// Failed runs per kept folder, and the job that lists them, so retries reuse it.
const inPlaceFailures = new Map<string, { tries: number; jobId: string | undefined }>();
// A folder that keeps failing waits longer each time, behind the others, then is given up on.
const IN_PLACE_TRIES = 5;

const speciesListsIn = async () =>
  !runningJobNames.has("pack-download") && (await pool.query(`SELECT 1 FROM downloaded_packs LIMIT 1`)).rows.length > 0;
// Only Wildlife matches species: an account without it never needs the lists.
const waitsForSpecies = async (userId: string) =>
  (await userModes(userId)).includes("wildlife") && !(await speciesListsIn());

// When each queued folder was first found missing. An install setting, not a column: created_at is
// bumped on every miss, and this only needs to outlive restarts.
const IN_PLACE_MISSING_KEY = "in_place_missing_since";
const IN_PLACE_GIVE_UP_MS = 30 * 24 * 60 * 60 * 1000;

/** Notes a queued folder as missing (or back, with `missing` false); true once it's been gone 30 days. */
async function missingTooLong(userId: string, folder: string, missing = true): Promise<boolean> {
  const since = (await getInstallSetting<Record<string, string>>(pool, IN_PLACE_MISSING_KEY)) ?? {};
  const key = `${userId}:${folder}`;
  const first = since[key];
  if (!missing && !first) return false;
  if (missing && !first) since[key] = new Date().toISOString();
  else if (missing && Date.now() - Date.parse(first) <= IN_PLACE_GIVE_UP_MS) return false;
  else delete since[key];
  await setInstallSetting(pool, IN_PLACE_MISSING_KEY, since);
  return missing && !!first;
}

/** This user's queued folders that can be imported now: one unplugged isn't waited on. */
async function queuedInPlace(userId: string): Promise<string[]> {
  const { rows } = await pool.query<{ folder: string }>(`SELECT folder FROM in_place_imports WHERE user_id = $1`, [
    userId,
  ]);
  const here: string[] = [];
  for (const { folder } of rows) if (await isDirectory(folder)) here.push(folder);
  return here;
}

async function nextInPlace(): Promise<boolean> {
  if (reimportJob.status.running || libraryMoving() || setAsideImporting()) return true;
  if (inPlaceScanning) {
    const { userId, folder, jobId } = inPlaceScanning;
    inPlaceScanning = null;
    const key = `${userId}:${folder}`;
    const here = await isDirectory(folder);
    // Another library job ran since: the outcome is its, so the folder is simply tried again.
    if (currentJob?.id !== jobId) {
      // Kept as it is.
    } else if (reimportJob.status.error && here) {
      // Failed: tried again later. Unplugged mid-run: kept, to be imported once it's back.
      const tries = (inPlaceFailures.get(key)?.tries ?? 0) + 1;
      if (tries >= IN_PLACE_TRIES) {
        // Given up: its failed import stays listed with the reason.
        inPlaceFailures.delete(key);
        await pool.query(`DELETE FROM in_place_imports WHERE user_id = $1 AND folder = $2`, [userId, folder]);
      } else {
        inPlaceFailures.set(key, { tries, jobId });
        await pool.query(
          `UPDATE in_place_imports SET created_at = now() + make_interval(mins => $3) WHERE user_id = $1 AND folder = $2`,
          [userId, folder, 2 ** (tries - 1)],
        );
      }
    } else if (!reimportJob.status.error && here) {
      inPlaceFailures.delete(key);
      await pool.query(`DELETE FROM in_place_imports WHERE user_id = $1 AND folder = $2`, [userId, folder]);
    }
  }
  const item = (
    await pool.query<{ user_id: string; folder: string; files: string[] | null; later: boolean }>(
      `SELECT user_id, folder, files, created_at > now() AS later FROM in_place_imports ORDER BY created_at, folder LIMIT 1`,
    )
  ).rows[0];
  if (!item) return false;
  if (item.later) return true;
  if (!(await isDirectory(item.folder))) {
    // Unplugged since: tried again once it's back, after the others, and dropped once gone a month.
    if (await missingTooLong(item.user_id, item.folder))
      await pool.query(`DELETE FROM in_place_imports WHERE user_id = $1 AND folder = $2`, [item.user_id, item.folder]);
    else
      await pool.query(`UPDATE in_place_imports SET created_at = now() WHERE user_id = $1 AND folder = $2`, [
        item.user_id,
        item.folder,
      ]);
    return true;
  }
  await missingTooLong(item.user_id, item.folder, false);
  if (await waitsForSpecies(item.user_id)) return true;
  const paused = pausedInPlace.delete(`${item.user_id}:${item.folder}`);
  if (
    startScan(
      item.user_id,
      item.folder,
      null,
      false,
      true,
      "skip",
      null,
      false,
      [],
      { kind: "library", params: null, paused, id: inPlaceFailures.get(`${item.user_id}:${item.folder}`)?.jobId },
      item.files,
    )
  )
    inPlaceScanning = { userId: item.user_id, folder: item.folder, jobId: currentJob?.id };
  return true;
}

/** Queues folders to import where they are once the species lists are in (setup's kept folders,
 *  a Lightroom catalogue's). `files` limits a folder to those of its files; one without is imported
 *  whole. Callers check each is an allowed folder first. */
export async function queueInPlace(
  userId: string,
  folders: string[],
  files: Record<string, string[]> = {},
): Promise<void> {
  for (const folder of new Set(folders))
    // Queued again: the whole folder wins, else both lists.
    await pool.query(
      `INSERT INTO in_place_imports (user_id, folder, files) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, folder) DO UPDATE SET files = CASE
         WHEN in_place_imports.files IS NULL OR EXCLUDED.files IS NULL THEN NULL
         ELSE ARRAY(SELECT DISTINCT unnest(in_place_imports.files || EXCLUDED.files)) END`,
      [userId, folder, files[folder] ?? null],
    );
  pumpInPlace();
}

/** True while this user's queued folders are still waiting or a library import is running. */
export async function inPlacePending(userId: string): Promise<boolean> {
  if (reimportJob.status.running) return true;
  return (await queuedInPlace(userId)).length > 0;
}

/** Imports the kept folders still waiting; also on startup, to carry on after a restart. */
export function pumpInPlace(): void {
  if (inPlaceTimer) return;
  const next = () => {
    void nextInPlace()
      .catch((err: unknown) => {
        log.warn({ err }, "[import-in-place] check failed");
        return true;
      })
      .then((more) => {
        inPlaceTimer = more ? setTimeout(next, 2000) : null;
        inPlaceTimer?.unref?.();
      });
  };
  inPlaceTimer = setTimeout(next, 0);
  inPlaceTimer.unref?.();
}

/** The scan a watched folder triggers: in place, culling rejects left out, like a folder import. */
export function startWatchedFolderScan(userId: string, folder: string): boolean {
  const params: ResumeParams = {
    walkDirs: [folder],
    volumeId: null,
    organize: false,
    foreign: true,
    cullOption: "skip",
    mergeRecord: false,
    goneAlready: [],
  };
  return startScan(userId, folder, null, false, true, "skip", null, false, [], { kind: "watched", params });
}

// What the scan reads (listManagedFiles) and their sidecars: anything else would sit in the library unused.
const COPIED_EXTENSIONS = new Set([...ACCEPTED_PHOTO_EXTENSIONS, ...VENDOR_RAW_EXTENSIONS, ".xmp"]);

/** Whether a scan or Review's import is running, so another can't start. */
export const scanRunning = (): boolean => reimportJob.status.running || setAsideImporting();

/** A folder import a connected app asked for: files stay where they are (`copy` false) or a copy is
 *  staged in Lifer's data folder and filed by species. `keyId` is the app's key, recorded on new
 *  captures. Returns false while another scan runs. */
export function startFolderImport(
  userId: string,
  folder: string,
  copy: boolean,
  keyId: string | null,
  options: Pick<AppImport, "domain" | "domains" | "tagging" | "narrow" | "speciesId"> = { domain: null, tagging: null },
  /** In place only: just these files (and their same-stem pairs) under `folder`, not the whole folder. */
  only: string[] | null = null,
  record: JobRecord = { kind: "library", params: null },
): AppImport | null {
  const app: AppImport = { keyId, filed: [], skipped: [], ...options };
  if (!copy) return startScan(userId, folder, null, false, true, "skip", app, false, [], record, only) ? app : null;
  if (setAsideImporting()) return null;
  const started = reimportJob.start(async (ctx) => {
    // Listed first (photos found so far), then copied (bytes), so the list of imports shows which.
    ctx.update({ currentItem: path.basename(folder) });
    // Folders ignored in Review are neither counted nor copied, as an in-place scan never reads them.
    const ignored = await ignoredFolderTest(userId, null);
    let bytes = 0;
    let found = 0;
    for await (const { absolutePath, name } of walkFiles(folder, ignored)) {
      ctx.throwIfCancelled();
      const ext = path.extname(name).toLowerCase();
      if (!COPIED_EXTENSIONS.has(ext)) continue;
      bytes += (await stat(absolutePath).catch(() => null))?.size ?? 0;
      if (ext !== ".xmp") ctx.update({ found: ++found });
    }
    const staged = await stageFolderFor(folder, userId, bytes);
    try {
      ctx.update({ phase: "copying", copied: 0, copyTotal: bytes });
      let copied = 0;
      await cp(folder, staged, {
        recursive: true,
        filter: async (src) => {
          ctx.throwIfCancelled();
          const st = await stat(src).catch(() => null);
          if (st?.isDirectory()) return !ignored(src);
          if (!COPIED_EXTENSIONS.has(path.extname(src).toLowerCase())) return false;
          // Counted as each file starts: close enough for a progress bar.
          ctx.update({ copied: (copied += st?.size ?? 0) });
          return true;
        },
      });
      ctx.throwIfCancelled();
    } catch (err) {
      // Only our own copy, never filed from yet: the app's folder is never touched.
      await rm(staged, { recursive: true, force: true });
      await releaseStaging(staged, userId);
      throw err;
    }
    try {
      return await runReimportJob(ctx, userId, [staged], null, true, true, "skip", app);
    } finally {
      // Copies Lifer already had and skipped ones go; set-aside photos wait in staging for Review.
      await releaseStaging(staged, userId, app.skipped);
    }
  }, freshExtra());
  if (!started) return null;
  appImport = app;
  jobUserId = userId;
  track(userId, [folder], record);
  return app;
}

/** Resolves once the current scan (if any) has ended. */
export const scanSettled = (): Promise<void> => reimportJob.settled();

/** The progress of the current scan, for the owner only. `filed` (folder-relative) once it ends. */
export function folderImportProgress(userId: string) {
  const s = reimportJob.status;
  if (!isJobOwner(userId)) return { running: s.running, processed: 0, total: 0 };
  const filed = s.running ? undefined : appImport?.filed;
  const done = s.processedJpegs + s.processedRaws;
  return {
    running: s.running,
    processed: done,
    total: s.totalJpegs + s.totalRaws,
    imported: s.jpegsRecovered + s.rawsRecovered,
    alreadyHad: s.jpegsAlreadyKnown + s.rawsAlreadyKnown,
    skipped: s.jpegsRejected + s.jpegsIgnored,
    notWildlife: s.jpegsNotWildlife + s.jpegsMaybeWildlife,
    needReview: s.unmatched.length + s.rawsUnmatched,
    error: s.error,
    cancelled: s.cancelled,
    filed,
  };
}

export async function libraryRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  // Polled by the app's banner: is the photo library folder still there?
  app.get("/library/folder-status", { preValidation: requireAuth, schema: {} }, async () => checkLibraryFolder());

  // Setup asks whether the chosen folder already holds a Lifer library, to offer back the
  // countries and animal groups it had and then its photos (a reimport).
  app.get(
    "/library/existing",
    {
      preValidation: requireAuth,
      schema: {
        response: replies(
          Type.Object({
            found: Type.Boolean(),
            regions: Type.Array(Type.String({ description: "Country names, as the region list has them" })),
            taxa: Type.Array(Type.String({ description: "Animal groups; empty means every group" })),
            checked: Type.Boolean({
              description:
                "False when the list of downloads couldn't be reached: regions and taxa are unknown, not none",
            }),
          }),
        ),
      },
    },
    async () => {
      const record = libraryRecord();
      if (!record) return { found: false, regions: [], taxa: [], checked: true };
      const ids = new Set(record.packs ?? []);
      // Offline-first: an unreachable list means "couldn't check yet", never "it had nothing".
      const index = ids.size > 0 ? await fetchPackIndex().catch(() => null) : null;
      if (ids.size > 0 && !index) return { found: true, regions: [], taxa: [], checked: false };
      const entries = (index?.packs ?? []).filter((p) => ids.has(p.id) || ids.has(`${p.id}.small`));
      const regions = [...new Set(entries.map((p) => p.region).filter((r): r is string => !!r))];
      // An all-groups download (no taxon) means every group.
      const taxa = entries.some((p) => p.region && !p.taxon)
        ? []
        : [...new Set(entries.map((p) => p.taxon).filter((t): t is string => !!t))];
      return { found: true, regions, taxa, checked: true };
    },
  );

  // The import picker asks whether a folder is another Lifer library, to say everything comes
  // back with it (seen, targets, card covers, trips and albums), not just photos.
  app.get(
    "/library/inspect-folder",
    {
      preValidation: requireAuth,
      schema: {
        querystring: Type.Object({ path: Type.String({ minLength: 1 }) }),
        response: replies(
          Type.Object({
            liferLibrary: Type.Boolean(),
            species: Nullable(
              Type.Object(
                { id: Type.String(), scientific_name: Type.String(), common_name: Nullable(Type.String()) },
                { description: "The one species the folder's name names, if it names exactly one" },
              ),
            ),
          }),
        ),
      },
    },
    async (request, reply) => {
      if (!path.isAbsolute(request.query.path))
        return reply.code(400).send({ error: "path must be an absolute folder path" });
      const folder = assertAllowedPath(request.query.path);
      const named = await matchSpeciesFromFilename(pool, path.basename(folder));
      const species = named.length === 1 ? named[0] : null;
      return {
        liferLibrary: isLiferLibrary(folder),
        species: species && {
          id: species.id,
          scientific_name: species.scientific_name,
          common_name: species.common_name,
        },
      };
    },
  );

  // Imports set-aside photos as the species the user confirmed (usually iNaturalist's suggestion),
  // adding it as a hand-added species when the catalog lacks it.
  app.post(
    "/library/reimport/assign",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            contentHashes: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 500 })),
            like: Type.Optional(LikeId),
            inatTaxonId: Type.Integer({ minimum: 1 }),
            scientificName: Type.String({ minLength: 1 }),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            assigned: Type.Integer(),
            gone: ImportReply.properties.gone,
            queued: ImportReply.properties.queued,
          }),
        ),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { contentHashes, like, inatTaxonId, scientificName } = request.body;
      if (!contentHashes === !like) return reply.code(400).send({ error: "Send contentHashes or like" });
      if (reimportJob.status.running) return reply.code(409).send({ error: "Wait for the scan to finish" });
      const files = like
        ? { rows: [] }
        : await pool.query<{ id: string }>(
            `SELECT id FROM set_aside_files WHERE user_id = $1 AND content_hash = ANY($2)`,
            [userId, contentHashes],
          );
      if (!like && files.rows.length === 0) return { assigned: 0, gone: 0 };
      const inCatalog = await pool.query<{ id: string }>(
        `SELECT id FROM species WHERE inat_taxon_id = $1 OR lower(scientific_name) = lower($2)
         ORDER BY is_other_taxa ASC LIMIT 1`,
        [inatTaxonId, scientificName],
      );
      let speciesId = inCatalog.rows[0]?.id;
      if (!speciesId) {
        const { resolveOrCreateOtherTaxaSpecies } = await import("../species/otherTaxaSpecies.js");
        try {
          ({ speciesId } = await resolveOrCreateOtherTaxaSpecies(inatTaxonId, { enrichLater: true }));
        } catch (err) {
          request.log.warn({ err }, "Couldn't add the taxon");
          return reply.code(502).send({ error: describeError(err) });
        }
      }
      // Again: a scan may have started during the iNaturalist lookup.
      if (reimportJob.status.running) return reply.code(409).send({ error: "Wait for the scan to finish" });
      if (like) return { assigned: 0, gone: 0, queued: await importLike(userId, like, speciesId) };
      const { imported, gone } = await importAs(
        userId,
        files.rows.map((f) => f.id),
        speciesId,
      );
      return { assigned: imported, gone };
    },
  );

  app.post(
    "/library/reimport",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            volumeId: Type.Optional(Uuid()),
            path: Type.Optional(Type.String()),
            paths: Type.Optional(
              Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), {
                minItems: 1,
                maxItems: 100,
                description:
                  "Several folders imported as one run, one after another with the same options. A folder inside another one listed is read once; one that's gone when its turn comes is skipped",
              }),
            ),
            organize: Type.Optional(Type.Boolean()),
            speciesId: Type.Optional(
              Uuid({ description: "One folder of one species: every photo in it is filed as this species" }),
            ),
            copy: Type.Optional(
              Type.Boolean({
                description: "With speciesId: a copy is filed in the library by species, the folder left as it is",
              }),
            ),
            cullMarks: Type.Optional(
              Type.Enum([...CULL_MARKS_OPTIONS], {
                description:
                  "Photos a culling app rejected: skip leaves them out (the default for a folder path), hide recovers them hidden (the default when rescanning the library), ignore recovers them as usual",
              }),
            ),
          },
          { additionalProperties: false },
        ),
      },
    },
    async (request, reply) => {
      if (libraryMoving()) return reply.code(409).send({ error: "Wait for the library move to finish" });
      if (reimportJob.status.running) return reply.code(409).send({ error: "A reimport is already running" });
      if (setAsideImporting())
        return reply.code(409).send({ error: "Wait for the photos picked in Review to finish importing" });
      const userId = request.user!.id;
      const { speciesId, copy } = request.body;
      if (speciesId) {
        if (
          request.body.organize ||
          request.body.volumeId ||
          (request.body.paths?.length ?? (request.body.path ? 1 : 0)) !== 1
        )
          return reply.code(400).send({ error: "Pick one folder" });
        if (!(await userModes(userId)).includes("wildlife"))
          return reply.code(400).send({ error: "Turn on Wildlife first" });
        if (!(await pool.query(`SELECT 1 FROM species WHERE id = $1`, [speciesId])).rowCount)
          return reply.code(400).send({ error: "That species wasn't found" });
        // A copy is filed as it's read: an unplugged library's wait on this computer.
        const missing = copy && knownLibraryProblem(await checkLibraryFolder());
        if (missing && !libraryUnplugged()) throw new LibraryFolderUnavailableError(missing.message);
      } else if (copy) return reply.code(400).send({ error: "copy needs speciesId" });

      // volumeId walks that drive's "Lifer Originals" folder (as a store-mode upload would use) and
      // repairs known files whose ref or volume drifted.
      // `path` is a folder from another app's layout; `organize` (only with it) moves matched files into
      // Lifer's species folders.
      let walkDirs = [ORIGINALS_DIR];
      let volumeContext: VolumeContext | null = null;
      let chosen: ChosenFolder[] = [];
      // Among several folders, one that's not there (a drive unplugged) is skipped and noted.
      const gone: string[] = [];
      const asked = request.body.paths ?? (request.body.path ? [request.body.path] : []);
      if (asked.length > 0) {
        if (asked.some((p) => !path.isAbsolute(p)))
          return reply.code(400).send({ error: "path must be an absolute folder path" });
        const allowed: string[] = [];
        for (const p of outermostFolders(asked)) {
          try {
            const candidate = assertAllowedPath(p);
            if (await isDirectory(candidate)) allowed.push(candidate);
            else gone.push(p);
          } catch (err) {
            // Only a folder inside the allowed roots counts as unplugged: never probe one outside them.
            if (asked.length === 1 || !allowedRootFor(p)) throw err;
            gone.push(p);
          }
        }
        if (allowed.length === 0) return reply.code(400).send({ error: "That folder doesn't exist" });
        walkDirs = outermostFolders(allowed);
        // Choosing a folder wins over an ignored one holding it. Once, here: a queued or resumed run
        // keeps what the user has ignored since.
        const picked = await chooseFolders(userId, walkDirs);
        if (picked.unreadable) return reply.code(409).send(unreadableReply(picked.unreadable));
        chosen = picked.chosen;
      } else if (request.body.volumeId) {
        const resolved = await resolveChosenVolumeDestination(userId, request.body.volumeId);
        if (!resolved) return reply.code(400).send({ error: "That drive isn't connected right now" });
        walkDirs = [resolved.baseDir];
        volumeContext = resolved;
      }

      if (speciesId) {
        const params: ResumeParams = {
          walkDirs,
          volumeId: null,
          organize: false,
          foreign: true,
          cullOption: "skip",
          mergeRecord: false,
          goneAlready: gone,
          speciesId,
          copy: Boolean(copy),
        };
        const options = { domain: null, tagging: null, speciesId };
        const record: JobRecord = { kind: "library", params };
        if (!startFolderImport(userId, walkDirs[0], Boolean(copy), null, options, null, record)) {
          await unchooseFolders(userId, chosen);
          return reply.code(409).send({ error: "A reimport is already running" });
        }
        await listing;
        return { started: true };
      }

      const organize = Boolean(request.body.organize);

      // Background job, polled via /status.
      const foreign = asked.length > 0;
      const cullOption = request.body.cullMarks ?? (foreign ? "skip" : "hide");
      const params: ResumeParams = {
        walkDirs,
        volumeId: volumeContext ? (request.body.volumeId ?? null) : null,
        organize,
        foreign,
        cullOption,
        mergeRecord: false,
        goneAlready: gone,
      };
      if (
        !startScan(userId, walkDirs, volumeContext, organize, foreign, cullOption, null, false, gone, {
          kind: "library",
          params,
        })
      ) {
        // Another scan started meanwhile: the ignored folders go back as they were.
        await unchooseFolders(userId, chosen);
        return reply.code(409).send({ error: "A reimport is already running" });
      }

      await listing;
      return { started: true };
    },
  );

  // Setup's "Keep my structure": imports these folders where they are, in the background, as soon
  // as the species lists finish downloading.
  app.post(
    "/library/import-in-place",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          { folders: Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), { minItems: 1, maxItems: 20 }) },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const folders: string[] = [];
      for (const folder of request.body.folders) {
        if (!path.isAbsolute(folder)) return reply.code(400).send({ error: "Pick a folder" });
        const allowed = assertAllowedPath(folder);
        if (!(await isDirectory(allowed))) return reply.code(400).send({ error: "That folder isn't there any more" });
        folders.push(allowed);
      }
      // The folders picked win over an ignored one holding them; the record's trip folders don't.
      const picked = await chooseFolders(userId, folders);
      if (picked.unreadable) return reply.code(409).send(unreadableReply(picked.unreadable));
      // Trip folders the library's record names elsewhere go first, so the library's trips find
      // their photos when it's restored.
      const trips: string[] = [];
      for (const folder of await tripFoldersOutside(userId, folders)) {
        try {
          trips.push(assertAllowedPath(folder));
        } catch {
          // A server only imports inside its allowed folders.
        }
      }
      await queueInPlace(userId, [...trips, ...folders]);
      return { ok: true };
    },
  );

  app.get(
    "/library/import-in-place/status",
    {
      preValidation: requireAuth,
      schema: {
        response: replies(
          Type.Object({
            queued: Type.Integer({ description: "Folders still to import" }),
            waitingForSpecies: Type.Boolean(),
            scanning: Type.Boolean({ description: "One of them is being imported now" }),
          }),
        ),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const scanning = inPlaceScanning?.userId === userId && reimportJob.status.running;
      const waiting = (await queuedInPlace(userId)).length;
      return {
        queued: waiting - (scanning ? 1 : 0),
        waitingForSpecies: waiting > 0 && (await waitsForSpecies(userId)),
        scanning,
      };
    },
  );

  app.get("/library/reimport/status", { preValidation: requireAuth, schema: {} }, async (request) => {
    if (isJobOwner(request.user!.id)) return reimportJob.status;
    // Someone else's scan: report only that one is running, none of its results.
    return { ...idleJobStatus<ReimportResult>(), ...freshExtra(), running: reimportJob.status.running };
  });

  app.get(
    "/library/reimport/general-ids",
    {
      preValidation: requireAuth,
      schema: { response: replies(Type.Object({ captureIds: Type.Array(Uuid()) })) },
    },
    async (request) => ({ captureIds: isJobOwner(request.user!.id) ? generalCaptureIds : [] }),
  );

  // Stops between files; in-flight files finish and queued ones are left untouched.
  app.post(
    "/library/reimport/cancel",
    { preValidation: requireAuth, schema: { response: replies(Ok) } },
    async (request, reply) => {
      if (!isJobOwner(request.user!.id)) return reply.code(409).send({ error: "No reimport is running" });
      if (!cancelReimport()) return reply.code(409).send({ error: "No reimport is running" });
      return { ok: true };
    },
  );

  // Marks an unmatched file so it stops resurfacing, and drops it from the current job's list. Its
  // set-aside row stays, hidden, for Stop ignoring.
  app.post(
    "/library/ignore",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          { contentHash: Type.Optional(Type.String({ minLength: 1 })), like: Type.Optional(LikeId) },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const { contentHash, like } = request.body;
      if (!contentHash === !like) return reply.code(400).send({ error: "Send contentHash or like" });
      const userId = request.user!.id;
      const hashes = like ? await ignoreLike(userId, like) : [contentHash!];
      if (contentHash) await ignoreLibraryFile(userId, contentHash);
      if (isJobOwner(userId)) {
        reimportJob.status.unmatched = reimportJob.status.unmatched.filter(
          (f) => !hashes.includes(f.contentHash ?? ""),
        );
      }
      return { ok: true };
    },
  );

  await setAsideRoutes(fastify);
}
