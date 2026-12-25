// Rebuilds captures, photos, user_species and originals from a photo tree on disk that has no
// database rows (a fresh install, or a library from another tool). Trips have their own recovery
// (tripIndex.ts).
// Species can come from embedded metadata, an XMP sidecar, or file and folder names, pooled into
// one candidate set; the folder name also breaks ties. Matching is by scientific name (ids differ
// between installs), and a name shared by several species is flagged, not guessed.
import { existsSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pool, withTransaction } from "@lifer/core/db.js";
import { queueTransfers } from "../uploads/filingQueue.js";
import { isHeld, subjectOf } from "../uploads/managedFolders.js";
import { isAppStaging } from "./appStaging.js";
import { log } from "@lifer/core/lib/log.js";
import { APP_DATA_DIR, ORIGINALS_DIR } from "@lifer/core/config.js";
import { libraryUnplugged } from "@lifer/core/lib/libraryFolder.js";
import { isWithinResolved } from "@lifer/core/lib/pathContainment.js";
import { ensureDefaultCardCropLater } from "../collection/defaultCardCrop.js";
import { generateDerivatives } from "@lifer/core/uploads/image.js";
import {
  captureTimeFromTags,
  computeExifFingerprint,
  extractEmbeddedPreview,
  extractExif,
  extractKeywordsWithSidecar,
  extractLiferTagsWithSidecar,
  readFaceRegionsWithSidecar,
  extractLocationLabel,
  readExifTagsWithSidecarGps,
  type ExifTags,
} from "../uploads/exif.js";
import { computeContentHash } from "../uploads/fileFingerprint.js";
import { resolveSpeciesFolderName } from "../uploads/speciesFolderName.js";
import {
  ACCEPTED_PHOTO_EXTENSIONS,
  isRawFile,
  sniffPhotoFormat,
  VENDOR_RAW_EXTENSIONS,
} from "@lifer/core/uploads/formats.js";
import { uploadWorkDir } from "../lib/uploadWorkDir.js";
import {
  matchSpeciesByKeywords,
  groupByScientificName,
  type KeywordMatchedSpecies,
} from "../species/matchByKeywords.js";
import { matchSpeciesFromPath } from "../species/matchByFilename.js";
import { derivativeFiles, fileIntoMainLibrary, removeFiles } from "../uploads/common.js";
import { insertCapture, insertOriginal } from "../uploads/captureRows.js";
import { previewDerivatives } from "../uploads/raw.js";
import { proposeIdentificationForFile } from "../captures/identification.js";
import { FILE_SOURCE, applyFaceNames } from "../captures/tagSources.js";
import { recoverAlbumMembership } from "../albums/albumIndex.js";
import {
  resolveOriginalPath,
  resolveOriginalPaths,
  tagWithRegisteredVolume,
  type VolumeTag,
} from "../storageVolumes/resolve.js";
import { markCollected } from "../lib/userSpecies.js";
import type { CullMarksOption, Mode, VehicleKind } from "@lifer/shared";
import { importModeFor } from "../lib/modes.js";
import { cullDecision, readPairCullMarks } from "../uploads/cullMarks.js";
import { matchingSourceRaw } from "../trips/import.js";
import { walkFiles } from "./walkFiles.js";
import { readdir, readFile, realpath } from "node:fs/promises";
import { stemOf } from "../trips/rawLink.js";
import { moveToFolder } from "@lifer/core/lib/safeFs.js";
import { computeEmbedding } from "@lifer/core/species/embeddings.js";
import { isTextModelDownloaded } from "@lifer/core/species/textEmbedding.js";
import { checkSubject } from "../species/wildlifeCheck.js";
import { suggestForNewVehicle, vehicleLook, type VehicleLook } from "../vehicles/importing.js";
import { readVehicleKind } from "../vehicles/picture.js";
import { prepareWorkingImage } from "../uploads/workingImage.js";

const PHOTO_EXTENSIONS = new Set(ACCEPTED_PHOTO_EXTENSIONS);

export interface LibraryFiles {
  /** Edited photos (JPEG, PNG, WebP, TIFF, HEIC, AVIF, JPEG 2000, JPEG XL), each recovered as its own capture. */
  jpegs: string[];
  raws: string[];
}

const stemPath = (file: string) => path.join(path.dirname(file), stemOf(path.basename(file)));

// Just the chosen files and their same-stem pairs beside them (a RAW and its JPEG), not their folders.
async function* filesBeside(only: string[]): AsyncGenerator<{ absolutePath: string; name: string }> {
  const wanted = new Set(only.map(stemPath));
  for (const dir of new Set(only.map((f) => path.dirname(f))))
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const absolutePath = path.join(dir, entry.name);
      if (!entry.isDirectory() && !entry.name.startsWith(".") && wanted.has(stemPath(absolutePath)))
        yield { absolutePath, name: entry.name };
    }
}

