// POST /uploads: imports one photo under a species. mode=store files it in Lifer's library
// (optionally with its RAW sibling), mode=link references a file already on this server.
// A stored photo arrives as a `file` part, a `stagedId` or an `uploadId`; files are never held in memory.
import { randomUUID } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from "fastify";
import type { PoolClient } from "pg";
import { pool } from "@lifer/core/db.js";
import { requireScope } from "../auth/session.js";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { deferSourceTrash, trashSourceGroup, type TrashOutcome } from "./sourceTrash.js";
import { assertImportRoom } from "../lib/importSpace.js";
import { generateDerivatives } from "@lifer/core/uploads/image.js";
import { settlePreparedAhead, takePreparedAhead, whileImporting, type PreparedAhead } from "./preparedAhead.js";
import {
  captureTimeFromTags,
  extractExif,
  computeExifFingerprint,
  extractKeywordsWithSidecar,
  readExifTags,
  type CaptureTime,
  type ExifTags,
  type ExifFingerprint,
  type ExtractedExif,
} from "./exif.js";
import { syncCaptureXmpSidecars } from "./xmpSidecarSync.js";
import {
  claimedPhotoFormat,
  isRawFile,
  sniffPhotoFormat,
  storedPhotoExtension,
  type PhotoFormat,
} from "@lifer/core/uploads/formats.js";
import { tagWithRegisteredVolume, resolveChosenVolumeDestination } from "../storageVolumes/resolve.js";
import { assertAllowedPath } from "@lifer/core/lib/allowedPaths.js";
import { moveToFolder } from "@lifer/core/lib/safeFs.js";
import { hashFile, moveFile } from "../lib/stagedUploads.js";
import { ensureDefaultCardCrop, ensureDefaultCardCropLater } from "../collection/defaultCardCrop.js";
import { isUuid } from "../lib/validate.js";
import { replies, withSchemas } from "../lib/schema.js";
import { UploadResponses } from "./responses.js";
import { markCollected } from "../lib/userSpecies.js";
import { getUserFileSettings } from "../lib/userFileSettings.js";
import type { ImageSource } from "@lifer/core/species/inference.js";
import { handleRawPrimaryUpload } from "./raw.js";
import { CULL_MARKS_OPTIONS, MODES, type CullMarks, type CullMarksOption, type Mode } from "@lifer/shared";
import { importModeFor, userModes } from "../lib/modes.js";
import { suggestForNewVehicle, vehicleLook, type VehicleLook } from "../vehicles/importing.js";
import { cullDecision, readCullMarks, readPairCullMarks } from "./cullMarks.js";
import { prepareWorkingImage, type WorkingImage } from "./workingImage.js";
import {
  claimStagedFile,
  attachSidecar,
  claimUploadById,
  isUploadSourceError,
  receiveMultipartFile,
  type ReceivedFile,
} from "./uploadSource.js";
import {
  UPLOAD_TX_TIMEOUTS,
  derivativeFiles,
  moveIntoLibraryNamed,
  queueCaptureVectors,
  removeFiles,
  sanitizeUploadName,
  type ChosenVolume,
} from "./common.js";
import {
  filingFolder,
  filingKindFor,
  filingTarget,
  moveManagedOriginalToSpeciesFolder,
  refileCapture,
  tripFolderSql,
  type FilingSubject,
  type PendingTransfer,
  type Subfolder,
} from "./managedFolders.js";
import { insertCapture, insertOriginal, markImportedByKey } from "./captureRows.js";
import { followCopies } from "./filingQueue.js";
import {
  classifyFile,
  findEditedVersionTarget,
  linkImportedVersionTx,
  versionTarget,
  type EditedVersionTarget,
} from "./versionGrouping.js";
import { invalidateUserVectors } from "@lifer/core/species/embeddings.js";
import { applySourceTags, parseSourceTagsField, tagSourceOf, type SourceTagInput } from "../captures/tagSources.js";

type UploadMode = "store" | "link";

// Accepted formats are in formats.ts. The stored file gets the extension of its real (sniffed)
// format, which exiftool and other tools rely on.
const UNSUPPORTED_PHOTO = "Only JPEG, PNG, WebP, TIFF, HEIC, AVIF, JPEG 2000 or JPEG XL photos are supported";

/** A file moved into the library, so a failed import can move it back instead of losing it. */
type Moved = { from: string; to: string };

async function moveBack(moved: Moved[]): Promise<void> {
  for (const m of moved.reverse()) await moveFile(m.to, m.from).catch(() => rm(m.to, { force: true }).catch(() => {}));
}

