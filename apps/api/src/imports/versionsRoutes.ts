// Versions a connected app renders from a photo Lifer holds (imports.write, desktop only):
// Lightroom's publish service. The file is rendered into the folder Lifer's edits rule gives, then
// linked where it is as a version of that photo. Republishing the same path keeps the version and
// reads its new bytes; removing it sends it to the Trash.
import { stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { pool, withTransaction } from "@lifer/core/db.js";
import { generateDerivatives } from "@lifer/core/uploads/image.js";
import { requireScope } from "../auth/session.js";
import { appName } from "../lib/appBuild.js";
import { hashFile } from "../lib/stagedUploads.js";
import { Nullable, replies, Uuid, withSchemas } from "../lib/schema.js";
import { restoreCaptures, trashCaptures } from "../captures/trash.js";
import { fingerprintFile } from "../movedPhotos/fingerprint.js";
import { importPhoto } from "../uploads/photo.js";
import { whileImporting } from "../uploads/preparedAhead.js";
import { filingFolderForCapture, isHeld } from "../uploads/managedFolders.js";
import { personalFolderRefusal } from "./folderRoutes.js";

const FilePath = (description: string) => Type.String({ minLength: 1, maxLength: 4096, description });
const LABEL_MAX = 80;

const desktopOnly = () => `Publishing to ${appName()} is for the ${appName()} desktop app.`;
const notHeld = () => `${appName()} doesn't have this photo yet. Send it to ${appName()} first.`;

/** The photo `file` is, by its path in Lifer or in a Lightroom catalogue Lifer read: a version
 *  answers as the photo it belongs to. */
async function photoAt(
  userId: string,
  file: string,
): Promise<{ id: string; domain: string; species_id: string | null } | null> {
  const res = await pool.query<{ id: string; domain: string; species_id: string | null }>(
    `SELECT h.id, h.domain, h.species_id
       FROM captures_all c
       LEFT JOIN capture_versions cv ON cv.capture_id = c.id AND cv.state = 'linked'
       JOIN library_captures h ON h.id = COALESCE(cv.group_capture_id, c.id)
      WHERE c.user_id = $1 AND c.deleted_at IS NULL
        AND (EXISTS (SELECT 1 FROM originals o WHERE o.capture_id = c.id AND o.ref = $2)
             OR EXISTS (SELECT 1 FROM lightroom_photos l WHERE l.capture_id = c.id AND l.path = $2))
      ORDER BY c.created_at, c.id LIMIT 1`,
    [userId, file],
  );
  return res.rows[0] ?? null;
}

/** A published version, Trash included, by its id or by its file. */
async function publishedVersion(
  userId: string,
  by: { id?: string; file?: string },
): Promise<{ id: string; ref: string; trashed: boolean; group: string } | null> {
  const res = await pool.query<{ id: string; ref: string; trashed: boolean; group: string }>(
    `SELECT c.id, o.ref, c.deleted_at IS NOT NULL AS trashed, cv.group_capture_id AS "group"
       FROM capture_versions cv
       JOIN captures_all c ON c.id = cv.capture_id
       JOIN originals o ON o.capture_id = c.id AND o.kind <> 'raw'
      WHERE cv.user_id = $1 AND cv.evidence = 'lightroom_publish' AND cv.state = 'linked'
        AND ($2::uuid IS NULL OR c.id = $2) AND ($3::text IS NULL OR o.ref = $3)
      LIMIT 1`,
    [userId, by.id ?? null, by.file ?? null],
  );
  return res.rows[0] ?? null;
}

/** The same path with new bytes: the version keeps its id, its hashes and previews follow. */
async function readAgain(captureId: string, file: string): Promise<void> {
  const [sha, fp] = await Promise.all([hashFile(file), fingerprintFile(file)]);
  const shown = await pool.query<{ photo_id: string | null }>(
    `SELECT current_photo_id AS photo_id FROM captures_all WHERE id = $1`,
    [captureId],
  );
  const photoId = shown.rows[0]?.photo_id;
  const previews = photoId ? await generateDerivatives(file, photoId) : null;
  await withTransaction(async (client) => {
    // The archive health baseline moves with it, so the new bytes aren't reported as damage.
    await client.query(
      `UPDATE originals SET content_hash = $3, file_size = $4, verified_hash = $3, verified_mtime = $5,
              checked_at = now(), health = NULL, fp_quick_hash = $6, fp_size = $4, fp_mtime = $5,
              fp_file_id = $7, source_quick_hash = $6
        WHERE capture_id = $1 AND ref = $2`,
      [captureId, file, sha, fp.size, fp.mtime, fp.quickHash, fp.fileId],
    );
    await client.query(`UPDATE captures_all SET fingerprint = $2 WHERE id = $1`, [captureId, sha]);
    if (previews)
      await client.query(
        `UPDATE photos SET display_path = $2, thumb_path = $3, width = $4, height = $5 WHERE id = $1`,
        [photoId, previews.displayPath, previews.thumbPath, previews.width, previews.height],
      );
  });
}

async function nameVersion(userId: string, captureId: string, copyName: string | undefined): Promise<void> {
  const label = copyName?.trim().slice(0, LABEL_MAX);
  if (!label) return;
  await pool.query(
    `INSERT INTO capture_version_labels (capture_id, user_id, label) VALUES ($1, $2, $3)
     ON CONFLICT (capture_id) DO UPDATE SET label = EXCLUDED.label`,
    [captureId, userId, label],
  );
}

export async function versionsImportRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.get(
    "/imports/v1/versions/destination",
    {
      preValidation: requireScope("imports.write"),
      schema: {
        description: "The folder Lifer's edits rule gives for a version of the photo at `path`",
        querystring: Type.Object({
          path: FilePath("The source photo's file, as Lightroom knows it"),
          versionId: Type.Optional(Uuid({ description: "A version published before" })),
        }),
        response: replies(
          Type.Object({
            folder: Type.String(),
            file: Nullable(Type.String({ description: "That version's own file, for a republish to replace" })),
            captureId: Uuid(),
          }),
        ),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(400).send({ error: desktopOnly() });
      const userId = request.user!.id;
      const photo = await photoAt(userId, request.query.path);
      if (!photo) return reply.code(404).send({ error: notHeld(), code: "not_in_lifer" });
      // A republish goes where the first publish went, whatever the rule says now.
      const before = request.query.versionId ? await publishedVersion(userId, { id: request.query.versionId }) : null;
      const folder = before ? path.dirname(before.ref) : await filingFolderForCapture(photo.id, "edit");
      if (!folder)
        return reply.code(409).send({ error: `Give this photo a species in ${appName()} first.`, code: "no_species" });
      // The holding folder stands in for a drive that isn't connected; a version left there would stay.
      if (isHeld(folder))
        return reply.code(409).send({
          error: `The drive ${appName()} keeps edits on isn't connected. Connect it, then publish again.`,
          code: "drive_missing",
        });
      return { folder, file: before?.ref ?? null, captureId: photo.id };
    },
  );

  app.post(
    "/imports/v1/versions",
    {
      preValidation: requireScope("imports.write"),
      schema: {
        description:
          "Links a file rendered from a photo Lifer holds, where it is, as a version of that photo; the same path again reads its new bytes",
        body: Type.Object(
          {
            exportPath: FilePath("The rendered file"),
            sourcePath: FilePath("The photo it was rendered from"),
            copyName: Type.Optional(
              Type.String({ maxLength: 200, description: "A virtual copy's name: the version's label" }),
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ versionId: Uuid(), republished: Type.Boolean() })),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(400).send({ error: desktopOnly() });
      const { exportPath, sourcePath, copyName } = request.body;
      if (!path.isAbsolute(exportPath) || !path.isAbsolute(sourcePath))
        return reply.code(400).send({ error: "Each path must be an absolute file path." });
      const file = path.resolve(exportPath);
      const refusal = personalFolderRefusal(path.dirname(file));
      if (refusal) return reply.code(400).send({ error: refusal });
      if (!(await stat(file).catch(() => null))?.isFile())
        return reply.code(400).send({ error: `${path.basename(file)} isn't there any more.` });
      const userId = request.user!.id;
      const photo = await photoAt(userId, path.resolve(sourcePath));
      if (!photo) return reply.code(404).send({ error: notHeld(), code: "not_in_lifer" });

      const before = await publishedVersion(userId, { file });
      if (before && before.group !== photo.id)
        return reply
          .code(409)
          .send({ error: `${path.basename(file)} is already a version of another photo.`, code: "other_photo" });
      if (before) {
        // Published again after it was removed: publishing is asking for it back.
        if (before.trashed) await restoreCaptures(userId, [before.id]);
        await readAgain(before.id, file);
        await nameVersion(userId, before.id, copyName);
        return { versionId: before.id, republished: true };
      }

      const fields: Record<string, string> = { mode: "link", path: file, domain: photo.domain };
      if (photo.species_id) fields.speciesId = photo.species_id;
      const outcome = await whileImporting(() => importPhoto(request, fields, null, null, [], null, photo.id));
      const body = outcome.body as { captureId?: string; error?: string };
      if (outcome.code >= 400 || !body.captureId)
        return reply.code(outcome.code >= 400 ? outcome.code : 409).send({ error: body.error ?? notHeld() } as never);
      const linked = await publishedVersion(userId, { id: body.captureId });
      if (!linked) {
        // Imported but not linked (the photo was hidden or became a version meanwhile): undone.
        await trashCaptures(userId, [body.captureId], false);
        return reply.code(409).send({ error: `${appName()} couldn't add this as a version of that photo.` });
      }
      await nameVersion(userId, body.captureId, copyName);
      return { versionId: body.captureId, republished: false };
    },
  );

  app.delete(
    "/imports/v1/versions",
    {
      preValidation: requireScope("imports.write"),
      schema: {
        description: "Sends published versions to the Trash, where they can be restored for 7 days",
        body: Type.Object(
          { ids: Type.Array(Uuid(), { minItems: 1, maxItems: 1000, uniqueItems: true }) },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ trashed: Type.Array(Uuid()) })),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(400).send({ error: desktopOnly() });
      const userId = request.user!.id;
      // Only versions the publish service made: a key never trashes the person's own photos.
      const ours = await pool.query<{ capture_id: string }>(
        `SELECT capture_id FROM capture_versions
          WHERE user_id = $1 AND capture_id = ANY($2::uuid[]) AND evidence = 'lightroom_publish' AND state = 'linked'`,
        [userId, request.body.ids],
      );
      const ids = ours.rows.map((r) => r.capture_id);
      const { trashedIds } = ids.length ? await trashCaptures(userId, ids, false) : { trashedIds: [] };
      return { trashed: trashedIds };
    },
  );
}
