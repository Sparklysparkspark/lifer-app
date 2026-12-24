// Settings' "Reorganize": re-files every managed original where its kind's filing rule asks
// (managedFolders.ts decides where), onto another drive too, then rewrites the moved captures'
// metadata. A file in a trip's folder stays under it unless its photo's trip changed
// (ReorganizeOnly.followTrip). A file whose drive isn't connected waits in the filing queue.
import { existsSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { pool } from "@lifer/core/db.js";
import { ORIGINALS_DIR } from "@lifer/core/config.js";
import { log } from "@lifer/core/lib/log.js";
import { isWithin } from "@lifer/core/lib/pathContainment.js";
import { DiskFullError } from "@lifer/core/lib/freeSpace.js";
import { createJob, describeError, type JobContext } from "../lib/job.js";
import { removeEmptyDirsUpward } from "../lib/fsCleanup.js";
import { isSameEntry, moveOriginal } from "../lib/originalsWrite.js";
import { getUserFileSettings, type UserFileSettings } from "../lib/userFileSettings.js";
import { userModes } from "../lib/modes.js";
import { createLimiter } from "@lifer/core/lib/concurrency.js";
import { PLACE_FOLDER_LEVELS, keepsOriginalName, type FilingKind, type FolderLevel, type Mode } from "@lifer/shared";
import { extractExif, metadataGoesInFile, preserveFileName, readExifTags, readPreservedFileName } from "./exif.js";
import { classifyFile } from "./versionGrouping.js";
import { moveSidecars } from "./sidecarNames.js";
import {
  fileRoots,
  isHeld,
  locateManagedOriginal,
  organizedFolderFor,
  planReorganize,
  reorganizeKind,
  rootOf,
  tripFolderSql,
  type FileRoot,
  type FilingSubject,
  type ManagedFileLocation,
} from "./managedFolders.js";
import { followCopies, queueTransfers } from "./filingQueue.js";
import { resolveChosenVolumeDestination, tagWithRegisteredVolume } from "../storageVolumes/resolve.js";
import { syncCaptureXmpSidecarsLogged } from "./xmpSidecarSync.js";
import { getFileNameTemplate } from "../settings/metadataSettings.js";
import { captureFacts, nextSeq, renderFileStem, stemPattern, templateValues } from "./templateVars.js";

/** The name the file name template gives a capture's file in `folder`. A name that already
 *  follows the template is kept, so running Reorganize again renames nothing; a capture's other
 *  files (its RAW, its video) take the name its first file got. */
async function templatedName(
  template: string,
  captureId: string,
  current: string,
  folder: string,
  chosen: Map<string, string>,
): Promise<string> {
  const ext = path.extname(current);
  const currentStem = path.basename(current, ext);
  const known = chosen.get(captureId);
  if (known) return `${known}${ext}`;
  const facts = await captureFacts(captureId);
  if (!facts) return path.basename(current);
  const preserved = await readPreservedFileName(current);
  const original = preserved ? path.basename(preserved, path.extname(preserved)) : currentStem;
  const values = await templateValues({ ...facts, original });
  let stem = currentStem;
  if (!stemPattern(template, values)?.test(currentStem)) {
    const seq = template.includes("{seq}") ? await nextSeq(folder, template, values) : null;
    stem = renderFileStem(template, { ...values, seq }) ?? currentStem;
  }
  chosen.set(captureId, stem);
  return `${stem}${ext}`;
}

/** `dest`, or the first "-2", "-3"... beside it that's free. */
function freeName(dest: string): string {
  const ext = path.extname(dest);
  const base = dest.slice(0, dest.length - ext.length);
  for (let n = 2; existsSync(dest); n++) dest = `${base}-${n}${ext}`;
  return dest;
}

export interface ReorganizeCounts {
  moved: number;
  skipped: number;
  failed: number;
  /** Queued for a drive that isn't connected; moved when it is. */
  waiting: number;
  /** Why the latest failed file couldn't be moved, so "3 failed" can be looked into. */
  lastError: string | null;
}

export interface ReorganizeResult extends ReorganizeCounts {
  total: number;
}

export const REORGANIZE_IDLE_COUNTS: ReorganizeCounts = {
  moved: 0,
  skipped: 0,
  failed: 0,
  waiting: 0,
  lastError: null,
};

/** Moves `current` to `dest` (a rename, or a copy across drives) and then runs `saveRef`. If
 *  saving fails the file is put back, so the stored path still points at it. */
export async function moveOriginalFile(current: string, dest: string, saveRef: () => Promise<void>): Promise<void> {
  await moveOriginal(current, dest, saveRef);
}

/** A file's sidecars follow it under the same naming, so other apps' edits stay with the file. */
async function moveSidecar(from: string, to: string): Promise<void> {
  await moveSidecars(from, to, metadataGoesInFile(from), (sidecar, target) =>
    moveOriginal(sidecar, target).catch((err: unknown) =>
      log.warn({ err, ref: sidecar }, "[reorganize] Couldn't move a sidecar with its file"),
    ),
  );
}

/** Limits a run to these captures' files, which then all get their metadata rewritten with
 *  `sync` (their place just changed, so their files' location fields follow). */
export interface ReorganizeOnly {
  captureIds: string[];
  sync?: { replacePlace?: boolean; replaceLabel?: boolean; replaceGps?: boolean };
  /** Their trip just changed, so a file may also change root: into the folder of the trip it's
   *  now in, or out of a trip's folder back to the library. */
  followTrip?: boolean;
}

/** The root a file belongs under once its photo's trip changed: that trip's folder, or the library
 *  for a file leaving a trip's folder. Null when the new root isn't there (a disconnected drive). */
function tripChangeRoot(found: ManagedFileLocation, tripFolder: string | null): ManagedFileLocation | null {
  const root = tripFolder ?? (found.tripRoot ? ORIGINALS_DIR : found.root!);
  if (path.resolve(root) === path.resolve(found.root!)) return found;
  // A trip folder in the library may not exist yet (one that follows the layout gets none up front).
  if (!existsSync(root) && !(tripFolder && isWithin(ORIGINALS_DIR, root) && existsSync(ORIGINALS_DIR))) return null;
  // Off its old volume: the new path is tagged again once it's known.
  return { path: found.path, mountPath: null, root, tripRoot: !!tripFolder };
}

/** Each mode's filing settings, read once per run. */
function settingsPerMode(userId: string): (mode: Mode) => Promise<UserFileSettings> {
  const read = new Map<Mode, Promise<UserFileSettings>>();
  return (mode) => {
    if (!read.has(mode)) read.set(mode, getUserFileSettings(userId, mode));
    return read.get(mode)!;
  };
}

/** `counts` is the job's live status, updated as files are handled. `mode` limits the run to that
 *  mode's files, each filed by its own mode's rules. */
export async function runReorganize(
  ctx: JobContext<ReorganizeResult, ReorganizeCounts>,
  userId: string,
  counts: ReorganizeCounts,
  only?: ReorganizeOnly,
  mode?: Mode,
): Promise<ReorganizeResult> {
  const settingsFor = settingsPerMode(userId);

  const originalsRes = await pool.query<{
    id: string;
    ref: string;
    kind: string;
    capture_id: string | null;
    species_id: string | null;
    scientific_name: string | null;
    taken_at: Date | null;
    location_label: string | null;
    region_id: string | null;
    trip_id: string | null;
    volume_id: string | null;
    volume_relative_path: string | null;
    trip_destination: string | null;
    has_raw: boolean;
    camera_original: boolean | null;
    domain: Mode;
    camera_model: string | null;
  }>(
    // captures_all without trashed ones: a hidden photo's files are organized like any other. An
    // unmatched RAW (no capture) is Wildlife's.
    `SELECT o.id, o.ref, o.kind, o.capture_id, o.volume_id, o.volume_relative_path, o.camera_original,
            EXISTS (SELECT 1 FROM originals r WHERE r.capture_id = o.capture_id AND r.kind = 'raw') AS has_raw,
            COALESCE(c.species_id, o.species_id) AS species_id,
            COALESCE(s1.scientific_name, s2.scientific_name) AS scientific_name,
            c.taken_at, c.location_label, c.region_id, c.trip_id, ${tripFolderSql("t", "c.domain")} AS trip_destination,
            COALESCE(c.domain, 'wildlife') AS domain, c.camera_model
     FROM originals o
     LEFT JOIN captures_all c ON c.id = o.capture_id AND c.deleted_at IS NULL
     LEFT JOIN trips t ON t.id = c.trip_id
     LEFT JOIN species s1 ON s1.id = c.species_id
     LEFT JOIN species s2 ON s2.id = o.species_id
     WHERE o.managed = true AND o.user_id = $1 AND ($2::uuid[] IS NULL OR o.capture_id = ANY($2::uuid[]))
       AND ($3::text IS NULL OR COALESCE(c.domain, 'wildlife') = $3)`,
    [userId, only?.captureIds ?? null, mode ?? null],
  );
  const total = originalsRes.rows.length;
  // With a file name template, files are renamed too: a capture's main file first, so its RAW and
  // video take the same name.
  const nameTemplate = await getFileNameTemplate(userId);
  const renaming = !keepsOriginalName(nameTemplate);
  const chosenNames = new Map<string, string>();
  if (renaming) originalsRes.rows.sort((a, b) => Number(a.kind === "raw") - Number(b.kind === "raw"));
  // Every trip folder is a root, so a file still in the folder of a trip its photo left is found.
  const tripFolders = only?.followTrip
    ? (
        await pool.query<{ destination_folder: string }>(`SELECT destination_folder FROM trips WHERE user_id = $1`, [
          userId,
        ])
      ).rows.map((r) => r.destination_folder)
    : [];
  ctx.update({ phase: "moving", total, processed: 0 });
  const bump = () => ctx.update({ processed: counts.moved + counts.skipped + counts.failed + counts.waiting });

  // A file moves exactly when its species label changed, which also makes its embedded EXIF/XMP
  // label stale. Collect those captures and resync their metadata after the move loop.
  const captureIdsToResync = new Set<string>();
  for (const original of originalsRes.rows) {
    // Stops between files; the files already moved stay moved and get their metadata resynced.
    if (ctx.signal.aborted) break;
    ctx.update({ currentItem: path.basename(original.ref) });
    // One on a drive that isn't connected, or held for one, is left alone, as is a Wildlife file
    // with no species to file it under.
    const subject: FilingSubject | null =
      original.domain !== "wildlife"
        ? { mode: original.domain }
        : original.species_id && original.scientific_name
          ? { mode: "wildlife", speciesId: original.species_id }
          : null;
    const settings = await settingsFor(original.domain);
    const found = subject ? await locateManagedOriginal(userId, original, tripFolders, settings) : null;
    if (!found || !existsSync(found.path) || isHeld(found.path)) {
      counts.skipped++;
      bump();
      continue;
    }
    const current = found.path;
    const kind = await reorganizeKindOf(settings, { ...original, path: current });
    let location: ManagedFileLocation | null = found;
    let volume: { volumeId: string; mountPath: string } | null | undefined;
    if (only?.followTrip && found.root) location = tripChangeRoot(found, original.trip_destination);
    else {
      // The kind's rule decides the drive and the folder the tree starts in; a file already on one
      // of its drives stays on that drive, and one in a trip's folder stays under it.
      const root = found.root ? { dir: found.root, trip: found.tripRoot } : null;
      const plan = await planReorganize(userId, settings, {
        kind,
        volumeId: original.volume_id,
        root,
        bytes: (await stat(current)).size,
      });
      if (plan.target) {
        await queueTransfers(pool, userId, original.id, plan.target.transfers);
        if (plan.waiting) {
          counts.waiting++;
          bump();
          continue;
        }
        location = {
          path: current,
          mountPath: plan.target.volume?.mountPath ?? null,
          root: plan.target.base,
          tripRoot: false,
        };
        volume = plan.target.volume;
      }
    }
    if (!location?.root) {
      counts.skipped++;
      bump();
      continue;
    }
    // Unmatched RAWs (capture_id NULL, filed straight into a species' own folder) have no
    // captures.taken_at to read a year from; the file's own EXIF is the only place left to look.
    const takenAt = original.capture_id ? original.taken_at : (await extractExif(current)).takenAt;

    const folder = await organizedFolderFor(
      userId,
      location,
      {
        kind: original.kind,
        subject: subject!,
        takenAt,
        locationLabel: original.location_label,
        regionId: original.region_id,
        tripId: original.trip_id,
        camera: original.camera_model,
        cameraJpeg: kind === "cameraJpeg",
      },
      settings,
    );
    const name =
      folder && renaming && original.capture_id
        ? await templatedName(nameTemplate, original.capture_id, current, folder, chosenNames)
        : path.basename(current);
    let dest = folder ? path.join(folder, name) : current;
    if (
      !folder ||
      path.resolve(dest) === path.resolve(current) ||
      (existsSync(dest) && (await isSameEntry(current, dest)))
    ) {
      counts.skipped++;
      bump();
      continue;
    }
    try {
      await mkdir(folder, { recursive: true });
      if (existsSync(dest)) {
        // Another file already sits at this organized path (often a hidden duplicate of this
        // photo): take a free "-2" beside it. Nothing is ever overwritten.
        dest = freeName(dest);
        if (original.capture_id) chosenNames.set(original.capture_id, path.basename(dest, path.extname(dest)));
      }
      // Before the first rename, so {original} still means the camera's name later.
      if (path.basename(dest) !== path.basename(current)) await preserveFileName(current, path.basename(current));
      const oldFolder = path.dirname(current);
      // The rule's drive when it named one, else whichever registered volume the new path is on
      // (none for the library).
      const newVolume = volume
        ? { volumeId: volume.volumeId, volumeRelativePath: dest.slice(volume.mountPath.length) }
        : location === found
          ? {
              volumeId: original.volume_id,
              volumeRelativePath: found.mountPath ? dest.slice(found.mountPath.length) : null,
            }
          : await tagWithRegisteredVolume(userId, dest);
      await moveOriginalFile(current, dest, async () => {
        await pool.query(`UPDATE originals SET ref = $1, volume_id = $2, volume_relative_path = $3 WHERE id = $4`, [
          dest,
          newVolume.volumeId,
          newVolume.volumeRelativePath,
          original.id,
        ]);
      });
      counts.moved++;
      if (original.capture_id) captureIdsToResync.add(original.capture_id);
      await moveSidecar(current, dest);
      // Its copies on other drives follow, once this run is done (the queue waits for it).
      await followCopies(pool, [original.id]);
      // Tidying the now-empty old folder is cosmetic, not part of the move.
      try {
        const stop = found.root ?? found.mountPath;
        if (stop) await removeEmptyDirsUpward(oldFolder, stop);
      } catch (err) {
        log.warn(`[reorganize] Couldn't clean up ${oldFolder}: ${(err as Error).message}`);
      }
    } catch (err) {
      counts.failed++;
      counts.lastError = `${path.basename(current)}: ${describeError(err)}`;
      log.warn({ err, ref: current, dest }, "[reorganize] Couldn't move an original");
      // Every later copy to that drive would fail the same way.
      if (err instanceof DiskFullError) {
        bump();
        break;
      }
    }
    bump();
  }

  // Best-effort: a stale embedded label or XMP sidecar is recoverable (the next reassignment or
  // reorganize pass fixes it) and shouldn't fail the whole job. Failures are logged there.
  ctx.update({ phase: "updating_metadata", currentItem: null });
  for (const captureId of only?.captureIds ?? captureIdsToResync)
    await syncCaptureXmpSidecarsLogged(userId, captureId, only?.sync);
  // The records kept beside the photos name them by path, so they follow the moves.
  if (captureIdsToResync.size > 0) {
    // Loaded here: the album modules import this one.
    const { syncAlbumIndexForCaptures } = await import("../albums/albumIndex.js");
    const { scheduleTripRecordsSave } = await import("../lib/libraryRecords.js");
    // Only photos in an album have an album record to follow them.
    const inAlbums = await pool.query<{ capture_id: string }>(
      `SELECT DISTINCT capture_id FROM album_captures WHERE capture_id = ANY($1::uuid[])`,
      [[...captureIdsToResync]],
    );
    await syncAlbumIndexForCaptures(inAlbums.rows.map((r) => r.capture_id)).catch((err: unknown) =>
      log.warn({ err }, "[reorganize] Couldn't update album records"),
    );
    scheduleTripRecordsSave(userId);
  }

  return {
    moved: counts.moved,
    skipped: counts.skipped,
    failed: counts.failed,
    waiting: counts.waiting,
    lastError: counts.lastError,
    total,
  };
}

// With place folders in the layout, a photo whose place changed (a new region, a renamed, merged or
// removed place name) moves to its new folder through runReorganize, limited to those photos.
// Changes queue up and run one after another, so two never move the same file at once.
export const refileJob = createJob<ReorganizeResult, ReorganizeCounts>("refile-originals", REORGANIZE_IDLE_COUNTS);
const refileQueue: Array<{ userId: string; only: ReorganizeOnly }> = [];

export function refileCaptures(userId: string, only: ReorganizeOnly): void {
  if (only.captureIds.length === 0) return;
  refileQueue.push({ userId, only });
  startRefiling();
}

function startRefiling(): void {
  if (refileQueue.length === 0) return;
  const started = refileJob.start(
    async (ctx) => {
      let total = 0;
      for (let next = refileQueue.shift(); next; next = refileQueue.shift()) {
        total += (await runReorganize(ctx, next.userId, refileJob.status, next.only)).total;
      }
      const { moved, skipped, failed, waiting, lastError } = refileJob.status;
      return { moved, skipped, failed, waiting, lastError, total };
    },
    { phase: "preparing" },
  );
  // Running already: picked up by that run, or by the next one if it was just finishing.
  if (!started) void refileJob.settled().then(startRefiling);
}

/** After these captures' place changed: their files move to the matching folders when the user
 *  has trip or place folders (and get their metadata rewritten there), else only the metadata is
 *  rewritten, a few at a time in the background. True when files are being moved. */
export async function followPlaceChange(
  userId: string,
  captureIds: string[],
  sync: ReorganizeOnly["sync"],
): Promise<boolean> {
  if (captureIds.length === 0) return false;
  const placeLevel = (l: string) =>
    PLACE_FOLDER_LEVELS.has(l as FolderLevel) ||
    l.startsWith("dateLabel:") ||
    (l.startsWith("name:") && /\{(trip|event|trip or place|place|country|province)\}/.test(l));
  const rules = (await Promise.all((await userModes(userId)).map((m) => getUserFileSettings(userId, m)))).flatMap((s) =>
    Object.values(s.rules),
  );
  if (rules.some((r) => r && [...r.layout, ...(r.branches ?? []).flatMap((b) => b.levels)].some(placeLevel))) {
    refileCaptures(userId, { captureIds, sync });
    return true;
  }
  const limit = createLimiter(4);
  for (const id of captureIds) void limit(() => syncCaptureXmpSidecarsLogged(userId, id, sync));
  return false;
}

export interface ReorganizePreviewMove {
  kind: FilingKind;
  /** The drive or folder the files go to; null for the library. */
  to: string | null;
  count: number;
  /** That drive isn't connected: the files wait for it. */
  waiting: boolean;
}

/** Whether a JPEG is the camera's own, from the stored answer or else its tags, read once and
 *  stored (lazily, for files imported before Lifer kept it). Unreadable tags go by the name alone
 *  and aren't stored, so a later read can still tell. */
async function cameraOriginal(o: { id: string; camera_original: boolean | null }, file: string): Promise<boolean> {
  if (o.camera_original != null) return o.camera_original;
  const tags = await readExifTags(file).catch(() => null);
  const value = classifyFile(file, (tags ?? {}) as Record<string, unknown>).role === "original";
  if (tags) await pool.query(`UPDATE originals SET camera_original = $1 WHERE id = $2`, [value, o.id]);
  return value;
}

/** The rule a managed original follows. Tags are only read when camera JPEGs have their own rule
 *  and this is a JPEG beside a RAW. */
async function reorganizeKindOf(
  settings: UserFileSettings,
  o: { id: string; kind: string; has_raw: boolean; camera_original: boolean | null; path: string },
): Promise<FilingKind> {
  const asks = !!settings.rules.cameraJpeg && o.kind === "jpeg" && o.has_raw;
  return reorganizeKind({ kind: o.kind, hasRaw: asks, cameraOriginal: asks && (await cameraOriginal(o, o.path)) });
}

/** What Reorganize would move to another drive or folder, per kind and destination ("2,140 RAWs
 *  to External SSD"), by the same decision a run makes (planReorganize). Refiling under the same
 *  root isn't counted, nor files a run skips (no species, a drive that isn't connected, held). */
export async function reorganizePreview(userId: string, mode?: Mode): Promise<ReorganizePreviewMove[]> {
  const settingsFor = settingsPerMode(userId);
  const rows = (
    await pool.query<{
      id: string;
      kind: string;
      ref: string;
      volume_id: string | null;
      volume_relative_path: string | null;
      camera_original: boolean | null;
      has_raw: boolean;
      trip_destination: string | null;
      domain: Mode;
    }>(
      `SELECT o.id, o.kind, o.ref, o.volume_id, o.volume_relative_path, o.camera_original,
              EXISTS (SELECT 1 FROM originals r WHERE r.capture_id = o.capture_id AND r.kind = 'raw') AS has_raw,
              ${tripFolderSql("t", "c.domain")} AS trip_destination, COALESCE(c.domain, 'wildlife') AS domain
         FROM originals o
         LEFT JOIN captures_all c ON c.id = o.capture_id AND c.deleted_at IS NULL
         LEFT JOIN trips t ON t.id = c.trip_id
         LEFT JOIN species s1 ON s1.id = c.species_id
         LEFT JOIN species s2 ON s2.id = o.species_id
        WHERE o.managed AND o.user_id = $1
          AND (COALESCE(c.domain, 'wildlife') <> 'wildlife' OR COALESCE(s1.scientific_name, s2.scientific_name) IS NOT NULL)
          AND ($2::text IS NULL OR COALESCE(c.domain, 'wildlife') = $2)`,
      [userId, mode ?? null],
    )
  ).rows;
  const mounts = new Map<string, string | null>();
  for (const id of new Set(rows.map((r) => r.volume_id).filter((v): v is string => !!v)))
    mounts.set(id, (await resolveChosenVolumeDestination(userId, id))?.mountPath ?? null);
  const limit = createLimiter(8);
  const groups = new Map<
    string,
    { domain: Mode; kind: FilingKind; volumeId: string | null; root: FileRoot | null; count: number }
  >();
  await Promise.all(
    rows.map((r) =>
      limit(async () => {
        const mount = r.volume_id ? mounts.get(r.volume_id) : null;
        if (r.volume_id && (!mount || r.volume_relative_path == null)) return;
        const file = mount ? `${mount}${r.volume_relative_path}` : r.ref;
        if (isHeld(file)) return;
        const settings = await settingsFor(r.domain);
        const tripDirs = r.trip_destination ? [r.trip_destination] : [];
        const root = rootOf(file, fileRoots(settings, r.volume_id, mount ?? null, tripDirs));
        const kind = await reorganizeKindOf(settings, { ...r, path: file });
        const key = `${r.domain}:${kind}:${r.volume_id}:${root?.dir}:${root?.trip}`;
        const g = groups.get(key) ?? { domain: r.domain, kind, volumeId: r.volume_id, root, count: 0 };
        g.count++;
        groups.set(key, g);
      }),
    ),
  );
  const labels = new Map(
    (
      await pool.query<{ id: string; label: string }>(
        `SELECT id, label FROM storage_volumes WHERE user_id = $1 OR kind = 'root'`,
        [userId],
      )
    ).rows.map((r) => [r.id, r.label]),
  );
  const out = new Map<string, ReorganizePreviewMove>();
  for (const g of groups.values()) {
    const plan = await planReorganize(userId, await settingsFor(g.domain), { ...g, bytes: 0 });
    if (!plan.moves || !plan.target) continue;
    const { target, waiting } = plan;
    const toId = waiting ? target.transfers[0]?.volumeId : (target.volume?.volumeId ?? null);
    const to = toId
      ? (labels.get(toId) ?? "")
      : waiting
        ? path.basename(target.transfers[0]?.folder ?? "")
        : target.base === ORIGINALS_DIR
          ? null
          : path.basename(target.base);
    const key = `${g.kind}:${to}:${waiting}`;
    out.set(key, { kind: g.kind, to, waiting, count: (out.get(key)?.count ?? 0) + g.count });
  }
  return [...out.values()].sort((a, b) => b.count - a.count);
}