export async function photoUploadRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  // Multipart: no body schema, the handler reads and checks each field as it streams in.
  app.post(
    "/uploads",
    {
      preValidation: requireScope("photos.write", ["imports.write"]),
      schema: { response: { ...replies(UploadResponses[201], 201), 200: UploadResponses[200] } },
    },
    async (request, reply) => {
      // Each file part is streamed to its own temp file as it arrives (busboy needs every part
      // drained before it reads the next), so parts and fields can come in any order.
      await assertImportRoom(0);
      const fields: Record<string, string> = {};
      const sources: ReceivedFile[] = [];
      let photo: ReceivedFile | null = null;
      let raw: ReceivedFile | null = null;
      let xmp: ReceivedFile | null = null;
      let ok = false;
      let outcome: ImportResult;
      let sourceTags: SourceTagInput[] | null = null;
      try {
        for await (const part of request.parts()) {
          if (part.type === "file") {
            const received = await receiveMultipartFile(part);
            sources.push(received);
            if (part.fieldname === "rawFile") raw ??= received;
            else if (part.fieldname === "xmpFile") xmp ??= received;
            else photo ??= received;
          } else {
            fields[part.fieldname] = String(part.value);
          }
        }
        // Checked before importing, so bad tags import nothing.
        if (fields.tags !== undefined) {
          const parsed = request.apiKeyId
            ? parseSourceTagsField(fields.tags)
            : { error: "Tags are sent with a connected app's API key." };
          if ("error" in parsed) return reply.code(400).send(parsed);
          sourceTags = parsed;
        }
        outcome = await whileImporting(() => importPhoto(request, fields, photo, raw, sources, xmp));
        ok = outcome.code < 400;
      } finally {
        await Promise.all(sources.map((s) => s.finish(ok).catch(() => {})));
      }
      // Only a capture this request created; a RAW joining an existing photo (linkedExisting) isn't.
      const created = outcome.body as { captureId?: string; linkedExisting?: boolean };
      if (outcome.code === 201 && request.apiKeyId && created.captureId && !created.linkedExisting) {
        const keyId = request.apiKeyId;
        await markImportedByKey(created.captureId, keyId).catch((err) =>
          request.log.warn({ err, captureId: created.captureId }, "Couldn't record which key imported this capture"),
        );
      }
      // A photo already in Lifer (a duplicate) takes the tags too: a re-send replaces the app's own.
      if (sourceTags && outcome.code < 300 && created.captureId)
        // A failure only leaves the photo untagged, never fails its import.
        await applySourceTags(
          request.user!.id,
          created.captureId,
          await tagSourceOf(request.apiKeyId!),
          sourceTags,
        ).catch((err: unknown) =>
          request.log.warn({ err, captureId: created.captureId }, "Couldn't apply an app's tags"),
        );
      if (outcome.code === 201 && fields.moveSourcePath) outcome = await moveSourceAway(request, fields, outcome);
      // Any of the route's answers, each serialized through its status's schema.
      return reply.code(outcome.code).send(outcome.body as never);
    },
  );
}

export type ImportResult = { code: number; body: unknown };

/** Each new capture's background metadata write, until it ends. */
const pendingMetadataWrites = new Map<string, Promise<void>>();

/** "Move photos into my library": the desktop's own files go to the Trash once the capture is
 *  saved in the library folder, the RAW and JPG of one request together. Never on a server, where they aren't the
 *  user's disk. A file that stays is reported, never an error for the import. */
async function moveSourceAway(
  request: FastifyRequest,
  fields: Record<string, string>,
  outcome: ImportResult,
): Promise<ImportResult> {
  const body = outcome.body as { captureId: string; sha256: string; rawSha256?: string };
  if (!SINGLE_USER_MODE) return outcome;
  const members = [{ path: fields.moveSourcePath, expect: body.sha256 }];
  if (fields.moveRawSourcePath) members.push({ path: fields.moveRawSourcePath, expect: body.rawSha256 ?? "" });
  // Still on its way to a library folder on another drive: the originals go once it's there.
  if (await deferSourceTrash(request.user!.id, body.captureId, members))
    return { ...outcome, body: { ...body, sourceMove: { moved: false, reason: "after_library_save", sidecars: 0 } } };
  // That write replaces the library copy, which on a network drive is briefly missing: checking
  // the copy mid-write found nothing, and the original stayed.
  await pendingMetadataWrites.get(body.captureId);
  const moved = await trashSourceGroup(request.user!.id, members).catch((): TrashOutcome => ({
    moved: false,
    reason: "trash_failed",
    trashed: [],
    sidecars: 0,
  }));
  const sourceMove = { moved: moved.moved, reason: moved.reason ?? null, sidecars: moved.sidecars };
  return { ...outcome, body: { ...body, sourceMove } };
}
const result = (code: number, body: unknown): ImportResult => ({ code, body });

type SpeciesRow = {
  id: string;
  common_name: string | null;
  scientific_name: string;
  taxon_class: string | null;
  family: string | null;
};

/** Where an import files the photo and what it attaches it to, from the request's fields. */
interface ImportTarget {
  userId: string;
  mode: UploadMode;
  /** The photo's mode; only a Wildlife photo has a species. */
  domain: Mode;
  species: SpeciesRow | null;
  regionId: string | null;
  tripId: string | null;
  /** A trip's own folder: the destination ahead of chosenVolume and ORIGINALS_DIR. */
  tripBaseDir: string | null;
  chosenVolume: ChosenVolume | null;
  albumId: string | null;
  locationLabel: string | null;
}

/** The photo as a file on disk, wherever it came from. */
interface PhotoSource {
  path: string;
  fingerprint: string;
  fileSize: number;
  format: PhotoFormat;
  /** The uploaded file's name (store mode); the stored file is named after it. */
  fileName: string | null;
}

/** What the file reads gave: capture time, camera settings and the EXIF pair RAWs match on. */
interface PhotoMetadata {
  exif: ExtractedExif;
  time: CaptureTime | null;
  exifFingerprint: ExifFingerprint;
  marks: CullMarks;
  hidden: boolean;
  /** Straight from the camera: no editor's software or derivation in its XMP. */
  cameraOriginal: boolean;
}

type RawRef = { id: string; ref: string; managed: boolean };

