// Helpers shared by the upload endpoints (inspect.ts, raw.ts, photo.ts, video.ts).
import { randomUUID } from "node:crypto";
import { rmSync, existsSync } from "node:fs";
import { link, unlink } from "node:fs/promises";
import path from "node:path";
import { pool } from "@lifer/core/db.js";
import { APP_DATA_DIR, ORIGINALS_DIR } from "@lifer/core/config.js";
import { ensureDir, moveToFolder } from "@lifer/core/lib/safeFs.js";
import { uploadTempDir } from "../lib/uploadWorkDir.js";
import { createLimiter } from "@lifer/core/lib/concurrency.js";
import { removeEmptyDirsUpward } from "../lib/fsCleanup.js";
import { copyOriginal, removeOriginal } from "../lib/originalsWrite.js";
import {
  photoVectors,
  storeCaptureEmbedding,
  storeIdCaptureEmbedding,
  type PhotoVectorKind,
} from "@lifer/core/species/embeddings.js";
import { idModel } from "@lifer/core/species/idModel.js";
import { storeCaptureScene } from "@lifer/core/species/sceneModel.js";
import type { ImageSource } from "@lifer/core/species/inference.js";
import { captureShowing, storeSubjectCount } from "../species/detectAndCrop.js";
import { storeCaptureFrame } from "../species/frames.js";
import type { CaptureTime } from "./exif.js";
import { stripForbiddenNameChars } from "./speciesFolderName.js";
import { filingFolder, LOCAL_HOLD_DIR, type FilingSubject, type PendingTransfer } from "./managedFolders.js";
import { libraryUnplugged } from "@lifer/core/lib/libraryFolder.js";
import { keepsOriginalName } from "@lifer/shared";
import { log } from "@lifer/core/lib/log.js";
import { getFileNameTemplate } from "../settings/metadataSettings.js";
import { preserveFileName } from "./exif.js";
import { templatedFileName, templateValues, type PhotoFacts } from "./templateVars.js";

export type ChosenVolume = { baseDir: string; mountPath: string; volumeId: string };

// Upload file names keep trailing dots (unlike folder names): RAW/JPEG pairing compares stems
// with the names already stored, which were cleaned this way.
export const sanitizeUploadName = stripForbiddenNameChars;

// An upload transaction locks the species row until COMMIT, so these make Postgres end a stalled
// one rather than block every later upload for that species.
export const UPLOAD_TX_TIMEOUTS = `SET LOCAL idle_in_transaction_session_timeout = '2min'; SET LOCAL lock_timeout = '2min'`;

// On the library's drive (lib/uploadWorkDir.ts), so filing an upload is a rename.
export const uploadTmpDir = uploadTempDir;

/** A scratch path in the upload temp folder, keeping a sanitized extension so exiftool and sharp
 *  see the right type. */
export async function uploadTempPath(nameForExtension: string | null, fallbackExtension = ".upload"): Promise<string> {
  const dir = uploadTmpDir();
  await ensureDir(dir);
  const ext = nameForExtension ? path.extname(nameForExtension).toLowerCase() : "";
  return path.join(dir, `${randomUUID()}${/^\.[a-z0-9]{1,8}$/.test(ext) ? ext : fallbackExtension}`);
}

const MAX_NAME_ATTEMPTS = 1000;

function candidateName(filename: string, attempt: number): string {
  if (attempt === 1) return filename;
  const ext = path.extname(filename);
  return `${path.basename(filename, ext)}-${attempt}${ext}`;
}

/** Files `source` into `dir` under a free name ("-2", "-3"... like writeNewFile) and returns the
 *  path used. A hard link then unlink never overwrites a file that appeared meanwhile, and is a
 *  rename in effect; on another drive (or a filesystem without links) it makes a verified copy. */
