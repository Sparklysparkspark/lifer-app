// RAW files: the dedicated "Choose RAW files" picker (POST /uploads/raw) and a RAW dropped into
// the main import (handleRawPrimaryUpload, called from photo.ts).
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { pool } from "@lifer/core/db.js";
import { requireAuth } from "../auth/session.js";
import { Ok, Uuid, replies, withSchemas } from "../lib/schema.js";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { Type } from "typebox";
import { moveToSystemTrash, removeOriginal } from "../lib/originalsWrite.js";
import { generateDerivatives } from "@lifer/core/uploads/image.js";
import {
  captureTimeFromTags,
  extractExif,
  computeExifFingerprint,
  readExifTags,
  extractEmbeddedPreview,
  type CaptureTime,
  type ExifFingerprint,
  type ExtractedExif,
} from "./exif.js";
import { syncCaptureXmpSidecars } from "./xmpSidecarSync.js";
import { isRawExtension, isRawFile } from "@lifer/core/uploads/formats.js";
import { filingFolder, filingTarget, speciesFolder, type FilingSubject } from "./managedFolders.js";
import { insertCapture, insertOriginal } from "./captureRows.js";
import { resolveChosenVolumeDestination, resolveOriginalPath } from "../storageVolumes/resolve.js";
import { ensureDir } from "@lifer/core/lib/safeFs.js";
import { moveFile, receiveToFile } from "../lib/stagedUploads.js";
import { ensureDefaultCardCropLater } from "../collection/defaultCardCrop.js";
import { createLimiter } from "@lifer/core/lib/concurrency.js";
import { log } from "@lifer/core/lib/log.js";
import { markCollected } from "../lib/userSpecies.js";
import { getUserFileSettings } from "../lib/userFileSettings.js";
import type { CullMarks } from "@lifer/shared";
import { NO_CULL_MARKS } from "./cullMarks.js";
import { contentHash } from "@lifer/core/species/inference.js";
import { findRawRelatedCaptures, type RawCaptureMatch } from "./rawMatching.js";
import { filingSubjectOf } from "./photo.js";
import { claimUploadById, isUploadSourceError, type ReceivedFile } from "./uploadSource.js";
import { copiesOf, queueCopyRemovals } from "./filingQueue.js";
import {
  UPLOAD_TX_TIMEOUTS,
  derivativeFiles,
  moveIntoLibrary,
  moveIntoLibraryNamed,
  originalFilename,
  queueCaptureVectors,
  removeFiles,
  uploadTmpDir,
  type ChosenVolume,
} from "./common.js";

// RAWs processed at once per /uploads/raw request (exiftool plus a large file copy each).
const RAW_PROCESS_CONCURRENCY = 2;

interface RawUploadOutcome {
  filename: string;
  linked: boolean;
  collision: boolean;
  captureId?: string;
  speciesCommonName?: string | null;
  speciesScientificName?: string | null;
  /** Filed straight into a species' RAW folder without matching a capture (allowUnmatchedFallback). */
  filed?: boolean;
  /** Already present (identical content) in that species' RAW folder, so not added again. */
  duplicate?: boolean;
  /** Set for a RAW sent as a resumable upload. */
  uploadId?: string;
  /** Why a resumable upload couldn't be used (expired, not yours, already importing). */
  error?: string;
}

/** Files a RAW beside the JPEG of the one capture it matched and links it to that capture: in
 *  the capture's trip folder when it has one, and its location folder when the user organizes by
 *  location. A failed insert moves the file back so no filed copy is left without a row. */