/** Files written or moved before the transaction, and how to undo them. */
interface PreparedFiles {
  photoId: string;
  derivatives: { displayPath: string; thumbPath: string; width: number | null; height: number | null };
  /** Where the original is now: filed in the library (store) or where it already was (link). */
  originalRef: string;
  managed: boolean;
  volumeTag: { volumeId: string | null; volumeRelativePath: string | null };
  /** Moves or copies still owed to drives that weren't connected. */
  transfers: PendingTransfer[];
  raw: {
    dest: string;
    hash: string;
    size: number;
    volumeId: string | null;
    volumeRelativePath: string | null;
    transfers: PendingTransfer[];
  } | null;
  working: WorkingImage;
  /** The card crop the import screen already found for this photo, if it did. */
  cardCrop: PreparedAhead["cardCrop"];
  written: string[];
  moved: Moved[];
}

async function undoPreparedFiles(files: Pick<PreparedFiles, "written" | "moved">, working: WorkingImage | null) {
  removeFiles(files.written);
  await moveBack(files.moved);
  await working?.release();
}

/** The photo's mode (the `domain` field) and species. Left out, a photo sent with a species is
 *  Wildlife and one without goes by importModeFor, so a General-only account needs neither. A
 *  linked desktop's push may send a mode that's off: stored there, out of sight, so it never fails. */
export async function uploadSubject(
  request: FastifyRequest,
  fields: Record<string, string>,
  /** What the file shows as a vehicle (vehicleLook); asked only when it can matter. */
  lookAt: () => Promise<VehicleLook | null> = async () => null,
): Promise<{ domain: Mode; speciesId: string | null; look: VehicleLook | null } | { error: string }> {
  const userId = request.user!.id;
  const sent = fields.domain || null;
  if (sent && !MODES.includes(sent as Mode)) return { error: `domain must be one of ${MODES.join(", ")}` };
  const sync = !!request.apiKeyScopes?.includes("sync");
  let look: VehicleLook | null = null;
  const domain =
    (sent as Mode | null) ??
    (fields.speciesId
      ? "wildlife"
      : ((await importModeFor(userId, { status: "unsure" }, (look = await lookAt()))) ??
        // With Vehicles on the app sends no mode, so the file decides: not a vehicle, it's General if that's on.
        (look ? await importModeFor(userId, { status: "not-wildlife", sure: true }) : null)));
  if (!domain) return { error: "speciesId field is required" };
  if (!(await userModes(userId)).includes(domain) && !sync) return { error: "That mode is off for this account" };
  if (domain !== "wildlife")
    return fields.speciesId
      ? { error: "speciesId is only for Wildlife photos" }
      : { domain, speciesId: null, look: domain === "vehicles" && !sync ? (look ?? (await lookAt())) : null };
  if (!fields.speciesId) return { error: "speciesId field is required" };
  return { domain, speciesId: fields.speciesId, look: null };
}

/** How a capture is filed: by its species in Wildlife, by its mode's own rules elsewhere (a
 *  Vehicles capture's own make and model once it exists). */
export const filingSubjectOf = (domain: Mode, speciesId: string | null, captureId?: string): FilingSubject =>
  domain === "wildlife" && speciesId
    ? { mode: "wildlife", speciesId }
    : { mode: domain as Exclude<Mode, "wildlife">, captureId };