// Depth-agnostic walk: files are bucketed by type, so any folder layout works. `only` lists the
// files to read instead of walking the whole folder.
export async function listManagedFiles(
  originalsDir: string,
  found?: (count: number) => Promise<void> | void,
  only: string[] | null = null,
  /** Folders ignored in Review (ignoredFolderTest): never read, so their files aren't even hashed. */
  ignored: (dir: string) => boolean = () => false,
): Promise<LibraryFiles> {
  const jpegs: string[] = [];
  const raws: string[] = [];
  if (ignored(originalsDir)) return { jpegs, raws };
  // Upload scratch files and app data (WebP derivatives) are never library photos.
  const skipDirs = new Set([path.resolve(uploadWorkDir()), path.resolve(APP_DATA_DIR)]);
  const files = only
    ? filesBeside(only.filter((f) => !ignored(path.dirname(f))))
    : walkFiles(originalsDir, (dir) => skipDirs.has(path.resolve(dir)) || ignored(dir));
  for await (const { absolutePath, name } of files) {
    const ext = path.extname(name).toLowerCase();
    if (!PHOTO_EXTENSIONS.has(ext) && !VENDOR_RAW_EXTENSIONS.has(ext)) continue;
    // A TIFF is a RAW only when it holds sensor data; an edited TIFF is a photo.
    if (await isRawFile(absolutePath)) raws.push(absolutePath);
    else jpegs.push(absolutePath);
    await found?.(jpegs.length + raws.length);
  }
  return { jpegs, raws };
}

interface SpeciesRow {
  id: string;
  scientific_name: string;
  common_name: string | null;
  taxon_class: string | null;
  family: string | null;
}

export type JpegOutcome =
  /** photoId is null for a RAW with no readable embedded preview. */
  /** scientificName is null for a photo outside Wildlife (mode). */
  | {
      status: "recovered";
      captureId: string;
      photoId: string | null;
      scientificName: string | null;
      mode: Mode;
      hidden?: boolean;
    }
  /** captureId: the capture the known file belongs to, if any. */
  | { status: "already-known"; captureId?: string | null }
  /** Already imported in place from this folder, and now moved into the library (consolidate). */
  | { status: "moved"; captureId?: string | null }
  | { status: "relinked"; captureId?: string | null }
  | { status: "ignored" }
  /** Rejected in a culling app, and the reimport was set to skip those. */
  | { status: "rejected" }
  /** wildlifeChecked: the no-wildlife check ran (or was waived) and kept it, so it isn't run again. */
  | { status: "unrecognized"; candidates: string[]; contentHash: string; wildlifeChecked?: boolean }
  /** No wildlife in it (sure), or probably none: left out, never filed or listed for review. */
  | { status: "not-wildlife"; sure: boolean; looksLike: string | null; candidates: string[]; contentHash: string }
  | { status: "ambiguous"; scientificNames: string[]; candidates: string[]; contentHash: string };

// "Don't ask about this file again", keyed by content hash so it survives moves and renames.
async function isIgnoredLibraryFile(userId: string, contentHash: string): Promise<boolean> {
  const res = await pool.query(`SELECT 1 FROM ignored_library_files WHERE user_id = $1 AND content_hash = $2`, [
    userId,
    contentHash,
  ]);
  return res.rows.length > 0;
}

/** Whether a folder is one ignored in Review or inside one: by path, or by drive-relative path
 *  wherever that drive is mounted now. Compared as chooseFolder compares (any case, either
 *  separator). The user's rules are read once, for a whole scan. */
export async function ignoredFolderTest(
  userId: string,
  volume: VolumeContext | null,
): Promise<(dir: string) => boolean> {
  const rules = (
    await pool.query<{ path: string; volume_id: string | null; volume_relative_path: string | null }>(
      `SELECT path, volume_id, volume_relative_path FROM ignored_library_folders WHERE user_id = $1`,
      [userId],
    )
  ).rows;
  const remounted = await resolveOriginalPaths(rules.filter((r) => r.volume_id).map((r) => ({ ref: r.path, ...r })));
  const folders = [
    ...rules.map((r) => r.path),
    ...remounted.flatMap((o) => (o.path ? [o.path] : [])),
    ...(volume
      ? rules.flatMap((r) =>
          r.volume_id === volume.volumeId && r.volume_relative_path !== null
            ? [volume.mountPath + r.volume_relative_path]
            : [],
        )
      : []),
  ];
  // Each of a folder's own ancestors looked up, so the cost doesn't grow with the number of rules.
  const keys = new Set(folders.map(folderKey));
  return (dir) => {
    const k = folderKey(dir);
    for (let i = k.indexOf("/"); i !== -1; i = k.indexOf("/", i + 1)) if (keys.has(k.slice(0, i + 1))) return true;
    return false;
  };
}

/** A folder as Lightroom compares them: either separator, any case, a trailing slash. */
export const folderKey = (p: string) => p.replace(/\\/g, "/").replace(/\/?$/, "/").toLowerCase();

export async function ignoreLibraryFile(userId: string, contentHash: string): Promise<void> {
  await pool.query(
    `INSERT INTO ignored_library_files (user_id, content_hash) VALUES ($1, $2)
     ON CONFLICT (user_id, content_hash) DO NOTHING`,
    [userId, contentHash],
  );
}