async function fileRawWithCapture(
  match: RawCaptureMatch,
  file: { path: string; sha256: string; size: number },
  rawFileName: string,
  userId: string,
  exif: ExtractedExif,
  time: CaptureTime | null,
  fingerprint: ExifFingerprint,
  chosenVolume: ChosenVolume | null,
): Promise<string> {
  const settings = await getUserFileSettings(userId, match.domain);
  const target = await filingTarget(
    userId,
    "raw",
    { tripBaseDir: match.trip_folder, chosenVolume, bytes: file.size },
    settings,
  );
  const subject = filingSubjectOf(match.domain, match.species_id, match.id);
  const folder = await filingFolder(
    userId,
    subject,
    target.base,
    {
      subfolder: "RAW",
      takenAt: exif.takenAt,
      wallClock: time?.wallClock,
      locationLabel: match.location_label,
      regionId: match.region_id,
      tripId: match.trip_id,
      allowLocation: !match.trip_folder,
    },
    settings,
  );
  // Named after the capture's own file when the user names files by template.
  const companion = await pool.query<{ ref: string }>(
    `SELECT ref FROM originals WHERE capture_id = $1 AND kind <> 'raw' AND managed = true LIMIT 1`,
    [match.id],
  );
  const dest = await moveIntoLibraryNamed(
    userId,
    file.path,
    folder,
    {
      facts: {
        speciesId: match.species_id,
        takenAt: exif.takenAt,
        wallClock: time?.wallClock,
        locationLabel: match.location_label,
        regionId: match.region_id,
        tripId: match.trip_id,
        camera: exif.cameraModel,
        lens: exif.lens,
        rating: exif.rating,
      },
      uploadedName: rawFileName,
      time,
    },
    path.extname(rawFileName).toLowerCase(),
    companion.rows[0]?.ref ?? null,
  );
  const volumeRelativePath = target.volume ? dest.slice(target.volume.mountPath.length) : null;
  try {
    return await insertOriginal(pool, {
      userId,
      captureId: match.id,
      kind: "raw",
      ref: dest,
      managed: true,
      contentHash: file.sha256,
      fileSize: file.size,
      exifFingerprint: fingerprint,
      volumeId: target.volume?.volumeId ?? null,
      transfers: target.transfers,
      volumeRelativePath,
    });
  } catch (err) {
    await moveFile(dest, file.path).catch(() => rmSync(dest, { force: true }));
    throw err;
  }
}

// The RAW arrives already on disk at `tmpPath` (a temp file or a resumable upload; whatever is
// left there afterwards is the caller's), so a batch of big files is never held in memory. It is
// moved into the library when it's kept. `contentHash` is its sha256, taken while receiving.
async function processOneRawUpload(
  tmpPath: string,
  contentHash: string,
  fileSize: number,
  rawFileName: string,
  userId: string,
  speciesId: string | null,
  allowUnmatchedFallback: boolean,
  chosenVolume: ChosenVolume | null,
): Promise<RawUploadOutcome> {
  const tags = await readExifTags(tmpPath);
  const exif = await extractExif(tmpPath, tags);
  const time = captureTimeFromTags(tags);
  const fingerprint = await computeExifFingerprint(tmpPath, tags);

  const matches = await findRawRelatedCaptures(userId, rawFileName, exif, fingerprint, time);

  if (matches.length === 1) {
    const match = matches[0];
    await fileRawWithCapture(
      match,
      { path: tmpPath, sha256: contentHash, size: fileSize },
      rawFileName,
      userId,
      exif,
      time,
      fingerprint,
      chosenVolume,
    );
    return {
      filename: rawFileName,
      linked: true,
      collision: false,
      captureId: match.id,
      speciesCommonName: match.common_name,
      speciesScientificName: match.scientific_name,
    };
  }

  // No match. The folder import never guesses, but a species page's own picker
  // (allowUnmatchedFallback, RawUpload.tsx) knows the species, so the RAW is filed there.
  if (matches.length === 0 && allowUnmatchedFallback && speciesId) {
    const speciesRes = await pool.query<{
      common_name: string | null;
      scientific_name: string;
    }>(`SELECT common_name, scientific_name FROM species WHERE id = $1`, [speciesId]);
    const species = speciesRes.rows[0];
    if (species) {
      // A content-identical file already filed for this species is the same photo: skip it.
      const existing = await pool.query(
        `SELECT 1 FROM originals WHERE kind = 'raw' AND species_id = $1 AND content_hash = $2 AND user_id = $3 LIMIT 1`,
        [speciesId, contentHash, userId],
      );
      if (existing.rows.length > 0) {
        return { filename: rawFileName, linked: false, collision: false, duplicate: true };
      }

      const target = await filingTarget(userId, "raw", { chosenVolume, bytes: fileSize });
      const folder = await speciesFolder(userId, speciesId, target.base, {
        subfolder: "RAW",
        takenAt: exif.takenAt,
        wallClock: time?.wallClock,
        allowLocation: false,
      });
      // A plain name collision gets a "-2" suffix; identical content was ruled out above.
      const dest = await moveIntoLibrary(
        tmpPath,
        folder,
        originalFilename(rawFileName, time, path.extname(rawFileName).toLowerCase()),
      );
      const volumeRelativePath = target.volume ? dest.slice(target.volume.mountPath.length) : null;
      try {
        await insertOriginal(pool, {
          userId,
          captureId: null,
          speciesId,
          kind: "raw",
          ref: dest,
          managed: true,
          contentHash,
          fileSize,
          exifFingerprint: fingerprint,
          volumeId: target.volume?.volumeId ?? null,
          transfers: target.transfers,
          volumeRelativePath,
        });
      } catch (err) {
        await moveFile(dest, tmpPath).catch(() => rmSync(dest, { force: true }));
        throw err;
      }
      return {
        filename: rawFileName,
        linked: false,
        collision: false,
        filed: true,
        speciesCommonName: species.common_name,
        speciesScientificName: species.scientific_name,
      };
    }
  }

  // A RAW with no kept JPEG is never copied into Lifer; it stays where it was.
  return { filename: rawFileName, linked: false, collision: matches.length > 1 };
}

