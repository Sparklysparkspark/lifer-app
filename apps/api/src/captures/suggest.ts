import { rmSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { pool } from "@lifer/core/db.js";
import { EMBEDDING_MODEL_VERSION } from "@lifer/core/config.js";
import { requireAuth, requireScope } from "../auth/session.js";
import {
  rankSpeciesByEmbeddings,
  suggestionVectorKind,
  suggestSpecies,
  suggestSpeciesForFrames,
} from "@lifer/core/species/embeddings.js";
import { probeVideo, extractVideoFrame, toneMapOf } from "@lifer/core/uploads/image.js";
import { uploadTempPath } from "../uploads/common.js";
import { readExifTags } from "../uploads/exif.js";
import { claimedPhotoFormat, isRawVideoName, sniffPhotoFormat } from "@lifer/core/uploads/formats.js";
import { prepareWorkingImage, type WorkingImage } from "../uploads/workingImage.js";
import { receiveToFile, stageUpload, sweepStagedUploads } from "../lib/stagedUploads.js";
import { finishedTusUpload } from "../lib/tusUploads.js";
import { IdParams, notFoundOnInvalidId, replies, withSchemas } from "../lib/schema.js";
import { matchSpeciesFromPath } from "../species/matchByFilename.js";
import { checkStoredSubject, unsureWithoutAnimal } from "../species/wildlifeCheck.js";
import { PhotoSuggestions, VideoSuggestions } from "./responses.js";
import { appName } from "../lib/appBuild.js";

// Both routes take multipart/form-data, read part by part from the stream, so there's no body
// schema: the handlers check the fields (`file`, `regionId`, `uploadId`) as they arrive.
// Added to a suggestion's score when its species is on the matched checklist.
const CHECKLIST_BOOST = 0.1;

type DateTag = { toMillis(): number };
const isDateTag = (v: unknown): v is DateTag => typeof v === "object" && v !== null && "toMillis" in v;

// When a clip started and how long it runs, from its metadata (exiftool reads camera RAW video too),
// so the import screen can pair a RAW clip with a proxy that has another name.
async function clipTiming(file: string): Promise<{ startedAt: string | null; durationSeconds: number | null }> {
  const tags = (await readExifTags(file).catch(() => null)) as Record<string, unknown> | null;
  const start = [tags?.DateTimeOriginal, tags?.CreateDate, tags?.MediaCreateDate].find(isDateTag);
  const ms = start?.toMillis();
  const duration = tags?.Duration;
  return {
    startedAt: ms != null && Number.isFinite(ms) ? new Date(ms).toISOString() : null,
    durationSeconds: typeof duration === "number" && duration > 0 ? duration : null,
  };
}

export async function speciesSuggestRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  // Ranks candidate species for an unassigned photo, for the picker to offer. Never assigns.
  app.post(
    "/captures/suggest-species",
    { preValidation: requireAuth, schema: { response: replies(PhotoSuggestions) } },
    async (request, reply) => {
      // Checked server side before any costly work, not only as a UI gate.
      const settingRes = await pool.query<{ species_suggest_enabled: boolean }>(
        `SELECT species_suggest_enabled FROM users WHERE id = $1`,
        [request.user!.id],
      );
      if (settingRes.rows[0]?.species_suggest_enabled === false) return { suggestions: [] };

      // Streamed to a temp file, so a HEIC or a huge panorama is matched on its working copy.
      let tmpPath: string | null = null;
      let claimed: { mimetype: string; filename: string } | null = null;
      let regionId: string | null = null;
      let working: WorkingImage | null = null;
      try {
        for await (const part of request.parts()) {
          if (part.type === "file" && part.fieldname === "file" && !tmpPath) {
            tmpPath = await uploadTempPath(part.filename);
            await receiveToFile(part.file, tmpPath);
            claimed = { mimetype: part.mimetype, filename: part.filename };
          } else if (part.type === "file") {
            part.file.resume(); // not ours: drain it so the request can finish
          } else if (part.fieldname === "regionId") {
            regionId = String(part.value) || null;
          }
        }
        if (!tmpPath) return reply.code(400).send({ error: "No file uploaded" });

        try {
          const format = (await sniffPhotoFormat(tmpPath)) ?? claimedPhotoFormat(claimed?.mimetype, claimed?.filename);
          if (format) working = await prepareWorkingImage(tmpPath, format);
          const bytes = await readFile(working?.inferencePath ?? tmpPath);
          const suggestions = await suggestSpecies(pool, request.user!.id, bytes, regionId);
          return { suggestions };
        } catch (err) {
          // Usually the model isn't downloaded yet. Suggestions are optional, so return an empty list
          // (200) rather than an error.
          request.log.warn({ err }, "Species suggestion failed");
          return { suggestions: [], code: "suggestion_failed" };
        }
      } finally {
        await working?.release();
        if (tmpPath) await rm(tmpPath, { force: true });
      }
    },
  );

  // Other likely species for a photo already in the library, for "Correct the ID": ranked from its
  // stored vector in its own region, like the import's suggestions. Empty without a vector or model.
  app.get(
    "/captures/:id/suggestions",
    {
      preValidation: requireScope("photos.read"),
      config: notFoundOnInvalidId("Capture not found"),
      schema: { params: IdParams, response: replies(PhotoSuggestions) },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const captureRes = await pool.query<{
        species_id: string;
        region_id: string | null;
        taken_at: Date | null;
        species_suggest_enabled: boolean;
        current_photo_id: string | null;
        common_name: string | null;
        scientific_name: string;
        subject_count: number | null;
        subject_score: number | null;
      }>(
        `SELECT c.species_id, c.region_id, c.taken_at, u.species_suggest_enabled, c.current_photo_id,
                s.common_name, s.scientific_name, c.subject_count, c.subject_score
         FROM captures c JOIN users u ON u.id = c.user_id JOIN species s ON s.id = c.species_id
         WHERE c.id = $1 AND c.user_id = $2`,
        [request.params.id, userId],
      );
      const capture = captureRes.rows[0];
      if (!capture) return reply.code(404).send({ error: "Capture not found" });
      // A species another of its files' name or folder names (a RAW filed elsewhere than its edited
      // copy) comes first: that disagreement is why the photo is waiting for review.
      const refs = await pool.query<{ ref: string }>(`SELECT ref FROM originals WHERE capture_id = $1`, [
        request.params.id,
      ]);
      const named = new Map<string, { id: string; scientific_name: string; common_name: string | null }>();
      for (const { ref } of refs.rows) {
        const rows = await matchSpeciesFromPath(pool, ref);
        if (rows.length === 1 && rows[0].id !== capture.species_id) named.set(rows[0].id, rows[0]);
      }
      const fromNames = [...named.values()].map(({ id, scientific_name, common_name }) => ({
        id,
        scientific_name,
        common_name,
        score: 1,
        // As sure as the photo's own filing when the two names disagree (recoverRaw).
        matchPercent: 50,
        source: "file_name",
      }));
      if (capture.species_suggest_enabled === false) return { suggestions: fromNames };
      const model = await suggestionVectorKind(pool).catch(() => null);
      if (!model) return { suggestions: fromNames };
      const vectorRes = await pool.query<{ embedding: number[] }>(
        `SELECT embedding FROM ${model.space.captureTable} WHERE capture_id = $1 AND model_version = $2`,
        [request.params.id, model.space.modelVersion],
      );
      const embedding = vectorRes.rows[0]?.embedding;
      if (!embedding) return { suggestions: fromNames };
      const sceneRes = await pool.query<{ embedding: number[] }>(
        `SELECT embedding FROM capture_embeddings WHERE capture_id = $1 AND model_version = $2`,
        [request.params.id, EMBEDDING_MODEL_VERSION],
      );
      // Species on an eBird checklist this photo was matched to move up.
      const listed = new Set(
        (
          await pool.query<{ name: string }>(
            `SELECT DISTINCT unnest(e.species) AS name FROM capture_ebird_checklists l
             JOIN ebird_checklists e ON e.user_id = l.user_id AND e.sub_id = l.sub_id
             WHERE l.capture_id = $1 AND l.user_id = $2`,
            [request.params.id, userId],
          )
        ).rows.map((r) => r.name),
      );
      const ranked = await rankSpeciesByEmbeddings(
        pool,
        userId,
        [Float32Array.from(embedding)],
        capture.region_id,
        listed.size > 0 ? 15 : 5,
        capture.taken_at,
        model.space,
        null,
        { pinSpeciesId: capture.species_id, scene: sceneRes.rows[0]?.embedding ?? null },
      );
      const current = ranked[0]?.id === capture.species_id ? ranked.shift()! : null;
      const boosted = (s: (typeof ranked)[number]) => s.score + (listed.has(s.scientific_name) ? CHECKLIST_BOOST : 0);
      // As on import: a photo with no sign of an animal (a car) gets no confident pick or group hint.
      const subject = await checkStoredSubject(
        sceneRes.rows[0]?.embedding ?? null,
        capture.subject_count,
        capture.subject_score,
      );
      const visual = unsureWithoutAnimal(
        listed.size > 0 ? [...ranked].sort((a, b) => boosted(b) - boosted(a)).slice(0, 5) : ranked,
        subject,
      );
      const suggestions = [...fromNames, ...visual.filter((s) => !named.has(s.id))];
      const photo = capture.current_photo_id
        ? {
            id: capture.current_photo_id,
            speciesId: capture.species_id,
            commonName: capture.common_name,
            scientificName: capture.scientific_name,
          }
        : undefined;
      return { suggestions, current, photo };
    },
  );

  // Same for a video: several frames spread across the clip are sampled and the best match
  // decides.
  app.post(
    "/captures/suggest-species-from-video",
    { preValidation: requireAuth, schema: { response: replies(VideoSuggestions) } },
    async (request, reply) => {
      const settingRes = await pool.query<{ species_suggest_enabled: boolean }>(
        `SELECT species_suggest_enabled FROM users WHERE id = $1`,
        [request.user!.id],
      );
      if (settingRes.rows[0]?.species_suggest_enabled === false) return { suggestions: [] };

      // Streamed to a temp file (ffprobe and ffmpeg need a real path), cleaned up in `finally` unless
      // kept for the import. Or `uploadId`, a finished resumable upload read in place.
      const tmpPath = await uploadTempPath(null, ".suggest");
      let fingerprint: string | null = null;
      let regionId: string | null = null;
      let uploadId: string | null = null;
      let fileName: string | null = null;
      for await (const part of request.parts()) {
        if (part.type === "file" && part.fieldname === "file" && !fingerprint) {
          fileName = part.filename;
          ({ fingerprint } = await receiveToFile(part.file, tmpPath));
        } else if (part.type === "file") {
          part.file.resume(); // not ours: drain it so the request can finish
        } else if (part.fieldname === "regionId") {
          regionId = String(part.value) || null;
        } else if (part.fieldname === "uploadId") {
          uploadId = String(part.value) || null;
        }
      }
      let videoPath = tmpPath;
      if (fingerprint) uploadId = null;
      else if (uploadId) {
        const upload = await finishedTusUpload(request.user!.id, uploadId);
        if (!upload) return reply.code(410).send({ error: "That upload isn't here any more. Upload the file again." });
        videoPath = upload.path;
        fileName = upload.filename ?? null;
      } else return reply.code(400).send({ error: "No file uploaded" });

      // The video is kept for the import whether or not suggestions work out, so it isn't sent
      // twice. A resumable upload already is, under its uploadId.
      const keep = async () => {
        if (uploadId) return null;
        void sweepStagedUploads();
        return (await stageUpload(request.user!.id, fingerprint!, tmpPath)) ? fingerprint : null;
      };
      try {
        const clip = await clipTiming(videoPath);
        if (fileName && isRawVideoName(fileName)) {
          return {
            suggestions: [],
            error: `${appName()} can't read the frames of this camera's RAW video, so pick its species yourself.`,
            code: "raw_video",
            stagedId: await keep(),
            uploadId,
            clip,
          };
        }
        const video = await probeVideo(videoPath);
        const { durationSeconds } = video;
        const duration = durationSeconds && durationSeconds > 0.5 ? durationSeconds : 1;
        // Up to 5 frames, one at a random point in each equal slice of the clip. Short clips get fewer.
        const frameCount = Math.max(1, Math.min(5, Math.floor(duration / 0.4)));
        const bucketSeconds = duration / frameCount;
        const timestamps = Array.from({ length: frameCount }, (_, i) => {
          const bucketStart = i * bucketSeconds;
          return bucketStart + Math.random() * bucketSeconds;
        });

        const frames: Buffer[] = [];
        for (const t of timestamps) {
          try {
            frames.push(await extractVideoFrame(videoPath, t, false, toneMapOf(video)));
          } catch {
            // One unreadable timestamp shouldn't sink the rest.
          }
        }
        // Still 200 (the web app reads stagedId either way); `error` distinguishes "couldn't read the
        // video" from "no species matched".
        if (frames.length === 0) {
          return {
            suggestions: [],
            error: "Couldn't read any frames from this video",
            code: "no_video_frames",
            stagedId: await keep(),
            uploadId,
          };
        }

        const suggestions = await suggestSpeciesForFrames(pool, request.user!.id, frames, regionId);
        return { suggestions, stagedId: await keep(), uploadId, clip };
      } catch (err) {
        request.log.warn({ err }, "Video species suggestion failed");
        return {
          suggestions: [],
          error: "Couldn't analyze this video",
          code: "suggestion_failed",
          stagedId: await keep().catch(() => null),
          uploadId,
        };
      } finally {
        rmSync(tmpPath, { force: true });
      }
    },
  );
}
