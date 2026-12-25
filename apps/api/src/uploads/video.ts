// POST /uploads/video and /uploads/audio: store mode only. A video capture has the same rows as a photo capture: a
// photos row (kind='video', poster-frame stills) and an originals row (kind='video') holding the
// untouched file. Poster and transcode logic is in image.ts's generateVideoDerivatives. A recording
// has the same rows (kind='audio', a waveform image) but only marks its species heard, never collected.
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { pool } from "@lifer/core/db.js";
import { requireAuth } from "../auth/session.js";
import { APP_DATA_DIR } from "@lifer/core/config.js";
import { generateAudioDerivatives, generateVideoDerivatives } from "@lifer/core/uploads/image.js";
import {
  captureTimeFromTags,
  extractExif,
  extractKeywords,
  readExifTags,
  type CaptureTime,
  type ExifTags,
  type ExtractedExif,
} from "./exif.js";
import { suggestForNewVehicle, vehicleLook } from "../vehicles/importing.js";
import { filingFolder, filingTarget, tripFolderSql } from "./managedFolders.js";
import { filingSubjectOf, uploadSubject } from "./photo.js";
import { insertCapture, insertOriginal } from "./captureRows.js";
import { resolveChosenVolumeDestination } from "../storageVolumes/resolve.js";
import { ensureDir } from "@lifer/core/lib/safeFs.js";
import { claimStagedUpload, moveFile, receiveToFile } from "../lib/stagedUploads.js";
import { claimUploadById, isUploadSourceError, type ReceivedFile } from "./uploadSource.js";
import { ensureDefaultCardCropLater } from "../collection/defaultCardCrop.js";
import { isUuid } from "../lib/validate.js";
import { Type } from "typebox";
import { ACCEPTED_VIDEO_EXTENSIONS, VIDEO_TYPES } from "@lifer/core/uploads/formats.js";
import { Uuid, replies, withSchemas } from "../lib/schema.js";
import { markCollected, markHeard } from "../lib/userSpecies.js";
import { getUserFileSettings } from "../lib/userFileSettings.js";
import {
  UPLOAD_TX_TIMEOUTS,
  derivativeFiles,
  moveIntoLibraryNamed,
  removeFiles,
  uploadTmpDir,
  type ChosenVolume,
} from "./common.js";

const ACCEPTED_AUDIO_EXTENSION_BY_MIMETYPE: Record<string, string> = {
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/flac": ".flac",
  "audio/x-flac": ".flac",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/m4a": ".m4a",
};

const Imported = Type.Object({ captureId: Uuid(), photoId: Uuid() });

// What differs between the two media: the route, the files taken, the folder, and what a species
// gains from one (a video is a photo of it; a recording only means it was heard).
interface MediaSpec {
  route: string;
  noun: "video" | "recording";
  kind: "video" | "audio";
  subfolder: "Video" | "Audio";
  extensions: string[];
  /** A MIME type a browser may send to the extension it means, for a file sent without a name. */
  byMimetype: Record<string, string>;
  unsupported: string;
}
const VIDEO: MediaSpec = {
  route: "/uploads/video",
  noun: "video",
  kind: "video",
  subfolder: "Video",
  extensions: ACCEPTED_VIDEO_EXTENSIONS,
  byMimetype: Object.fromEntries(
    Object.entries(VIDEO_TYPES)
      .map(([ext, mime]) => [mime, ext])
      .reverse(),
  ),
  unsupported:
    "Only MP4, MOV, AVCHD (MTS or M2TS), MXF, AVI, MKV or 3GP videos, or Canon, Nikon, Blackmagic or RED RAW video, are supported",
};
const AUDIO: MediaSpec = {
  route: "/uploads/audio",
  noun: "recording",
  kind: "audio",
  subfolder: "Audio",
  extensions: [...new Set(Object.values(ACCEPTED_AUDIO_EXTENSION_BY_MIMETYPE))],
  byMimetype: ACCEPTED_AUDIO_EXTENSION_BY_MIMETYPE,
  unsupported: "Only WAV, FLAC, MP3 or M4A recordings are supported",
};