/** Where a reimport walk is pointed and, for a registered external drive, how to tag
 *  recovered originals with it. Resolved once per run by library/routes.ts. */
export interface VolumeContext {
  volumeId: string;
  baseDir: string;
  mountPath: string;
}

// Where a recovered original's row points. Organized files were just moved into the main
// library, so they're untagged. A folder picked from someone else's layout (foreign) keeps its
// files in place, so they get tagged against whatever registered drive or declared root holds
// them, the same as a link-mode upload, and read as "not connected" if it goes away.
export async function recoveredVolumeTag(
  userId: string,
  absolutePath: string,
  volumeContext: VolumeContext | null,
  organize: boolean,
  foreign: boolean,
): Promise<VolumeTag> {
  if (organize) return { volumeId: null, volumeRelativePath: null };
  if (volumeContext)
    return { volumeId: volumeContext.volumeId, volumeRelativePath: absolutePath.slice(volumeContext.mountPath.length) };
  if (foreign) return tagWithRegisteredVolume(userId, absolutePath);
  return { volumeId: null, volumeRelativePath: null };
}

/** An import that moves files in (organize) also moves the ones an earlier import of the same
 *  folder left in place: consolidating a library imported in place is the same import again
 *  with "move into my library". Only a file left in place, at this exact path. */
/** Puts a file moved into the library back where it was found, when its import doesn't commit,
 *  so it's never stranded there with no record. The old folder comes back if it was pruned. */
async function moveBack(moved: string, original: string): Promise<void> {
  if (path.resolve(moved) === path.resolve(original)) return;
  await moveToFolder(moved, path.dirname(original), path.basename(original)).catch((err: unknown) =>
    log.warn({ err, file: moved, from: original }, "Couldn't move a file back after its import failed"),
  );
}