// Returns the response instead of sending it, so the route can release the upload's sources
// (removing a used resumable upload) before the client hears back.
export async function importPhoto(
  request: FastifyRequest,
  fields: Record<string, string>,
  photoPart: ReceivedFile | null,
  rawPart: ReceivedFile | null,
  sources: ReceivedFile[],
  xmpPart: ReceivedFile | null = null,
  /** A photo this file is a version of, said explicitly (Lightroom's publish service). */
  versionOfId: string | null = null,
): Promise<ImportResult> {
  const userId = request.user!.id;
  if (fields.mode && fields.mode !== "store" && fields.mode !== "link") {
    return result(400, { error: "mode must be store or link" });
  }
  const mode: UploadMode = fields.mode === "link" ? "link" : "store";
  const regionId = fields.regionId || null;
  if (regionId !== null && !isUuid(regionId)) return result(400, { error: "regionId must be a region id" });
  if (fields.tripId && !isUuid(fields.tripId)) return result(400, { error: "Unknown trip" });
  if (fields.albumId && !isUuid(fields.albumId)) return result(400, { error: "Unknown album" });
  // What to do with a photo a culling app rejected. "ignore" when not sent, so a script keeps
  // importing exactly what it sends; the app's import screen sends the user's choice.
  const cullOption = (fields.cullMarks || "ignore") as CullMarksOption;
  if (!CULL_MARKS_OPTIONS.includes(cullOption)) return result(400, { error: "cullMarks must be skip, hide or ignore" });

  let photo = photoPart;
  let raw = rawPart;
  try {
    // The photo was already sent: as a resumable upload (uploadId), or once to be checked
    // (/uploads/inspect kept it as stagedId). 410 when it's no longer there, so the app sends
    // the file after all.
    if (mode === "store" && !photo && fields.uploadId) {
      photo = await claimUploadById(userId, fields.uploadId);
      sources.push(photo);
    } else if (mode === "store" && !photo && fields.stagedId) {
      // Its background previews read the staged file, which claiming moves.
      await settlePreparedAhead(userId, fields.stagedId);
      photo = await claimStagedFile(userId, fields.stagedId, fields.fileName || null, fields.fileType || null);
      if (!photo) return result(410, { error: "The checked copy of this photo has expired. Send the file again." });
      sources.push(photo);
    }
    if (!raw && fields.rawUploadId) {
      if (mode !== "store") return result(400, { error: "rawUploadId is only supported for mode=store" });
      raw = await claimUploadById(userId, fields.rawUploadId);
      sources.push(raw);
    }
  } catch (err) {
    if (isUploadSourceError(err)) return result(err.statusCode, { error: err.message });
    throw err;
  }
  // The XMP sidecar sent with the file (or its RAW): its marks, rating and keywords are read as
  // from a sidecar on disk. Only in store mode, where the files are Lifer's own copies.
  try {
    let xmp = xmpPart;
    if (!xmp && fields.xmpUploadId) {
      xmp = await claimUploadById(userId, fields.xmpUploadId);
      sources.push(xmp);
    }
    if (xmp && mode !== "store") return result(400, { error: "An XMP sidecar is only supported for mode=store" });
    if (xmp) for (const f of [photo, raw]) if (f) await attachSidecar(f, xmp);
  } catch (err) {
    if (isUploadSourceError(err)) return result(err.statusCode, { error: err.message });
    throw err;
  }
  // A resumable upload's own name and type, unless the request names them.
  const fileName = photo ? fields.fileName || photo.filename : null;
  const fileMimetype = photo ? fields.fileType || photo.mimetype : null;

  // After the file is claimed, so a vehicle check can read it; a failed import hands it back.
  let fileTags: object = {};
  let keywords: string[] = [];
  const subject = await uploadSubject(request, fields, () =>
    (async () => {
      // A linked path is only read once it's checked against the allowlist: its name alone here.
      if (photo) {
        fileTags = await readExifTags(photo.path);
        keywords = await extractKeywordsWithSidecar(photo.path, fileTags as ExifTags);
      }
      return vehicleLook(
        userId,
        fields.moveSourcePath || fileName || (mode === "link" ? fields.path : null) || "",
        keywords,
        photo ? { image: { path: photo.path }, key: photo.sha256 } : {},
      );
    })().catch(() => null),
  );
  if ("error" in subject) return result(400, { error: subject.error });
  const { domain, speciesId, look } = subject;
  if (speciesId !== null && !isUuid(speciesId)) return result(400, { error: "Unknown species" });
  const suggestVehicle = (captureId: string) =>
    look &&
    suggestForNewVehicle(captureId, look, { tags: fileTags, keywords }).catch((err: unknown) =>
      request.log.warn({ err, captureId }, "Couldn't suggest what a vehicle photo shows"),
    );

  // Store mode can write onto a registered external drive instead of ORIGINALS_DIR. Resolved
  // first so a disconnected drive fails before any file work.
  let chosenVolume: ChosenVolume | null = null;
  if (mode === "store" && fields.volumeId) {
    chosenVolume = isUuid(fields.volumeId) ? await resolveChosenVolumeDestination(userId, fields.volumeId) : null;
    if (!chosenVolume) {
      return result(400, { error: "That drive isn't connected right now" });
    }
  }

  // "Build a Trip": the trip's own folder is the destination, ahead of chosenVolume and
  // ORIGINALS_DIR. It's a plain folder, not a registered volume.
  let tripBaseDir: string | null = null;
  let tripId: string | null = null;
  if (mode === "store" && fields.tripId) {
    const tripRes = await pool.query<{ id: string; destination_folder: string | null }>(
      `SELECT id, ${tripFolderSql("trips", "$3::text")} AS destination_folder FROM trips WHERE id = $1 AND user_id = $2`,
      [fields.tripId, userId, domain],
    );
    if (tripRes.rows.length === 0) {
      return result(400, { error: "Unknown trip" });
    }
    tripBaseDir = tripRes.rows[0].destination_folder;
    tripId = tripRes.rows[0].id;
  }

  // An album doesn't change where the file goes; the capture is only added to it before COMMIT.
  let albumId: string | null = null;
  if (fields.albumId) {
    const albumRes = await pool.query<{ id: string }>(`SELECT id FROM albums WHERE id = $1 AND user_id = $2`, [
      fields.albumId,
      userId,
    ]);
    if (albumRes.rows.length === 0) return result(400, { error: "Unknown album" });
    albumId = albumRes.rows[0].id;
  }

  const speciesRes = speciesId
    ? await pool.query<SpeciesRow>(
        `SELECT id, common_name, scientific_name, taxon_class, family FROM species WHERE id = $1`,
        [speciesId],
      )
    : null;
  if (speciesRes && speciesRes.rows.length === 0) return result(400, { error: "Unknown species" });
  const target: ImportTarget = {
    userId,
    mode,
    domain,
    species: speciesRes?.rows[0] ?? null,
    regionId,
    tripId,
    tripBaseDir,
    chosenVolume,
    albumId,
    locationLabel: fields.locationLabel?.trim() || null,
  };

  // A camera RAW (or a sensor-data TIFF) as the main file.
  if (mode === "store" && photo && fileName && (await isRawFile(photo.path, fileName))) {
    const duplicate = await findDuplicate(userId, fields, photo.sha256);
    if (duplicate) return duplicate;
    const rawMarks = await readCullMarks(photo.path);
    const rawDecision = cullDecision(rawMarks, cullOption);
    if (rawDecision === "skip") return result(200, { skipped: "rejected" });
    const rawResult = await handleRawPrimaryUpload(
      { path: photo.path, sha256: photo.sha256, size: photo.size },
      fileName,
      userId,
      filingSubjectOf(domain, speciesId),
      chosenVolume,
      tripBaseDir,
      tripId,
      { regionId, locationLabel: target.locationLabel },
      { marks: rawMarks, hidden: rawDecision === "hide" },
    );
    if (!rawResult.linkedExisting) await suggestVehicle(rawResult.captureId);
    return result(201, { ...rawResult, hidden: rawDecision === "hide", sha256: photo.sha256 });
  }

  const source = await resolveSource(mode, fields, photo, fileName, fileMimetype);
  if ("code" in source) return source;

  if (raw && mode !== "store") {
    return result(400, { error: "rawFile is only supported for mode=store" });
  }
  const rawFileName = raw ? (raw.filename ?? null) : null;
  if (raw && (!rawFileName || !(await isRawFile(raw.path, rawFileName)))) {
    return result(400, { error: "rawFile doesn't look like a supported RAW format" });
  }

  const duplicate = await findDuplicate(userId, fields, source.fingerprint);
  if (duplicate) return duplicate;

  // A verdict on the photo or on the RAW sent with it applies to both. Only the reading happens
  // here: a mark never changes or removes the file it's on.
  const marks = await readPairCullMarks(source.path, raw?.path ?? null);
  const decision = cullDecision(marks, cullOption);
  if (decision === "skip") return result(200, { skipped: "rejected" });

  // exiftool reads the file where it is: a temp file, a resumable upload or a linked file.
  const tags = await readExifTags(source.path);
  const fileClass = classifyFile(source.fileName ?? source.path, tags as Record<string, unknown>);
  const meta: PhotoMetadata = {
    exif: await extractExif(source.path, tags),
    time: captureTimeFromTags(tags),
    // Stored so a RAW sibling indexed later can be linked to this capture (exif.ts).
    exifFingerprint: await computeExifFingerprint(source.path, tags),
    marks,
    hidden: decision === "hide",
    cameraOriginal: !versionOfId && fileClass.role === "original",
  };

  // An edited copy of a RAW already imported joins that photo as a version, under its species,
  // trip and place. Not one with its own RAW, nor one a culling app rejected.
  const versionOf =
    raw || meta.hidden
      ? null
      : versionOfId
        ? // Rendered from that photo, so never its camera original whatever the file's XMP says.
          await versionTarget(userId, versionOfId, domain, "lightroom_publish", {
            ...fileClass,
            role: fileClass.role === "original" ? "export" : fileClass.role,
          })
        : await findEditedVersionTarget(
            userId,
            source.fileName ?? path.basename(source.path),
            tags as Record<string, unknown>,
            meta.exifFingerprint.strict,
            domain,
          ).catch(() => null);
  if (versionOf) {
    // A head outside Wildlife has no species: the LEFT JOIN still gives its trip folder.
    const joined = await pool.query<SpeciesRow & { trip_folder: string | null }>(
      `SELECT s.id, s.common_name, s.scientific_name, s.taxon_class, s.family,
              (SELECT ${tripFolderSql("trips", "$3::text")} FROM trips WHERE id = $2) AS trip_folder
       FROM (SELECT 1) one LEFT JOIN species s ON s.id = $1`,
      [versionOf.speciesId, versionOf.tripId, domain],
    );
    const { trip_folder, ...species } = joined.rows[0];
    target.species = species.id ? species : null;
    if (versionOf.tripId) {
      target.tripId = versionOf.tripId;
      target.tripBaseDir = mode === "store" ? trip_folder : null;
    }
    target.regionId = versionOf.regionId ?? target.regionId;
    target.locationLabel = versionOf.locationLabel ?? target.locationLabel;
  }

  // Looked up before the transaction so file reads and exiftool never hold a pool connection.
  const filenameVerifiedRaw = raw ? null : await findFilenameVerifiedRaw(userId, source.fileName, meta.exif.takenAt);

  const files = await prepareFiles(target, source, meta, raw && rawFileName ? { file: raw, name: rawFileName } : null);
  const { captureId, claimedRaw } = await insertCaptureTx(target, source, meta, files, {
    rawSent: raw !== null,
    filenameVerifiedRaw,
    versionOf,
  });
  await afterCommit(request.log, target, meta, files, captureId, claimedRaw, source.fingerprint);
  if (!versionOf) await suggestVehicle(captureId);
  return result(201, {
    captureId,
    photoId: files.photoId,
    hidden: meta.hidden,
    sha256: source.fingerprint,
    ...(files.raw ? { rawSha256: files.raw.hash } : {}),
  });
}