/** A RAW's display and thumb, made from its embedded preview. An unreadable preview (some
 *  sensor-data TIFFs carry a stub) just means no photo yet. */
export async function previewDerivatives(preview: Buffer, photoId: string, fileName: string) {
  return generateDerivatives(preview, photoId).catch((err: unknown) => {
    log.warn({ file: fileName, err: err instanceof Error ? err.message : err }, "RAW preview unreadable");
    return null;
  });
}

/** A RAW dropped into the main import. When it matches an imported JPEG it becomes that
 *  capture's RAW; otherwise it is a new, unedited capture whose photo is the RAW's embedded
 *  preview (or no photo at all when it has none). The file is on disk already (`file.path`) and
 *  is moved into the library; a failed import moves it back. */
export async function handleRawPrimaryUpload(
  file: { path: string; sha256: string; size: number },
  rawFileName: string,
  userId: string,
  subject: FilingSubject,
  chosenVolume: ChosenVolume | null,
  tripBaseDir: string | null,
  tripId: string | null,
  // The region and place picked at import, so the capture shows on that region's checklist.
  place: { regionId: string | null; locationLabel: string | null },
  // The culling app's marks, kept on a new capture; `hidden` imports it hidden (captures/hidden.ts).
  cull: { marks: CullMarks; hidden: boolean } = { marks: NO_CULL_MARKS, hidden: false },
): Promise<{ captureId: string; photoId: string | null; linkedExisting: boolean; linkedOriginalId?: string }> {
  const tags = await readExifTags(file.path);
  const exif: ExtractedExif = await extractExif(file.path, tags);
  const time: CaptureTime | null = captureTimeFromTags(tags);
  const fingerprint: ExifFingerprint = await computeExifFingerprint(file.path, tags);
  let previewBuffer: Buffer | null = await extractEmbeddedPreview(file.path);

  const rawHash = file.sha256;
  const speciesId = subject.mode === "wildlife" ? subject.speciesId : null;

  const matches = await findRawRelatedCaptures(userId, rawFileName, exif, fingerprint, time);
  if (matches.length === 1) {
    const linkedOriginalId = await fileRawWithCapture(
      matches[0],
      file,
      rawFileName,
      userId,
      exif,
      time,
      fingerprint,
      chosenVolume,
    );
    // The import's Undo removes just this file, never the photo it joined.
    return { captureId: matches[0].id, photoId: null, linkedExisting: true, linkedOriginalId };
  }

  // No match (or an ambiguous one, left for manual review): a new capture under the species being
  // imported into. Files are written before the transaction and removed again on failure.
  // First, so a missing drive fails before any file work.
  const settings = await getUserFileSettings(userId, subject.mode);
  const target = await filingTarget(userId, "raw", { tripBaseDir, chosenVolume, bytes: file.size }, settings);
  const written: string[] = [];
  let photo: {
    id: string;
    displayPath: string;
    thumbPath: string;
    width: number | null;
    height: number | null;
  } | null = null;
  let dest: string | null = null;
  const moveBack = async () => {
    if (dest) await moveFile(dest, file.path).catch(() => rmSync(dest!, { force: true }));
  };
  try {
    if (previewBuffer) {
      const photoId = randomUUID();
      written.push(...derivativeFiles(photoId));
      const d = await previewDerivatives(previewBuffer, photoId, rawFileName);
      if (d) photo = { id: photoId, ...d };
      else previewBuffer = null;
    }
    const folder = await filingFolder(
      userId,
      subject,
      target.base,
      {
        subfolder: "RAW",
        takenAt: exif.takenAt,
        wallClock: time?.wallClock,
        locationLabel: place.locationLabel,
        regionId: place.regionId,
        tripId,
        allowLocation: !tripBaseDir,
      },
      settings,
    );
    dest = await moveIntoLibraryNamed(
      userId,
      file.path,
      folder,
      {
        facts: {
          speciesId,
          takenAt: exif.takenAt,
          wallClock: time?.wallClock,
          locationLabel: place.locationLabel,
          regionId: place.regionId,
          tripId,
          camera: exif.cameraModel,
          lens: exif.lens,
          rating: exif.rating,
        },
        uploadedName: rawFileName,
        time,
      },
      path.extname(rawFileName).toLowerCase(),
    );
  } catch (err) {
    removeFiles(written);
    await moveBack();
    throw err;
  }
  const filedRaw = dest!;
  const volumeRelativePath = target.volume ? filedRaw.slice(target.volume.mountPath.length) : null;
  const photoId = photo?.id ?? null;

  // Connected inside the try, so a failed connect still moves the file back.
  let client: PoolClient | undefined;
  let captureId: string;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query(UPLOAD_TX_TIMEOUTS);
    captureId = await insertCapture(client, {
      userId,
      speciesId,
      mode: subject.mode,
      fingerprint: rawHash,
      exifFingerprint: fingerprint,
      exif,
      tripId,
      regionId: place.regionId,
      locationLabel: place.locationLabel,
      cull: cull.marks,
    });

    if (photo) {
      await client.query(
        `INSERT INTO photos (id, capture_id, display_path, thumb_path, width, height) VALUES ($1,$2,$3,$4,$5,$6)`,
        [photo.id, captureId, photo.displayPath, photo.thumbPath, photo.width, photo.height],
      );
      await client.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [photo.id, captureId]);
    }

    if (!cull.hidden && speciesId)
      await markCollected(client, userId, speciesId, photoId, exif.localTakenAt ?? exif.takenAt);

    await insertOriginal(client, {
      userId,
      captureId,
      kind: "raw",
      ref: filedRaw,
      managed: true,
      contentHash: rawHash,
      fileSize: file.size,
      exifFingerprint: fingerprint,
      volumeId: target.volume?.volumeId ?? null,
      transfers: target.transfers,
      volumeRelativePath,
    });

    // Last, since the rows above are written through the `captures` view, which hides it.
    if (cull.hidden) await client.query(`UPDATE captures_all SET hidden_at = now() WHERE id = $1`, [captureId]);

    await client.query("COMMIT");
  } catch (err) {
    await client?.query("ROLLBACK").catch(() => {});
    removeFiles(written);
    await moveBack();
    throw err;
  } finally {
    client?.release();
  }

  // This photo may just have become the species' cover: frame the card on the animal.
  if (!cull.hidden && speciesId) ensureDefaultCardCropLater(userId, speciesId);
  // A RAW's species keywords and rating go in an .xmp sidecar next to it, where Lightroom and
  // digiKam look.
  syncCaptureXmpSidecars(userId, captureId).catch((err) =>
    log.warn({ err, captureId }, "Couldn't write this RAW capture's XMP sidecar"),
  );

  if (previewBuffer) {
    queueCaptureVectors(
      captureId,
      photoId,
      previewBuffer,
      contentHash(previewBuffer),
      (err) => log.warn({ err, captureId }, "Couldn't compute a species-suggestion embedding for this RAW capture"),
      undefined,
      subject.mode === "wildlife",
    );
  }

  return { captureId, photoId, linkedExisting: false };
}