export async function moveIntoLibrary(source: string, dir: string, filename: string): Promise<string> {
  await ensureDir(dir);
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
    const candidate = path.join(dir, candidateName(filename, attempt));
    let linked = false;
    try {
      await link(source, candidate);
      linked = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
      // Another drive, or a filesystem without hard links (Windows reports exFAT's as EISDIR):
      // a verified copy instead, as linkOrCopyOriginal does.
    }
    if (linked) {
      // The file is in the library now. A source an antivirus scan briefly holds stays behind in
      // the work folder rather than the import failing or trying another name.
      await unlink(source).catch((err) => log.warn({ err, source }, "Couldn't remove an imported file's upload copy"));
      return candidate;
    }
    try {
      await copyOriginal(source, candidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw err;
    }
    // As above: the copy is in the library, so a source that won't go stays behind.
    await removeOriginal(source).catch((err) =>
      log.warn({ err, source }, "Couldn't remove an imported file's upload copy"),
    );
    return candidate;
  }
  throw new Error(`Couldn't find a free file name for ${filename} in ${dir}`);
}

/** The browser-supplied filename (sanitized) when there is one, else a date-based name. The date
 *  is the camera's own wall-clock day, so it agrees with the year folder in any server zone. */
export function originalFilename(uploadedName: string | null, time: CaptureTime | null, extension: string): string {
  if (uploadedName) {
    const base = sanitizeUploadName(path.basename(uploadedName, path.extname(uploadedName)));
    if (base) return `${base}${extension}`;
  }
  const datePart = time ? time.wallClock.slice(0, 10) : "undated";
  return `${datePart}-${randomUUID().slice(0, 8)}${extension}`;
}

/** moveIntoLibrary under the name the user's file name template gives it (originalFilename when
 *  files keep the camera's name). `companionOf` is a file of the same photo already filed (its
 *  JPEG, for a RAW): this one takes its name, so the pair still sort and match together. A renamed
 *  file records its camera name in its metadata, for {original}. */
export async function moveIntoLibraryNamed(
  userId: string,
  source: string,
  dir: string,
  photo: { facts: Omit<PhotoFacts, "original">; uploadedName: string | null; time: CaptureTime | null },
  extension: string,
  companionOf?: string | null,
): Promise<string> {
  const template = await getFileNameTemplate(userId);
  const original = photo.uploadedName
    ? sanitizeUploadName(path.basename(photo.uploadedName, path.extname(photo.uploadedName)))
    : null;
  let name: string | null = null;
  if (!keepsOriginalName(template)) {
    name = companionOf
      ? `${path.basename(companionOf, path.extname(companionOf))}${extension}`
      : await templatedFileName(template, dir, await templateValues({ ...photo.facts, original }), extension);
  }
  const dest = await moveIntoLibrary(source, dir, name ?? originalFilename(photo.uploadedName, photo.time, extension));
  if (name && photo.uploadedName)
    void preserveFileName(dest, path.basename(photo.uploadedName)).catch((err: unknown) =>
      log.warn({ ref: dest, err: err instanceof Error ? err.message : err }, "Couldn't record a file's camera name"),
    );
  return dest;
}

// Vectors for a just-imported photo are computed after the response, a few at a time. Waiting
// jobs hold a file path rather than bytes where they can, so a big import stays out of memory.
const COMMIT_VECTOR_CONCURRENCY = 2;
const commitVectorLimit = createLimiter(COMMIT_VECTOR_CONCURRENCY);
// Photos with no file to read (a RAW's embedded preview) wait holding their bytes: capped.
const MAX_BUFFERED_COMMIT_BYTES = 256 * 1024 * 1024;
let bufferedCommitBytes = 0;

/** `onDone` runs once the job is over either way, e.g. to remove a working copy it read. The
 *  scene is stored only with the photo it describes (`photoId`). `wildlife`: only a Wildlife
 *  photo gets the species-ID vector and the animal count. */