// skipDuplicates=1: an exact copy you already have comes back as that photo (200, duplicate:
// true) instead of a second capture, so a sync or import script can re-send files safely.
// The app's own importer checks first via /uploads/inspect and asks instead.
async function findDuplicate(
  userId: string,
  fields: Record<string, string>,
  fingerprint: string,
): Promise<ImportResult | null> {
  if (fields.skipDuplicates !== "1") return null;
  const existing = await pool.query<{ id: string; current_photo_id: string | null }>(
    `SELECT id, current_photo_id FROM library_captures WHERE user_id = $1 AND fingerprint = $2 LIMIT 1`,
    [userId, fingerprint],
  );
  const row = existing.rows[0];
  return row
    ? result(200, { captureId: row.id, photoId: row.current_photo_id, duplicate: true, sha256: fingerprint })
    : null;
}

/** The photo on disk: the linked file itself (link) or the received upload (store). */
async function resolveSource(
  mode: UploadMode,
  fields: Record<string, string>,
  photo: ReceivedFile | null,
  fileName: string | null,
  fileMimetype: string | null,
): Promise<PhotoSource | ImportResult> {
  if (mode === "link") {
    const linkPath = fields.path;
    if (!linkPath || !path.isAbsolute(linkPath)) {
      return result(400, { error: "path must be an absolute filesystem path" });
    }
    // Same allowlist as reimport and trips: on a server only DATA_DIR and LIFER_LIBRARY_ROOTS
    // are readable (403 otherwise, checked before existence so it can't probe the disk).
    const allowedLinkPath = assertAllowedPath(linkPath);
    if (!(await stat(allowedLinkPath).catch(() => null))) {
      return result(400, { error: "That file doesn't exist on this server" });
    }
    const format = await sniffPhotoFormat(allowedLinkPath);
    if (!format) return result(400, { error: "That file isn't a photo Lifer can read" });
    return {
      path: allowedLinkPath,
      fingerprint: await hashFile(allowedLinkPath),
      fileSize: (await stat(allowedLinkPath)).size,
      format,
      fileName: null,
    };
  }
  if (!photo) return result(400, { error: "No file uploaded" });
  if (!claimedPhotoFormat(fileMimetype, fileName)) return result(400, { error: UNSUPPORTED_PHOTO });
  const format = await sniffPhotoFormat(photo.path);
  if (!format) return result(400, { error: UNSUPPORTED_PHOTO });
  return { path: photo.path, fingerprint: photo.sha256, fileSize: photo.size, format, fileName };
}