async function moveInIfLeftInPlace(
  userId: string,
  originalId: string,
  absolutePath: string,
  kind: "jpeg" | "raw",
  /** Any copy of the original's bytes, not only the file it was left at. */
  anyCopy = false,
): Promise<boolean> {
  const res = await pool.query<{
    ref: string;
    managed: boolean;
    domain: Mode;
    species_id: string | null;
    capture_id: string | null;
    taken_at: Date | null;
  }>(
    `SELECT o.ref, o.managed, COALESCE(c.domain, 'wildlife') AS domain, COALESCE(c.species_id, o.species_id) AS species_id,
            o.capture_id, c.taken_at
       FROM originals o LEFT JOIN captures_all c ON c.id = o.capture_id WHERE o.id = $1`,
    [originalId],
  );
  const row = res.rows[0];
  const subject = row && subjectOf(row.domain, row.species_id, row.capture_id);
  if (!subject) return false;
  if (!anyCopy && (row.managed || path.resolve(row.ref) !== path.resolve(absolutePath))) return false;
  const { ref: dest, transfers } = await fileIntoMainLibrary(absolutePath, true, userId, subject, kind, row.taken_at);
  try {
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE originals SET ref = $2, managed = true, volume_id = NULL, volume_relative_path = NULL WHERE id = $1`,
        [originalId, dest],
      );
      await queueTransfers(client, userId, originalId, transfers);
    });
  } catch (err) {
    await moveBack(dest, absolutePath);
    throw err;
  }
  return true;
}

// A file whose bytes are already known may still have a stale `ref` (a drive remounted under a
// new name). Repairs it in place. Returns true if a repair was made.
async function repairIfStale(
  userId: string,
  existing: { id: string; ref: string; volume_id: string | null; volume_relative_path: string | null },
  absolutePath: string,
  volumeContext: VolumeContext | null,
  kind: "jpeg" | "raw",
): Promise<boolean> {
  const wantVolumeId = volumeContext?.volumeId ?? null;
  if (existing.ref === absolutePath && existing.volume_id === wantVolumeId) return false;
  // With its drive unplugged, a library file is only out of reach.
  if (libraryUnplugged() && !existing.volume_id && isWithinResolved(ORIGINALS_DIR, existing.ref)) return false;
  // A duplicate copy never takes over a record whose file is still there (or on an unplugged
  // drive): later corrections and the Trash would then move or delete the copy.
  const current = await resolveOriginalPath(existing);
  if (!current.connected) return false;
  if (current.path && path.resolve(current.path) !== path.resolve(absolutePath) && existsSync(current.path))
    return false;
  // A record never points into staging or a holding folder: a staged copy is filed in first.
  if (isHeld(absolutePath)) return false;
  if (isAppStaging(absolutePath)) return moveInIfLeftInPlace(userId, existing.id, absolutePath, kind, true);
  const volumeRelativePath = volumeContext ? absolutePath.slice(volumeContext.mountPath.length) : null;
  await pool.query(
    `UPDATE originals SET ref = $1, volume_id = $2, volume_relative_path = $3, last_seen_at = now() WHERE id = $4`,
    [absolutePath, wantVolumeId, volumeRelativePath, existing.id],
  );
  return true;
}

/** The trip or event whose own folder is `dir` (as the folder matcher makes them). */
async function tripOfFolder(userId: string, dir: string): Promise<string | null> {
  const res = await pool.query<{ id: string }>(
    `SELECT id FROM trips WHERE user_id = $1 AND destination_folder = ANY($2) ORDER BY created_at LIMIT 1`,
    [userId, [dir, await realpath(dir).catch(() => dir)]],
  );
  return res.rows[0]?.id ?? null;
}

// Breaks a multi-name keyword match using the file's own folder name.
async function findRowMatchingFolder(
  userId: string,
  absolutePath: string,
  byName: Map<string, SpeciesRow[]>,
): Promise<SpeciesRow[] | null> {
  const parentFolder = path.basename(path.dirname(path.dirname(absolutePath)));
  for (const rows of byName.values()) {
    const folderName = await resolveSpeciesFolderName(userId, rows[0].id);
    if (folderName === parentFolder) return rows;
  }
  return null;
}

/** What a reimport does with photos a culling app rejected (uploads/cullMarks.ts), and the RAWs
 *  found in the same walk, so a reject on a photo's RAW twin counts for the photo too. */
export interface ReimportCullHandling {
  option: CullMarksOption;
  raws?: string[];
}

// `organize` moves an imported library into Lifer's species folders in the main library.
async function forcedSpecies(speciesId: string): Promise<KeywordMatchedSpecies[]> {
  const res = await pool.query(
    `SELECT id, scientific_name, common_name, taxon_class, family FROM species WHERE id = $1`,
    [speciesId],
  );
  return res.rows as KeywordMatchedSpecies[];
}

/** What an earlier walk or the person settled about this photo's subject (by content hash): left out,
 *  or checked and kept (status unrecognized), so the detector isn't run on it again. */
async function knownSubject(
  userId: string,
  contentHash: string,
): Promise<{ status: "not_wildlife" | "maybe_wildlife" | "unrecognized"; looks_like: string | null } | null> {
  const res = await pool.query(
    `SELECT status, looks_like FROM set_aside_files
      WHERE user_id = $1 AND content_hash = $2 AND (status IN ('not_wildlife', 'maybe_wildlife') OR wildlife_checked)
      ORDER BY wildlife_checked DESC LIMIT 1`,
    [userId, contentHash],
  );
  return res.rows[0] ?? null;
}

/** For a photo nothing names: the no-wildlife check (unless already done), then a suggestion from its
 *  region. One decode for both; the detector and vectors are remembered by the bytes. */
export async function lookAtUnnamedPhoto(
  userId: string,
  absolutePath: string,
  tags: ExifTags,
  check: boolean,
  /** A RAW's embedded preview, looked at in its place; null when the RAW has none. */
  preview?: Buffer | null,
  /** Vehicles on: what the text read. A photo the check leaves out, or one whose text names a make,
   *  is tried as one of its kinds from the same vector. */
  vehicles: VehicleLook | null = null,
): Promise<{
  vehicle?: { kind: VehicleKind; embedding: number[] };
  leftOut?: { status: "not-wildlife"; sure: boolean; looksLike: string | null };
  checked: boolean;
  filing: Awaited<ReturnType<typeof proposeIdentificationForFile>>;
}> {
  // Nothing to look at: it waits in the review list.
  if (preview === null) return { checked: false, filing: null };
  const gps = await extractExif(absolutePath, tags);
  // Without the text model the check can't run: the photo goes on as before, unchecked.
  check &&= isTextModelDownloaded();
  if (!check)
    return {
      checked: false,
      filing: await proposeIdentificationForFile(
        userId,
        absolutePath,
        gps.lat,
        gps.lon,
        gps.takenAt,
        preview ? { bytes: preview, subject: null } : null,
      ),
    };
  const format = preview ? null : await sniffPhotoFormat(absolutePath);
  const working = format ? await prepareWorkingImage(absolutePath, format) : null;
  try {
    const bytes = preview ?? (await readFile(working?.inferencePath ?? absolutePath));
    const embedding = await computeEmbedding(bytes).catch(() => null);
    const subject = embedding ? await checkSubject(bytes, embedding) : null;
    if (embedding && vehicles && (subject?.notWildlife || subject?.maybeNotWildlife || vehicles.matches.length > 0)) {
      const read = await readVehicleKind(embedding, vehicles.kinds);
      if (read) return { vehicle: { kind: read.kind, embedding }, checked: true, filing: null };
    }
    if (subject?.notWildlife)
      return {
        leftOut: { status: "not-wildlife", sure: true, looksLike: subject.notWildlife.looksLike },
        checked: true,
        filing: null,
      };
    // Uncertain: left out of review too, but listed apart so a distant bird isn't lost.
    if (subject?.maybeNotWildlife)
      return {
        leftOut: { status: "not-wildlife", sure: false, looksLike: subject.maybeNotWildlife.looksLike },
        checked: true,
        filing: null,
      };
    const filing = await proposeIdentificationForFile(userId, absolutePath, gps.lat, gps.lon, gps.takenAt, {
      bytes,
      subject,
    });
    return { checked: !!embedding, filing };
  } finally {
    await working?.release();
  }
}

// Files being imported, by content hash: two imports of the same bytes at once (parallel walk
// workers, a set-aside retry beside a rescan) would both miss the known check and add it twice.
const importing = new Map<string, Promise<unknown>>();
async function oneAtATime<T>(contentHash: string, run: () => Promise<T>): Promise<T> {
  const before = importing.get(contentHash) ?? Promise.resolve();
  const mine = before.then(run, run);
  const settled = mine.catch(() => {});
  importing.set(contentHash, settled);
  try {
    return await mine;
  } finally {
    if (importing.get(contentHash) === settled) importing.delete(contentHash);
  }
}

/** Recovers one photo as its own capture. A RAW comes here only when it has no edited copy to join
 *  (recoverRaw): its photo is then the camera's embedded preview. */
export async function recoverJpeg(
  userId: string,
  absolutePath: string,
  volumeContext: VolumeContext | null = null,
  organize = false,
  foreign = false,
  cull: ReimportCullHandling = { option: "ignore" },
  /** The species the user confirmed for an unmatched photo (the review list); skips matching. */
  forcedSpeciesId: string | null = null,
  /** Already read by recoverRaw for a lone RAW, so its file isn't hashed and read twice. */
  read: { contentHash: string; tags: ExifTags } | null = null,
  /** The mode the user chose for it ("Add as General photos"); skips matching. */
  forcedMode: Exclude<Mode, "wildlife"> | null = null,
): Promise<JpegOutcome> {
  const kind = (await isRawFile(absolutePath)) ? "raw" : "jpeg";
  const contentHash = read?.contentHash ?? (await computeContentHash(absolutePath));
  return oneAtATime(contentHash, () =>
    importJpeg(
      userId,
      absolutePath,
      volumeContext,
      organize,
      foreign,
      cull,
      forcedSpeciesId,
      read,
      kind,
      contentHash,
      forcedMode,
    ),
  );
}

async function importJpeg(
  userId: string,
  absolutePath: string,
  volumeContext: VolumeContext | null,
  organize: boolean,
  foreign: boolean,
  cull: ReimportCullHandling,
  forcedSpeciesId: string | null,
  read: { contentHash: string; tags: ExifTags } | null,
  kind: "raw" | "jpeg",
  contentHash: string,
  forcedMode: Exclude<Mode, "wildlife"> | null,
): Promise<JpegOutcome> {
  const known = await pool.query<{
    id: string;
    ref: string;
    volume_id: string | null;
    volume_relative_path: string | null;
    capture_id: string | null;
  }>(
    // Two originals can share bytes: the one at this very path first.
    `SELECT id, ref, volume_id, volume_relative_path, capture_id FROM originals WHERE content_hash = $1 AND user_id = $2
      ORDER BY (ref = $3) DESC LIMIT 1`,
    [contentHash, userId, absolutePath],
  );
  if (known.rows.length > 0) {
    const row = known.rows[0];
    const captureId = row.capture_id;
    if (organize && foreign && (await moveInIfLeftInPlace(userId, row.id, absolutePath, kind)))
      return { status: "moved", captureId };
    const repaired = await repairIfStale(userId, row, absolutePath, volumeContext, kind);
    return { status: repaired ? "relinked" : "already-known", captureId };
  }

  if (await isIgnoredLibraryFile(userId, contentHash)) return { status: "ignored" };

  // Before species matching, so a skipped reject isn't listed as unrecognized. Reading only: the
  // file stays where it is, whatever the mark says.
  const rawTwin = cull.raws?.length
    ? matchingSourceRaw(
        absolutePath,
        cull.raws.map((p) => ({ absolutePath: p, relativePath: p })),
      )
    : null;
  const marks = await readPairCullMarks(absolutePath, rawTwin?.absolutePath ?? null);
  const decision = cullDecision(marks, cull.option);
  if (decision === "skip") return { status: "rejected" };
  const hidden = decision === "hide";
  const preview = kind === "raw" ? await extractEmbeddedPreview(absolutePath) : undefined;

  const tags: ExifTags = read?.tags ?? (await readExifTagsWithSidecarGps(absolutePath));
  // Embedded tags, unioned with an XMP sidecar's tags when one exists.
  const candidates = await extractKeywordsWithSidecar(absolutePath, tags);
  const photoTags = await extractLiferTagsWithSidecar(absolutePath, tags);
  // Vehicles on: the folders and keywords, and the picture too when Wildlife is off.
  const look =
    forcedSpeciesId || (forcedMode && forcedMode !== "vehicles")
      ? null
      : await vehicleLook(userId, absolutePath, candidates, {
          image: preview === undefined ? { path: absolutePath } : (preview ?? undefined),
          key: contentHash,
        });
  // Unsure answering General means Wildlife is off: nothing a match could find would change it.
  let mode: Mode | null =
    forcedMode ?? (forcedSpeciesId ? null : await importModeFor(userId, { status: "unsure" }, look));
  const matching = !mode;
  const keywordMatches = forcedSpeciesId
    ? await forcedSpecies(forcedSpeciesId)
    : matching && candidates.length > 0
      ? await matchSpeciesByKeywords(pool, candidates)
      : [];

  // The file name is always tried too: it can corroborate the tags, or name a different species
  // and flag a real ambiguity.
  const filenameMatches = forcedSpeciesId || !matching ? [] : await matchSpeciesFromPath(pool, absolutePath);

  const matchedById = new Map<string, KeywordMatchedSpecies>();
  for (const row of [...keywordMatches, ...filenameMatches]) matchedById.set(row.id, row);
  let matchedRows = [...matchedById.values()];
  // Nothing in its name or tags: a confident match from its own region's checklist files it as
  // "suggested", for the user to confirm later; anything less waits in the unrecognized list.
  let filing: Awaited<ReturnType<typeof proposeIdentificationForFile>> = null;
  let wildlifeChecked = false;
  if (matching && matchedRows.length === 0 && !forcedSpeciesId) {
    // Checked before anything is suggested, as a single photo's import does: a family or landscape
    // shot is left out instead of filed as a species or listed for review.
    const known = await knownSubject(userId, contentHash);
    if (known && known.status !== "unrecognized")
      return {
        status: "not-wildlife",
        sure: known.status === "not_wildlife",
        looksLike: known.looks_like,
        candidates,
        contentHash,
      };
    const looked = await lookAtUnnamedPhoto(userId, absolutePath, tags, !known, preview, look);
    if (look && looked.vehicle) Object.assign(look, looked.vehicle);
    // Sure there's no wildlife, with General on: a General photo (one click from Wildlife). A
    // vehicle, with Vehicles on: a Vehicles photo.
    if (looked.leftOut || looked.vehicle) {
      mode = await importModeFor(userId, looked.leftOut ?? { status: "unsure" }, look);
      if (!mode && looked.leftOut) return { ...looked.leftOut, candidates, contentHash };
    }
    if (!mode) {
      wildlifeChecked = !!known || looked.checked;
      filing = looked.filing;
      if (filing) matchedRows = await forcedSpecies(filing.speciesId);
    }
  }
  let species: SpeciesRow | null = null;
  if (!mode) {
    if (matchedRows.length === 0) return { status: "unrecognized", candidates, contentHash, wildlifeChecked };

    const byName = groupByScientificName(matchedRows);

    let primaryRows: SpeciesRow[];
    if (byName.size === 1) {
      primaryRows = [...byName.values()][0];
    } else {
      const matched = await findRowMatchingFolder(userId, absolutePath, byName);
      if (!matched) return { status: "ambiguous", scientificNames: [...byName.keys()], candidates, contentHash };
      primaryRows = matched;
    }

    if (primaryRows.length > 1) {
      // One scientific_name on several species rows: flag it, never pick one.
      return { status: "ambiguous", scientificNames: [primaryRows[0].scientific_name], candidates, contentHash };
    }
    species = primaryRows[0];
    mode = "wildlife";
  }
  const subject = species
    ? ({ mode: "wildlife", speciesId: species.id } as const)
    : { mode: mode as Exclude<Mode, "wildlife"> };

  const exif = await extractExif(absolutePath, tags);
  // The content hash is already known: only the EXIF pair is computed here.
  const exifFingerprint = await computeExifFingerprint(absolutePath, tags);
  const fileSize = statSync(absolutePath).size;

  const { ref: finalPath, transfers } = organize
    ? await fileIntoMainLibrary(
        absolutePath,
        true,
        userId,
        subject,
        kind,
        exif.takenAt,
        // The camera's own year, so the folder doesn't depend on the server's zone.
        captureTimeFromTags(tags)?.wallClock ?? null,
      )
    : { ref: absolutePath, transfers: [] };

  // ref=finalPath: the file's own path for Lifer's tree, or the organized destination, which is
  // untagged. A foreign folder imported in place stays unmanaged (see recoveredVolumeTag).
  const tag = await recoveredVolumeTag(userId, absolutePath, volumeContext, organize, foreign);
  // Left in place outside Wildlife: it joins the trip or event whose own folder it's in.
  const tripId = !species && !organize ? await tripOfFolder(userId, path.dirname(absolutePath)) : null;

  // Derivatives are made before the transaction so sharp's decode never holds a pool connection,
  // and removed again if the recovery doesn't commit. From the path, never the whole file in
  // memory; HEIC, AVIF, JPEG 2000 and JPEG XL are decoded through a working JPEG.
  let photoId: string | null = randomUUID();
  let derivatives: Awaited<ReturnType<typeof generateDerivatives>> | null;
  try {
    derivatives =
      preview === undefined
        ? await generateDerivatives(finalPath, photoId)
        : preview && (await previewDerivatives(preview, photoId, absolutePath));
  } catch (err) {
    removeFiles(derivativeFiles(photoId));
    await moveBack(finalPath, absolutePath);
    throw err;
  }
  if (!derivatives) photoId = null;

  const client = await pool.connect();
  let captureId: string;
  try {
    await client.query("BEGIN");

    captureId = await insertCapture(client, {
      userId,
      speciesId: species?.id ?? null,
      mode,
      tripId,
      fingerprint: contentHash,
      exifFingerprint,
      exif,
      // The photo tags in the file or its sidecar (Lifer's, or an app's facet tags).
      tags: photoTags,
      // Its place name, from the file's IPTC Sublocation (Lifer's, or one typed in Lightroom).
      locationLabel: extractLocationLabel(tags),
      // Kept as the culling app left them, whatever the reimport did with them.
      cull: marks,
      ...(filing && {
        regionId: filing.regionId,
        identificationState: "suggested" as const,
        suggestionPercent: filing.matchPercent,
      }),
    });

    if (derivatives) {
      const { displayPath, thumbPath, width, height } = derivatives;
      await client.query(
        `INSERT INTO photos (id, capture_id, display_path, thumb_path, width, height) VALUES ($1,$2,$3,$4,$5,$6)`,
        [photoId, captureId, displayPath, thumbPath, width, height],
      );
      await client.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [photoId, captureId]);
    }

    // A hidden photo doesn't count as collected until it's unhidden (captures/hidden.ts).
    if (!hidden && species) await markCollected(client, userId, species.id, photoId, exif.localTakenAt ?? exif.takenAt);

    await insertOriginal(client, {
      userId,
      captureId,
      kind,
      ref: finalPath,
      // Lifer only owns files it wrote or moved into its own layout, never ones left in place
      // in someone else's folder (managed files can get renamed or moved by Lifer later).
      managed: !foreign || organize,
      contentHash,
      fileSize,
      exifFingerprint,
      transfers,
      ...tag,
    });

    if (hidden) await client.query(`UPDATE captures_all SET hidden_at = now() WHERE id = $1`, [captureId]);

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (photoId) removeFiles(derivativeFiles(photoId));
    await moveBack(finalPath, absolutePath);
    throw err;
  } finally {
    client.release();
  }

  // This photo may just have become the species' cover: frame the card on the animal.
  if (!hidden && species) ensureDefaultCardCropLater(userId, species.id);
  if (mode === "sports")
    await readFaceRegionsWithSidecar(absolutePath, tags)
      .then((faces) => (faces.length > 0 ? applyFaceNames(userId, captureId, FILE_SOURCE, faces) : undefined))
      // The message only: a database error's detail can carry a person's name.
      .catch((err: unknown) =>
        log.warn(
          { captureId, err: err instanceof Error ? err.message : "unknown" },
          "Couldn't read a photo's face regions",
        ),
      );
  if (mode === "vehicles" && look)
    await suggestForNewVehicle(captureId, look, { tags, keywords: candidates }).catch((err: unknown) =>
      log.warn({ err, captureId }, "Couldn't suggest what a vehicle photo shows"),
    );
  // Best-effort: a missing or unreadable manifest never fails the recovery.
  await recoverAlbumMembership(userId, finalPath, captureId).catch((err: unknown) =>
    log.warn(
      { captureId, err: err instanceof Error ? err.message : err },
      "Couldn't restore album membership from the recovery index",
    ),
  );
  return { status: "recovered", captureId, photoId, scientificName: species?.scientific_name ?? null, mode, hidden };
}

export type RawOutcome =
  | { status: "recovered"; captureId: string }
  | { status: "already-known"; captureId?: string | null }
  | { status: "moved"; captureId?: string | null }
  | { status: "relinked"; captureId?: string | null }
  /** What was read to try a match, handed to recoverJpeg when the RAW comes in on its own. */
  | { status: "unmatched"; contentHash: string; tags: ExifTags };

function sanitizeFilenameStem(name: string): string {
  return name.replace(/[/\\:*?"<>|]/g, "").trim();
}

// Matches a RAW to an already recovered JPEG capture by file stem and EXIF time (from this run or
// an earlier one). No fingerprint fallback: an unmatched RAW with no edited copy beside it comes in
// as its own photo (recoverJpeg).
export async function recoverRaw(
  userId: string,
  absolutePath: string,
  volumeContext: VolumeContext | null = null,
  organize = false,
  foreign = false,
): Promise<RawOutcome> {
  const contentHash = await computeContentHash(absolutePath);
  return oneAtATime(contentHash, () => importRaw(userId, absolutePath, volumeContext, organize, foreign, contentHash));
}

async function importRaw(
  userId: string,
  absolutePath: string,
  volumeContext: VolumeContext | null,
  organize: boolean,
  foreign: boolean,
  contentHash: string,
): Promise<RawOutcome> {
  const known = await pool.query<{
    id: string;
    ref: string;
    volume_id: string | null;
    volume_relative_path: string | null;
    capture_id: string | null;
  }>(
    // Two originals can share bytes: the one at this very path first.
    `SELECT id, ref, volume_id, volume_relative_path, capture_id FROM originals WHERE content_hash = $1 AND user_id = $2
      ORDER BY (ref = $3) DESC LIMIT 1`,
    [contentHash, userId, absolutePath],
  );
  if (known.rows.length > 0) {
    const row = known.rows[0];
    const captureId = row.capture_id;
    if (organize && foreign && (await moveInIfLeftInPlace(userId, row.id, absolutePath, "raw")))
      return { status: "moved", captureId };
    const repaired = await repairIfStale(userId, row, absolutePath, volumeContext, "raw");
    return { status: repaired ? "relinked" : "already-known", captureId };
  }

  // With the sidecar's GPS, as recoverJpeg reads it, so an unmatched RAW's tags can be reused.
  const tags = await readExifTagsWithSidecarGps(absolutePath);
  const unmatched = { status: "unmatched", contentHash, tags } as const;
  const exif = await extractExif(absolutePath, tags);

  const stem = sanitizeFilenameStem(path.basename(absolutePath, path.extname(absolutePath))).toLowerCase();
  if (!stem) return unmatched;

  // Any mode's photo: the RAW files by its mode.
  const candidates = await pool.query<{
    id: string;
    domain: Mode;
    species_id: string | null;
    taken_at: string | null;
    identification_state: string;
    jpeg_ref: string;
  }>(
    `SELECT c.id, c.domain, c.species_id, c.taken_at, c.identification_state, o.ref AS jpeg_ref
     FROM library_captures c
     JOIN originals o ON o.capture_id = c.id AND o.kind = 'jpeg'
     WHERE c.user_id = $1
       AND NOT EXISTS (SELECT 1 FROM originals ro WHERE ro.capture_id = c.id AND ro.kind = 'raw')
       AND lower(regexp_replace(regexp_replace(o.ref, '^.*[/\\\\]', ''), '(-[0-9]+)?\\.[^.]+$', '')) = $2`,
    [userId, stem],
  );
  // Its edited copy beside it first; the same stem on other cards (DSC_0001) is told apart by the time.
  // A reused card name in the same folder is still told apart by the time, when both have one.
  const sameTime = (c: { taken_at: string | null }) =>
    !!c.taken_at && !!exif.takenAt && Math.abs(new Date(c.taken_at).getTime() - exif.takenAt.getTime()) <= 1000;
  const beside = candidates.rows.filter(
    (c) => path.dirname(c.jpeg_ref) === path.dirname(absolutePath) && (!c.taken_at || !exif.takenAt || sameTime(c)),
  );
  const fits = candidates.rows.filter(sameTime);
  const match = beside.length === 1 ? beside[0] : fits.length === 1 ? fits[0] : null;
  const subject = match && subjectOf(match.domain, match.species_id, match.id);
  if (!match || !subject) return unmatched;

  // The RAW's folder names another species than the photo was filed under from its edited copy's
  // folder: one of the two is misfiled, so the user decides in Review. A species the user chose by
  // hand isn't the one its edited copy's path names, so it's left alone.
  if (subject.mode === "wildlife") {
    const rawNamed = new Set((await matchSpeciesFromPath(pool, absolutePath)).map((s) => s.id));
    if (rawNamed.size === 1 && !rawNamed.has(subject.speciesId)) {
      const jpegNamed = await matchSpeciesFromPath(pool, match.jpeg_ref);
      const filedByLifer =
        match.identification_state === "suggested" ||
        (jpegNamed.length > 0 && jpegNamed.every((s) => s.id === match.species_id));
      // Before the RAW joins, so a failed join is retried, and flagged again, on the next run.
      if (filedByLifer)
        await pool.query(
          // 50: two names for one photo, so it sorts with the least sure.
          `UPDATE captures_all SET identification_state = 'suggested', suggestion_percent = LEAST(COALESCE(suggestion_percent, 50), 50)
            WHERE id = $1`,
          [match.id],
        );
    }
  }

  const exifFingerprint = await computeExifFingerprint(absolutePath, tags);
  const fileSize = statSync(absolutePath).size;
  const { ref: finalPath, transfers } = organize
    ? await fileIntoMainLibrary(
        absolutePath,
        true,
        userId,
        subject,
        "raw",
        exif.takenAt,
        captureTimeFromTags(tags)?.wallClock ?? null,
      )
    : { ref: absolutePath, transfers: [] };
  try {
    const tag = await recoveredVolumeTag(userId, absolutePath, volumeContext, organize, foreign);
    // With its queued move, so a failure never leaves a row pointing at a file moved back.
    await withTransaction((client) =>
      insertOriginal(client, {
        userId,
        captureId: match.id,
        kind: "raw",
        ref: finalPath,
        managed: !foreign || organize,
        contentHash,
        fileSize,
        exifFingerprint,
        transfers,
        ...tag,
      }),
    );
  } catch (err) {
    await moveBack(finalPath, absolutePath);
    throw err;
  }
  return { status: "recovered", captureId: match.id };
}

// Recovered species missing reference data (photo, description): the input to pack
// recommendations.
export async function findMissingReferenceData(scientificNames: string[]): Promise<string[]> {
  if (scientificNames.length === 0) return [];
  const res = await pool.query<{ scientific_name: string }>(
    `SELECT scientific_name FROM species
     WHERE scientific_name = ANY($1)
       -- A pack's own photo and habitat text count: packs never fill the online-only columns,
       -- so checking just those flagged species a pack had already covered, and recommended
       -- packs that couldn't clear the warning.
       AND ((reference_photo IS NULL AND reference_display_path IS NULL) OR (description IS NULL AND habitat_description IS NULL))`,
    [scientificNames],
  );
  return res.rows.map((r) => r.scientific_name);
}