export function queueCaptureVectors(
  captureId: string,
  photoId: string | null,
  image: ImageSource,
  key: string,
  onError: (err: unknown) => void,
  onDone?: () => void,
  wildlife = true,
): void {
  const heldBytes = "path" in image ? 0 : image.byteLength;
  if (heldBytes > 0 && bufferedCommitBytes + heldBytes > MAX_BUFFERED_COMMIT_BYTES) {
    // Left for the next backfill (server start or model download), like a failed computation.
    onError(new Error("Too many imported photos are waiting for species recognition"));
    onDone?.();
    return;
  }
  bufferedCommitBytes += heldBytes;
  commitVectorLimit(async () => {
    try {
      const kinds: PhotoVectorKind[] = wildlife && idModel.isDownloaded() ? ["clip", "id-crop"] : ["clip"];
      // Both in one job (one read and decode); storeIdCaptureEmbedding then reuses the second.
      // The animal count comes from the same job's detection pass.
      const { vectors, presence } = photoVectors(image, { kinds, key, presence: wildlife, priority: "commit" });
      if (wildlife) {
        const count = await presence;
        const countedAs = photoId ? await captureShowing(photoId) : captureId;
        if (countedAs) await storeSubjectCount(countedAs, count);
      }
      const clip = await vectors.clip;
      const shownAs = photoId ? await captureShowing(photoId) : captureId;
      if (!shownAs) return;
      await storeCaptureEmbedding(pool, shownAs, clip);
      if (wildlife) await storeIdCaptureEmbedding(pool, shownAs, image, { key, priority: "commit" });
      if (photoId) await storeCaptureScene(pool, shownAs, photoId, image, { priority: "commit" });
      // Reuses the detection above by content hash; the background vector is one more CLIP pass.
      if (photoId) await storeCaptureFrame(shownAs, photoId, image, { key, priority: "commit" });
    } finally {
      bufferedCommitBytes -= heldBytes;
    }
  })
    .catch(onError)
    .finally(() => onDone?.());
}

/** Reimport's "organize": files a recovered original into its mode's RAW or Adjusted folder in
 *  the main library (ORIGINALS_DIR), wherever it was found. A file Lifer doesn't manage
 *  (managed=false) is never moved. Returns the new path (the old one when nothing moved) and the
 *  move owed to the library when its drive is unplugged and the file waits on this computer. A
 *  species change moves a file within its own folder instead (managedFolders.ts). */
export async function fileIntoMainLibrary(
  currentRef: string,
  managed: boolean,
  userId: string,
  subject: FilingSubject,
  kind: "raw" | "jpeg",
  takenAt: Date | null,
  /** The file's own wall-clock capture time when known (see originalsFolder). */
  takenAtWallClock: string | null = null,
): Promise<{ ref: string; transfers: PendingTransfer[] }> {
  if (!managed || !existsSync(currentRef)) return { ref: currentRef, transfers: [] };
  // As filingTarget holds a new file: on this computer, moved in by the filing queue once it's back.
  const filingKind = kind === "raw" ? "raw" : "edit";
  const held = libraryUnplugged();
  const transfers: PendingTransfer[] = held
    ? [{ action: "move", volumeId: null, folder: ORIGINALS_DIR, kind: filingKind }]
    : [];
  const folder = await filingFolder(userId, subject, held ? path.join(LOCAL_HOLD_DIR, filingKind) : ORIGINALS_DIR, {
    subfolder: kind === "raw" ? "RAW" : "Adjusted",
    takenAt,
    wallClock: takenAtWallClock,
    allowLocation: false,
    tripFolder: false,
  });
  const sourceDir = path.dirname(currentRef);
  // Already filed in the right folder: moving it would only rename it to "-2".
  if (path.resolve(sourceDir) === path.resolve(folder)) return { ref: currentRef, transfers: [] };
  const dest = await moveToFolder(currentRef, folder);
  // Removes the emptied RAW/Adjusted folder and then the species folder, never the shared
  // taxon, year and location folders above them. Best effort.
  await removeEmptyDirsUpward(sourceDir, path.dirname(path.dirname(sourceDir))).catch(() => {});
  return { ref: dest, transfers };
}

// Every file generateDerivatives can write for a photo, so a failed import removes a partial set.
export function derivativeFiles(photoId: string): string[] {
  return ["display", "thumb", "medium"].map((dir) => path.join(APP_DATA_DIR, dir, `${photoId}.webp`));
}

export function removeFiles(files: string[]): void {
  for (const f of files) rmSync(f, { force: true });
}