/** An unlinked RAW with this photo's filename stem, verified by capture time. */
async function findFilenameVerifiedRaw(
  userId: string,
  fileName: string | null,
  takenAt: Date | null,
): Promise<RawRef | null> {
  if (!fileName || !takenAt) return null;
  const stem = sanitizeUploadName(path.basename(fileName, path.extname(fileName))).toLowerCase();
  if (!stem) return null;
  // The stem comparison runs in the query, as in rawMatching.ts.
  const candidates = await pool.query<RawRef>(
    `SELECT id, ref, managed FROM originals
     WHERE kind = 'raw' AND capture_id IS NULL AND user_id = $1
       AND lower(regexp_replace(regexp_replace(ref, '^.*[/\\\\]', ''), '(-[0-9]+)?\\.[^.]+$', '')) = $2`,
    [userId, stem],
  );
  if (candidates.rows.length !== 1 || !(await stat(candidates.rows[0].ref).catch(() => null))) return null;
  const candidateExif = await extractExif(candidates.rows[0].ref);
  if (candidateExif.takenAt && Math.abs(candidateExif.takenAt.getTime() - takenAt.getTime()) <= 1000) {
    return candidates.rows[0];
  }
  return null;
}

/** Slow file work, before the transaction so a pool connection is only held for the inserts:
 *  derivatives, and in store mode the photo (and any RAW sent with it) filed in the species tree.
 *  Undone (derivatives removed, files moved back) if anything here fails. */
async function prepareFiles(
  target: ImportTarget,
  source: PhotoSource,
  meta: PhotoMetadata,
  raw: { file: ReceivedFile; name: string } | null,
): Promise<PreparedFiles> {
  const ahead = await takePreparedAhead(target.userId, source.fingerprint);
  const photoId = ahead?.photoId ?? randomUUID();
  const undo = { written: derivativeFiles(photoId), moved: [] as Moved[] };
  let working: WorkingImage | null = null;
  try {
    working = await prepareWorkingImage(source.path, source.format);
    const { displayPath, thumbPath, width, height } =
      ahead?.derivatives ?? (await generateDerivatives(working.decodePath, photoId));
    const { chosenVolume } = target;
    // Link mode only remembers where the file already is; its bytes and metadata are never touched.
    let originalRef = source.path;
    let managed = false;
    let rawFiled: PreparedFiles["raw"] = null;
    let filedVolume: ChosenVolume | null = null;
    let transfers: PendingTransfer[] = [];
    if (target.mode === "store") {
      const settings = await getUserFileSettings(target.userId, target.domain);
      // A JPEG sent with its RAW is the camera's own only when no editor made it.
      const cameraJpeg = !!raw && source.format === "jpeg" && meta.cameraOriginal;
      // Both destinations first, so a drive with no room fails before any file is moved.
      const picked = { tripBaseDir: target.tripBaseDir, chosenVolume };
      const photoTarget = await filingTarget(
        target.userId,
        filingKindFor("Adjusted", cameraJpeg),
        { ...picked, bytes: source.fileSize },
        settings,
      );
      const rawTarget = raw
        ? await filingTarget(target.userId, "raw", { ...picked, bytes: raw.file.size }, settings)
        : null;
      const folderFor = (subfolder: Subfolder, base: string) =>
        filingFolder(
          target.userId,
          filingSubjectOf(target.domain, target.species?.id ?? null),
          base,
          { ...folderOptions(subfolder, target, meta), cameraJpeg },
          settings,
        );
      const photoExtension = storedPhotoExtension(source.format, source.fileName);
      const facts = {
        speciesId: target.species?.id ?? null,
        takenAt: meta.exif.takenAt,
        wallClock: meta.time?.wallClock,
        locationLabel: target.locationLabel,
        regionId: target.regionId,
        tripId: target.tripId,
        camera: meta.exif.cameraModel,
        lens: meta.exif.lens,
        rating: meta.exif.rating,
      };
      originalRef = await moveIntoLibraryNamed(
        target.userId,
        source.path,
        await folderFor("Adjusted", photoTarget.base),
        { facts, uploadedName: source.fileName, time: meta.time },
        photoExtension,
      );
      undo.moved.push({ from: source.path, to: originalRef });
      // Keywords, title and rating are written into the file after the import is saved
      // (syncCaptureXmpSidecars in afterCommit), so the upload doesn't wait on exiftool.
      managed = true;
      filedVolume = photoTarget.volume;
      transfers = photoTarget.transfers;

      // A RAW sent with the photo is linked directly, in the same base folder as the photo.
      if (raw && rawTarget) {
        const rawExt = path.extname(raw.name).toLowerCase();
        const rawDest = await moveIntoLibraryNamed(
          target.userId,
          raw.file.path,
          await folderFor("RAW", rawTarget.base),
          { facts, uploadedName: raw.name, time: meta.time },
          rawExt,
          originalRef,
        );
        undo.moved.push({ from: raw.file.path, to: rawDest });
        rawFiled = {
          dest: rawDest,
          hash: raw.file.sha256,
          size: raw.file.size,
          volumeId: rawTarget.volume?.volumeId ?? null,
          volumeRelativePath: rawTarget.volume ? rawDest.slice(rawTarget.volume.mountPath.length) : null,
          transfers: rawTarget.transfers,
        };
      }
    }
    // A linked file is tagged with whatever registered volume it is on; a stored one only when
    // the user chose a drive. The main library is never volume-tagged.
    const volumeTag =
      target.mode === "link"
        ? await tagWithRegisteredVolume(target.userId, originalRef)
        : filedVolume
          ? { volumeId: filedVolume.volumeId, volumeRelativePath: originalRef.slice(filedVolume.mountPath.length) }
          : { volumeId: null, volumeRelativePath: null };
    return {
      photoId,
      derivatives: { displayPath, thumbPath, width, height },
      cardCrop: ahead?.cardCrop ?? null,
      originalRef,
      managed,
      volumeTag,
      transfers,
      raw: rawFiled,
      working,
      ...undo,
    };
  } catch (err) {
    await undoPreparedFiles(undo, working);
    throw err;
  }
}