export async function rawUploadRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  // Undo of an import whose RAW joined a photo already in Lifer: only that RAW leaves, never the
  // photo. Refused unless it is still a managed RAW beside another file of its capture.
  const undoableRaw = `id = $1 AND user_id = $2 AND kind = 'raw' AND managed
    AND EXISTS (SELECT 1 FROM originals s WHERE s.capture_id = originals.capture_id AND s.kind <> 'raw')`;
  app.post(
    "/uploads/raw/undo-link",
    {
      preValidation: requireAuth,
      schema: { body: Type.Object({ originalId: Uuid() }, { additionalProperties: false }), response: replies(Ok) },
    },
    async (request, reply) => {
      const params = [request.body.originalId, request.user!.id];
      const found = await pool.query<{ ref: string; volume_id: string | null; volume_relative_path: string | null }>(
        `SELECT ref, volume_id, volume_relative_path FROM originals WHERE ${undoableRaw}`,
        params,
      );
      if (!found.rows[0]) return reply.code(404).send({ error: "That RAW is no longer part of a photo" });
      // A disconnected drive would leave the file behind untracked, so nothing changes then.
      if (!(await resolveOriginalPath(found.rows[0])).path)
        return reply.code(409).send({ error: "The drive holding this RAW isn't connected" });
      const copies = await copiesOf(pool, [request.body.originalId]);
      const removed = await pool.query<{ ref: string; volume_id: string | null; volume_relative_path: string | null }>(
        `DELETE FROM originals WHERE ${undoableRaw} RETURNING ref, volume_id, volume_relative_path`,
        params,
      );
      if (!removed.rows[0]) return reply.code(404).send({ error: "That RAW is no longer part of a photo" });
      // Where it is as it goes: a move into the library may have finished since it was looked up.
      const file = (await resolveOriginalPath(removed.rows[0])).path ?? found.rows[0].ref;
      // On the desktop it goes to the system Trash, where it can be put back; its copies too, once it's gone.
      await (SINGLE_USER_MODE ? moveToSystemTrash([file]) : removeOriginal(file)).catch((err: unknown) =>
        log.warn({ err, file }, "Took an undone RAW off its photo but couldn't remove the file"),
      );
      if (!existsSync(file)) await queueCopyRemovals(pool, copies, SINGLE_USER_MODE);
      return { ok: true };
    },
  );
  // One or many RAWs per request (file parts or `uploadIds`), each matched against imported
  // JPEGs. Only a unique match links; anything else is not kept.
  // Multipart: no body schema, the handler reads and checks each field as it streams in.
  app.post("/uploads/raw", { preValidation: requireAuth, schema: {} }, async (request, reply) => {
    const userId = request.user!.id;
    // Each part is streamed to a temp file and processed in the background while the next is
    // read. The client sends the fields below before any file part.
    let speciesId: string | null = null;
    let allowUnmatchedFallback = false;
    let volumeId: string | null = null;
    let chosenVolume: ChosenVolume | null = null;
    let volumeResolved = false;
    const uploadIds: string[] = [];
    const tmpDir = uploadTmpDir();
    await ensureDir(tmpDir);
    const limit = createLimiter(RAW_PROCESS_CONCURRENCY);
    // null: a file that turned out not to be a RAW (an edited TIFF), left out like a JPEG.
    const pending: Promise<RawUploadOutcome | null>[] = [];
    // Set when the request fails part way: queued files are then only cleaned up, not imported.
    let abandoned = false;

    const resolveVolume = async (): Promise<boolean> => {
      if (volumeResolved) return true;
      volumeResolved = true;
      if (!volumeId) return true;
      chosenVolume = await resolveChosenVolumeDestination(userId, volumeId);
      return chosenVolume !== null;
    };

    // `source` is the RAW on disk; whatever is left of it when the task ends is removed, except
    // a resumable upload whose import failed, which is kept for a retry.
    const queue = (source: ReceivedFile, filename: string) => {
      const volume = chosenVolume;
      const spId = speciesId;
      const fallback = allowUnmatchedFallback;
      const task = limit(async (): Promise<RawUploadOutcome | null> => {
        let ok = false;
        try {
          if (abandoned) return { filename, linked: false, collision: false };
          if (!(await isRawFile(source.path, filename))) {
            ok = true;
            return null;
          }
          const outcome = await processOneRawUpload(
            source.path,
            source.sha256,
            source.size,
            filename,
            userId,
            spId,
            fallback,
            volume,
          );
          ok = true;
          return source.uploadId ? { ...outcome, uploadId: source.uploadId } : outcome;
        } finally {
          await source.finish(ok || source.origin !== "tus").catch(() => {});
        }
      });
      // Marked handled now: a file can fail while later parts are still being read, before
      // Promise.all below is attached, and an unhandled rejection would end the process.
      task.catch(() => {});
      pending.push(task);
    };

    try {
      for await (const part of request.parts()) {
        if (part.type !== "file") {
          if (part.fieldname === "speciesId") speciesId = String(part.value);
          else if (part.fieldname === "allowUnmatchedFallback") allowUnmatchedFallback = String(part.value) === "1";
          else if (part.fieldname === "volumeId") volumeId = String(part.value);
          else if (
            part.fieldname === "uploadIds" ||
            part.fieldname === "uploadIds[]" ||
            part.fieldname === "uploadId"
          ) {
            uploadIds.push(
              ...String(part.value)
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean),
            );
          }
          continue;
        }
        if (!part.filename || !isRawExtension(part.filename)) {
          // Folder pickers include non-RAW siblings (JPEGs, .DS_Store, XMP, THM). busboy is one
          // sequential stream, so a skipped part must still be drained or the parser stalls.
          part.file.resume();
          continue;
        }
        if (!(await resolveVolume())) {
          part.file.resume();
          abandoned = true;
          return reply.code(400).send({ error: "That drive isn't connected right now" });
        }
        const filename = part.filename;
        const tmpPath = path.join(tmpDir, `${randomUUID()}${path.extname(filename).toLowerCase()}`);
        let received: { fingerprint: string; bytes: number };
        try {
          received = await receiveToFile(part.file, tmpPath);
        } catch (err) {
          rmSync(tmpPath, { force: true });
          throw err;
        }
        queue(
          {
            path: tmpPath,
            filename,
            mimetype: part.mimetype,
            sha256: received.fingerprint,
            size: received.bytes,
            origin: "multipart",
            uploadId: null,
            finish: async () => rmSync(tmpPath, { force: true }),
          },
          filename,
        );
      }

      // Resumable uploads, once every field is known. One that can't be used is reported on its
      // own rather than failing the others.
      const unusable: RawUploadOutcome[] = [];
      if (uploadIds.length > 0 && !(await resolveVolume())) {
        abandoned = true;
        return reply.code(400).send({ error: "That drive isn't connected right now" });
      }
      for (const uploadId of [...new Set(uploadIds)]) {
        let source: ReceivedFile;
        try {
          source = await claimUploadById(userId, uploadId);
        } catch (err) {
          if (!isUploadSourceError(err)) throw err;
          unusable.push({ filename: "", uploadId, linked: false, collision: false, error: err.message });
          continue;
        }
        const filename = source.filename ?? "";
        if (!isRawExtension(filename)) {
          await source.finish(true);
          continue;
        }
        queue(source, filename);
      }

      const results = [...(await Promise.all(pending)).filter((r): r is RawUploadOutcome => r !== null), ...unusable];
      if (results.length === 0) {
        return reply.code(400).send({ error: "No supported RAW files found in that upload" });
      }
      return reply.code(201).send({ results });
    } catch (err) {
      abandoned = true;
      throw err;
    } finally {
      // Every started file finishes (and removes its temp file) before the request ends, so a
      // failure never leaves an unawaited rejection behind to crash the process.
      await Promise.allSettled(pending);
    }
  });
}