// The extension the file is kept under: its own when this medium takes it (an .m2ts stays .m2ts),
// else the one its MIME type implies (a browser that didn't send a name), else null.
function extensionFor(spec: MediaSpec, mimetype: string | null, filename: string | null): string | null {
  const ext = filename ? path.extname(filename).toLowerCase() : "";
  if (spec.extensions.includes(ext)) return ext;
  const mime = mimetype?.split(";")[0]?.trim().toLowerCase();
  return (mime && spec.byMimetype[mime]) || null;
}

export async function videoUploadRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  for (const spec of [VIDEO, AUDIO]) registerMediaUpload(app, spec);
}

function registerMediaUpload(app: ReturnType<typeof withSchemas>, spec: MediaSpec): void {
  // Multipart: no body schema, the handler reads and checks each field as it streams in.
  app.post(
    spec.route,
    { preValidation: requireAuth, schema: { response: replies(Imported, 201) } },
    async (request, reply) => {
      const fields: Record<string, string> = {};
      let fileExtension: string | null = null;
      let fileName: string | null = null;
      // Streamed straight to a temp file (ffprobe, ffmpeg and exiftool all need a real path anyway),
      // never held in memory.
      const tmpDir = uploadTmpDir();
      await ensureDir(tmpDir);
      let tmpPath: string | null = null;
      let fingerprint: string | null = null;
      // A resumable upload used here (uploadId): kept for a retry when the import fails.
      let resumable: ReceivedFile | null = null;
      // A RAW clip's proxy (proxyUploadId): its picture and playable copy, then let go.
      let proxy: ReceivedFile | null = null;
      // Released however the request ends, a dropped connection included (the video is moved
      // into the library before that); a failed import hands back a resumable upload for a retry.
      let ok = false;
      try {
        for await (const part of request.parts()) {
          if (part.type === "file") {
            // One video per request; any other file part is drained, not left behind as a temp file.
            if (tmpPath) {
              part.file.resume();
              continue;
            }
            fileExtension = extensionFor(spec, part.mimetype, part.filename);
            fileName = part.filename;
            tmpPath = path.join(tmpDir, `${randomUUID()}${fileExtension ?? ".upload"}`);
            ({ fingerprint } = await receiveToFile(part.file, tmpPath));
          } else {
            fields[part.fieldname] = String(part.value);
          }
        }
        // The video was already sent: as a resumable upload (uploadId), or once to be checked for
        // species (stagedId). 410 when it's gone, so the app sends the file after all.
        if (!tmpPath && fields.uploadId) {
          try {
            resumable = await claimUploadById(request.user!.id, fields.uploadId);
          } catch (err) {
            if (isUploadSourceError(err)) return reply.code(err.statusCode).send({ error: err.message });
            throw err;
          }
          fileExtension = extensionFor(
            spec,
            fields.fileType || resumable.mimetype,
            fields.fileName || resumable.filename,
          );
          fileName = fields.fileName || resumable.filename;
          // Moved to a temp name with the right extension (same folder tree, so a rename); moved
          // back if the import fails.
          const claimed = path.join(tmpDir, `${randomUUID()}${fileExtension ?? ".upload"}`);
          await moveFile(resumable.path, claimed);
          const original = resumable.path;
          const finishResumable = resumable.finish;
          resumable = {
            ...resumable,
            path: claimed,
            finish: async (ok) => {
              if (!ok && existsSync(claimed)) await moveFile(claimed, original).catch(() => {});
              await finishResumable(ok);
            },
          };
          tmpPath = claimed;
          fingerprint = resumable.sha256;
        } else if (!tmpPath && fields.stagedId) {
          fileName = fields.fileName || null;
          fileExtension = extensionFor(spec, fields.fileType || null, fileName);
          const claimed = path.join(tmpDir, `${randomUUID()}${fileExtension ?? ".upload"}`);
          if (!(await claimStagedUpload(request.user!.id, fields.stagedId, claimed))) {
            return reply
              .code(410)
              .send({ error: `The checked copy of this ${spec.noun} has expired. Send the file again.` });
          }
          tmpPath = claimed;
          fingerprint = fields.stagedId;
        }

        if (spec.kind === "video" && fields.proxyUploadId) {
          try {
            proxy = await claimUploadById(request.user!.id, fields.proxyUploadId);
          } catch (err) {
            if (isUploadSourceError(err)) return reply.code(err.statusCode).send({ error: err.message });
            throw err;
          }
        }

        // No picture to read before the poster frame: the vehicle check reads the name and keywords.
        let fileTags: object = {};
        let keywords: string[] = [];
        const subject = await uploadSubject(request, fields, () =>
          (async () => {
            if (tmpPath) {
              fileTags = await readExifTags(tmpPath);
              keywords = await extractKeywords(tmpPath, fileTags as ExifTags);
            }
            return vehicleLook(request.user!.id, fields.moveSourcePath || fileName || tmpPath || "", keywords);
          })().catch(() => null),
        );
        if ("error" in subject) return reply.code(400).send({ error: subject.error });
        const { domain, speciesId, look } = subject;
        const regionId = fields.regionId || null;
        if (regionId !== null && !isUuid(regionId))
          return reply.code(400).send({ error: "regionId must be a region id" });
        if (speciesId !== null && !isUuid(speciesId)) return reply.code(400).send({ error: "Unknown species" });
        if (fields.tripId && !isUuid(fields.tripId)) return reply.code(400).send({ error: "Unknown trip" });
        if (fields.albumId && !isUuid(fields.albumId)) return reply.code(400).send({ error: "Unknown album" });
        if (!tmpPath || !fingerprint) return reply.code(400).send({ error: "No file uploaded" });
        if (!fileExtension) {
          return reply.code(400).send({ error: spec.unsupported });
        }
        const mediaExtension = fileExtension;

        let chosenVolume: ChosenVolume | null = null;
        if (fields.volumeId) {
          chosenVolume = isUuid(fields.volumeId)
            ? await resolveChosenVolumeDestination(request.user!.id, fields.volumeId)
            : null;
          if (!chosenVolume) return reply.code(400).send({ error: "That drive isn't connected right now" });
        }

        let tripBaseDir: string | null = null;
        let tripId: string | null = null;
        if (fields.tripId) {
          const tripRes = await pool.query<{ id: string; destination_folder: string | null }>(
            `SELECT id, ${tripFolderSql("trips", "$3::text")} AS destination_folder FROM trips WHERE id = $1 AND user_id = $2`,
            [fields.tripId, request.user!.id, domain],
          );
          if (tripRes.rows.length === 0) return reply.code(400).send({ error: "Unknown trip" });
          tripBaseDir = tripRes.rows[0].destination_folder;
          tripId = tripRes.rows[0].id;
        }

        let albumId: string | null = null;
        if (fields.albumId) {
          const albumRes = await pool.query<{ id: string }>(`SELECT id FROM albums WHERE id = $1 AND user_id = $2`, [
            fields.albumId,
            request.user!.id,
          ]);
          if (albumRes.rows.length === 0) return reply.code(400).send({ error: "Unknown album" });
          albumId = albumRes.rows[0].id;
        }

        if (speciesId && (await pool.query(`SELECT 1 FROM species WHERE id = $1`, [speciesId])).rows.length === 0)
          return reply.code(400).send({ error: "Unknown species" });

        let exif: ExtractedExif;
        let time: CaptureTime | null = null;
        try {
          // exiftool reads QuickTime/MP4 metadata too. The capture time is DateTimeOriginal, else the
          // video's own creation dates (captureTimeFromTags). A video without them or GPS just gets
          // null takenAt/lat/lon.
          const tags = await readExifTags(tmpPath);
          exif = await extractExif(tmpPath, tags);
          time = captureTimeFromTags(tags);
        } catch {
          exif = {
            takenAt: null,
            localTakenAt: null,
            lat: null,
            lon: null,
            cameraModel: null,
            lens: null,
            focalLengthMm: null,
            aperture: null,
            shutter: null,
            iso: null,
            rating: null,
          };
        }

        const userId = request.user!.id;
        const locationLabel = fields.locationLabel?.trim() || null;

        // The poster frame, any playback transcode and the copy into the library all happen before
        // the transaction opens: a transcode can take minutes and must not hold a pool connection.
        const written: string[] = [];
        const photoId = randomUUID();
        written.push(...derivativeFiles(photoId));
        if (spec.kind === "video") written.push(path.join(APP_DATA_DIR, "video-preview", `${photoId}.mp4`));
        let derivatives: Awaited<ReturnType<typeof generateVideoDerivatives>>;
        let finalRef: string | null = null;
        const fileSize = (await stat(tmpPath)).size;
        // The library copy is the upload itself, moved (a rename on the same drive); a failed import
        // moves it back, and the end of the request removes it or keeps a resumable upload.
        const moveBack = async () => {
          if (finalRef && existsSync(finalRef))
            await moveFile(finalRef, tmpPath!).catch(() => rmSync(finalRef!, { force: true }));
        };
        // Before the derivatives, so a missing drive fails before any file work.
        const settings = await getUserFileSettings(userId, domain);
        const target = await filingTarget(userId, spec.kind, { tripBaseDir, chosenVolume, bytes: fileSize }, settings);
        try {
          derivatives =
            spec.kind === "video"
              ? await generateVideoDerivatives(tmpPath, photoId, proxy?.path ?? null)
              : { ...(await generateAudioDerivatives(tmpPath, photoId)), previewPath: null };
          const folder = await filingFolder(
            userId,
            filingSubjectOf(domain, speciesId),
            target.base,
            {
              subfolder: spec.subfolder,
              takenAt: exif.takenAt,
              wallClock: time?.wallClock,
              locationLabel,
              regionId,
              tripId,
              allowLocation: !tripBaseDir,
            },
            settings,
          );
          finalRef = await moveIntoLibraryNamed(
            userId,
            tmpPath,
            folder,
            {
              facts: {
                speciesId,
                takenAt: exif.takenAt,
                wallClock: time?.wallClock,
                locationLabel,
                regionId,
                tripId,
                camera: exif.cameraModel,
                lens: exif.lens,
                rating: null,
              },
              uploadedName: fileName,
              time,
            },
            mediaExtension,
          );
        } catch (err) {
          removeFiles(written);
          await moveBack();
          throw err;
        }
        const filedRef = finalRef;
        const { displayPath, thumbPath, width, height, durationSeconds, previewPath } = derivatives;
        const volumeTag = target.volume
          ? { volumeId: target.volume.volumeId, volumeRelativePath: filedRef.slice(target.volume.mountPath.length) }
          : { volumeId: null, volumeRelativePath: null };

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
            mode: domain,
            fingerprint,
            exif,
            tripId,
            regionId,
            locationLabel,
          });

          await client.query(
            `INSERT INTO photos (id, capture_id, display_path, thumb_path, width, height, kind, duration_seconds, preview_path)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [photoId, captureId, displayPath, thumbPath, width, height, spec.kind, durationSeconds, previewPath],
          );

          await client.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [photoId, captureId]);

          if (speciesId && spec.kind === "video")
            await markCollected(client, userId, speciesId, photoId, exif.localTakenAt ?? exif.takenAt);
          else if (speciesId) await markHeard(client, userId, speciesId);

          await insertOriginal(client, {
            userId,
            captureId,
            kind: spec.kind,
            ref: filedRef,
            managed: true,
            contentHash: fingerprint,
            fileSize,
            ...volumeTag,
            transfers: target.transfers,
          });

          if (albumId) {
            await client.query(
              `INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
              [albumId, captureId],
            );
          }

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
        if (speciesId && spec.kind === "video") ensureDefaultCardCropLater(userId, speciesId);
        if (look)
          await suggestForNewVehicle(captureId, look, { tags: fileTags, keywords }).catch((err: unknown) =>
            request.log.warn({ err, captureId }, "Couldn't suggest what a vehicle video shows"),
          );
        ok = true;
        return reply.code(201).send({ captureId, photoId });
      } finally {
        if (proxy) await proxy.finish(ok).catch(() => {});
        if (resumable) await resumable.finish(ok).catch(() => {});
        else if (tmpPath) rmSync(tmpPath, { force: true });
      }
    },
  );
}