function folderOptions(subfolder: Subfolder, target: ImportTarget, meta: PhotoMetadata) {
  return {
    subfolder,
    takenAt: meta.exif.takenAt,
    wallClock: meta.time?.wallClock,
    locationLabel: target.locationLabel,
    regionId: target.regionId,
    tripId: target.tripId,
    // A trip folder never gets the location layer, as trip imports file it.
    allowLocation: !target.tripBaseDir,
  };
}

/** Links an unlinked RAW to the capture. capture_id IS NULL is re-checked here, so of two
 *  imports racing for one RAW only the first gets it. */
async function claimRaw(client: PoolClient, captureId: string, raw: RawRef): Promise<boolean> {
  const res = await client.query(`UPDATE originals SET capture_id = $1 WHERE id = $2 AND capture_id IS NULL`, [
    captureId,
    raw.id,
  ]);
  return (res.rowCount ?? 0) === 1;
}

/** The single unlinked RAW whose EXIF fingerprint matches: strict, then loose, then the legacy
 *  server-zone pair (exif.ts). None when nothing or more than one matches. */
async function findFingerprintRaw(
  client: PoolClient,
  userId: string,
  fingerprint: ExifFingerprint,
): Promise<RawRef | null> {
  const pairs = [
    { strict: fingerprint.strict, loose: fingerprint.loose },
    ...(fingerprint.legacy ? [fingerprint.legacy] : []),
  ];
  for (const pair of pairs) {
    let found: RawRef[] = [];
    if (pair.strict) {
      const res = await client.query<RawRef>(
        `SELECT id, ref, managed FROM originals WHERE kind = 'raw' AND capture_id IS NULL AND user_id = $2 AND exif_fingerprint = $1 LIMIT 2`,
        [pair.strict, userId],
      );
      found = res.rows;
    }
    if (found.length === 0 && pair.loose) {
      const res = await client.query<RawRef>(
        `SELECT id, ref, managed FROM originals WHERE kind = 'raw' AND capture_id IS NULL AND user_id = $2 AND exif_fingerprint_loose = $1 LIMIT 2`,
        [pair.loose, userId],
      );
      found = res.rows;
    }
    if (found.length > 0) return found.length === 1 ? found[0] : null;
  }
  return null;
}

/** The capture, its photo, originals, album membership and any RAW it claims, in one
 *  transaction. A failure undoes the file work too. */
async function insertCaptureTx(
  target: ImportTarget,
  source: PhotoSource,
  meta: PhotoMetadata,
  files: PreparedFiles,
  rawLinking: { rawSent: boolean; filenameVerifiedRaw: RawRef | null; versionOf: EditedVersionTarget | null },
): Promise<{ captureId: string; claimedRaw: RawRef | null }> {
  const { userId, species } = target;
  // Connected inside the try, so a failed connect still undoes the file work.
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query(UPLOAD_TX_TIMEOUTS);

    const captureId = await insertCapture(client, {
      userId,
      speciesId: species?.id ?? null,
      mode: target.domain,
      fingerprint: source.fingerprint,
      exifFingerprint: meta.exifFingerprint,
      exif: meta.exif,
      tripId: target.tripId,
      regionId: target.regionId,
      locationLabel: target.locationLabel,
      cull: meta.marks,
    });

    const { displayPath, thumbPath, width, height } = files.derivatives;
    await client.query(
      `INSERT INTO photos (id, capture_id, display_path, thumb_path, width, height) VALUES ($1,$2,$3,$4,$5,$6)`,
      [files.photoId, captureId, displayPath, thumbPath, width, height],
    );

    await client.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [files.photoId, captureId]);

    // A hidden photo doesn't add its species to the life list until it's unhidden.
    if (!meta.hidden && species)
      await markCollected(client, userId, species.id, files.photoId, meta.exif.localTakenAt ?? meta.exif.takenAt);

    await insertOriginal(client, {
      userId,
      captureId,
      kind: "jpeg",
      ref: files.originalRef,
      managed: files.managed,
      contentHash: source.fingerprint,
      fileSize: source.fileSize,
      exifFingerprint: meta.exifFingerprint,
      ...files.volumeTag,
      transfers: files.transfers,
      cameraOriginal: meta.cameraOriginal,
    });

    if (files.raw) {
      await insertOriginal(client, {
        userId,
        captureId,
        kind: "raw",
        ref: files.raw.dest,
        managed: true,
        contentHash: files.raw.hash,
        fileSize: files.raw.size,
        exifFingerprint: meta.exifFingerprint,
        volumeId: files.raw.volumeId,
        volumeRelativePath: files.raw.volumeRelativePath,
        transfers: files.raw.transfers,
      });
    }

    // A RAW the scan job indexed before this photo arrived is linked now, when exactly one
    // unlinked RAW matches. Skipped when a RAW came with this request: a capture has one RAW
    // (UNIQUE (capture_id, kind)), so a stray match stays unlinked for review.
    let claimedRaw: RawRef | null = null;
    if (!rawLinking.rawSent) {
      const byName = rawLinking.filenameVerifiedRaw;
      if (byName && (await claimRaw(client, captureId, byName))) claimedRaw = byName;
      if (!claimedRaw) {
        const byFingerprint = await findFingerprintRaw(client, userId, meta.exifFingerprint);
        if (byFingerprint && (await claimRaw(client, captureId, byFingerprint))) claimedRaw = byFingerprint;
      }
    }

    const recrop: string[] = [];
    const { versionOf } = rawLinking;
    if (versionOf)
      await linkImportedVersionTx(
        client,
        userId,
        captureId,
        versionOf.captureId,
        versionOf.evidence,
        recrop,
        versionOf.file,
      );

    if (target.albumId) {
      await client.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [
        target.albumId,
        captureId,
      ]);
    }

    // Last, since the rows above are written through the `captures` view, which hides it.
    if (meta.hidden) await client.query(`UPDATE captures_all SET hidden_at = now() WHERE id = $1`, [captureId]);

    await client.query("COMMIT");
    if (versionOf) {
      invalidateUserVectors(userId);
      for (const speciesId of new Set(recrop)) ensureDefaultCardCropLater(userId, speciesId);
    }
    return { captureId, claimedRaw };
  } catch (err) {
    await client?.query("ROLLBACK").catch(() => {});
    await undoPreparedFiles(files, files.working);
    throw err;
  } finally {
    client?.release();
  }
}

/** Background work once the import is saved: the card crop, filing a claimed RAW, the XMP
 *  sidecar and species-matching vectors. None of it fails the import. */
async function afterCommit(
  log: FastifyBaseLogger,
  target: ImportTarget,
  meta: PhotoMetadata,
  files: PreparedFiles,
  captureId: string,
  claimedRaw: RawRef | null,
  fingerprint: string,
): Promise<void> {
  const { userId, species } = target;
  // This photo may just have become the species' cover: frame the card on the animal.
  // Awaited when already found, so the card is framed by the time the import answers.
  if (!meta.hidden && species && files.cardCrop)
    await ensureDefaultCardCrop(userId, species.id, { photoId: files.photoId, crop: files.cardCrop });
  else if (!meta.hidden && species) ensureDefaultCardCropLater(userId, species.id);

  // The claimed RAW now belongs to this capture: file it in the species' RAW folder, within the
  // folder (library, drive or trip) it was filed under. If the move works but the ref can't be
  // saved, it's moved back so the stored path stays true.
  if (claimedRaw && !species) {
    // Outside Wildlife the queue files it by the mode's rules, like any refile.
    await refileCapture(userId, captureId).catch((err: unknown) =>
      log.warn({ err, captureId, originalId: claimedRaw.id }, "Linked this capture's RAW but couldn't file it"),
    );
  } else if (claimedRaw && species) {
    try {
      const move = await moveManagedOriginalToSpeciesFolder(userId, claimedRaw.id, species.id);
      if (move) {
        try {
          await pool.query(
            `UPDATE originals SET ref = $1, volume_relative_path = COALESCE($2, volume_relative_path) WHERE id = $3`,
            [move.to, move.volumeRelativePath, claimedRaw.id],
          );
        } catch (err) {
          await moveToFolder(move.to, path.dirname(move.from), path.basename(move.from)).catch(() => {});
          throw err;
        }
        await followCopies(pool, [claimedRaw.id]);
      }
    } catch (err) {
      log.warn(
        { err, captureId, originalId: claimedRaw.id },
        "Linked this capture's RAW but couldn't move it into the species folder",
      );
    }
  }

  // Writes the capture's first XMP sidecar(s) (species, EXIF, rating) in the background.
  const write = syncCaptureXmpSidecars(userId, captureId).then(
    () => undefined,
    (err: unknown) => log.warn({ err, captureId }, "Couldn't write this capture's XMP sidecar"),
  );
  pendingMetadataWrites.set(captureId, write);
  void write.finally(() => pendingMetadataWrites.delete(captureId));

  // Embeddings are queued so the upload never waits on a model; a failure is left for the next
  // backfill. The queue holds a file path, and a working copy lives until its job ends.
  const { working } = files;
  const removeCopy = working.detachInferenceCopy();
  const vectorSource: ImageSource = { path: removeCopy ? working.inferencePath : files.originalRef };
  await working.release();
  queueCaptureVectors(
    captureId,
    files.photoId,
    vectorSource,
    fingerprint,
    (err) => log.warn({ err, captureId }, "Couldn't compute a species-suggestion embedding for this capture"),
    removeCopy ?? undefined,
    target.domain === "wildlife",
  );
}
