import { existsSync } from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type, type Static } from "typebox";
import { pool, withTransaction } from "@lifer/core/db.js";
import { requireAuth } from "../auth/session.js";
import { metadataGoesInFile } from "../uploads/exif.js";
import { unsharedSidecars } from "../uploads/sidecarNames.js";
import { copiesOf, queueCopyRemovals } from "../uploads/filingQueue.js";
import { invalidateUserVectors } from "@lifer/core/species/embeddings.js";
import { ensureDefaultCardCropLater } from "../collection/defaultCardCrop.js";
import { repointCoversOffTrashedCaptures, restoreCoversForCaptures, syncCollectedState } from "../lib/userSpecies.js";
import { APP_DATA_DIR, ORIGINALS_DIR } from "@lifer/core/config.js";
import { removeEmptyDirsUpward } from "../lib/fsCleanup.js";
import { removeOriginal } from "../lib/originalsWrite.js";
import { canonicalPath, isWithinResolved } from "@lifer/core/lib/pathContainment.js";
import { resolveOriginalPaths } from "../storageVolumes/resolve.js";
import { Flag, IdParams, Ok, Uuid, notFoundOnInvalidId, replies, withSchemas } from "../lib/schema.js";
import { TrashList } from "./responses.js";
import { handBackShownVersionsTx, showVersionTx } from "../uploads/versionGrouping.js";

// Sets deleted_at, which hides the capture everywhere via the `captures` view. deleteRaw is
// recorded as intent and acted on at purge time. Answers the photos asked for that went (for
// counts) and every capture trashed (for an exact Undo).
export async function trashCaptures(
  userId: string,
  captureIds: string[],
  deleteRaw: boolean,
): Promise<{ deleted: string[]; trashedIds: string[] }> {
  const recropSpecies: string[] = [];
  const result = await withTransaction(async (client) => {
    // Plain Delete of a RAW shown through its edit removes the edit, not the RAW: the RAW
    // becomes the photo again. Only "Delete with RAW files" removes the RAW.
    const edits = deleteRaw
      ? { rows: [] as Array<{ group_capture_id: string; capture_id: string }> }
      : await client.query<{ group_capture_id: string; capture_id: string }>(
          `SELECT cv.group_capture_id, cv.capture_id FROM capture_versions cv
           WHERE cv.group_capture_id = ANY($1::uuid[]) AND cv.user_id = $2 AND cv.state = 'linked' AND cv.displayed
             AND EXISTS (SELECT 1 FROM originals o WHERE o.capture_id = cv.capture_id AND o.kind <> 'raw')
             AND EXISTS (SELECT 1 FROM originals o WHERE o.capture_id = cv.group_capture_id)
             AND NOT EXISTS (SELECT 1 FROM originals o WHERE o.capture_id = cv.group_capture_id AND o.kind <> 'raw')`,
          [captureIds, userId],
        );
    // Asked for the edit too, the whole photo goes.
    const editOf = new Map(
      edits.rows.filter((r) => !captureIds.includes(r.capture_id)).map((r) => [r.group_capture_id, r.capture_id]),
    );
    const targets = captureIds.map((id) => editOf.get(id) ?? id);
    // Any other photo takes its linked versions with it: left behind, they'd stay hidden under a
    // photo that's gone. They share its deleted_at, so a restore brings them back together.
    const versions = await client.query<{ capture_id: string }>(
      `SELECT capture_id FROM capture_versions WHERE group_capture_id = ANY($1::uuid[]) AND user_id = $2 AND state = 'linked'`,
      [targets, userId],
    );
    const all = [...new Set([...targets, ...versions.rows.map((r) => r.capture_id)])];
    await handBackShownVersionsTx(client, userId, all, recropSpecies);
    const res = await client.query<{ id: string }>(
      `UPDATE captures_all SET deleted_at = now(), pending_delete_raw = $1
       WHERE id = ANY($2::uuid[]) AND user_id = $3 AND deleted_at IS NULL RETURNING id`,
      [deleteRaw, all, userId],
    );
    const ids = res.rows.map((r) => r.id);
    await syncCollectedState(client, userId, ids);
    // Soft delete leaves user_species.cover_photo_id alone, so without this a trashed featured
    // photo stays the species cover and every card that reads it shows a missing thumbnail.
    recropSpecies.push(...(await repointCoversOffTrashedCaptures(client, userId, ids)));
    const gone = new Set(ids);
    return { deleted: captureIds.filter((id, i) => gone.has(targets[i]!)), trashedIds: ids };
  });
  if (result.trashedIds.length > 0) invalidateUserVectors(userId);
  for (const speciesId of recropSpecies) ensureDefaultCardCropLater(userId, speciesId);
  return result;
}

/** Un-trashes captures in one transaction, clearing deleted_at and the pending RAW delete.
 *  Returns the ids restored. */
export async function restoreCaptures(userId: string, captureIds: string[]): Promise<string[]> {
  const recropSpecies: string[] = [];
  const requested = new Set(captureIds);
  const restored = await withTransaction(async (client) => {
    // A version restored on its own brings back the photo it belongs to: left in the Trash, the
    // version would stay hidden under it for good.
    const groups = await client.query<{ id: string }>(
      `SELECT g.id FROM capture_versions cv JOIN captures_all g ON g.id = cv.group_capture_id
       WHERE cv.capture_id = ANY($1::uuid[]) AND cv.user_id = $2 AND cv.state = 'linked' AND g.deleted_at IS NOT NULL`,
      [captureIds, userId],
    );
    const photos = [...new Set([...captureIds, ...groups.rows.map((r) => r.id)])];
    // The versions trashed with a photo come back with it.
    const versions = await client.query<{ id: string }>(
      `SELECT v.id FROM capture_versions cv
       JOIN captures_all v ON v.id = cv.capture_id JOIN captures_all g ON g.id = cv.group_capture_id
       WHERE cv.group_capture_id = ANY($1::uuid[]) AND cv.user_id = $2 AND cv.state = 'linked'
         AND v.deleted_at IS NOT NULL AND v.deleted_at = g.deleted_at`,
      [photos, userId],
    );
    const order = [...new Set([...photos, ...versions.rows.map((r) => r.id)])];
    // Back from Trash by any route: what Not wildlife recorded when trashing them goes too, or their
    // files would be skipped by later imports. Records older than the delete were the user's own.
    await client.query(
      `DELETE FROM ignored_library_files i USING originals o JOIN captures_all c ON c.id = o.capture_id
        WHERE c.id = ANY($1::uuid[]) AND c.user_id = $2 AND c.deleted_at IS NOT NULL
          AND i.user_id = $2 AND i.content_hash = o.content_hash AND i.ignored_at >= c.deleted_at`,
      [order, userId],
    );
    await client.query(
      `DELETE FROM import_skipped_files s USING originals o JOIN captures_all c ON c.id = o.capture_id
        WHERE c.id = ANY($1::uuid[]) AND c.user_id = $2 AND c.deleted_at IS NOT NULL
          AND s.user_id = $2 AND s.fingerprint = o.source_quick_hash AND s.reason = 'no_animal'
          AND s.created_at >= c.deleted_at`,
      [order, userId],
    );
    const res = await client.query<{ id: string }>(
      `UPDATE captures_all SET deleted_at = NULL, pending_delete_raw = false
       WHERE id = ANY($1::uuid[]) AND user_id = $2 AND deleted_at IS NOT NULL RETURNING id`,
      [order, userId],
    );
    const back = new Set(res.rows.map((r) => r.id));
    // In the order asked for: the first photo back of a species becomes its cover.
    const ids = order.filter((id) => back.has(id));
    // Before the covers, which only come back for a species counted as collected.
    await syncCollectedState(client, userId, ids);
    recropSpecies.push(...(await restoreCoversForCaptures(client, userId, ids)));
    // An edit deleted from over its RAW is shown again in its place, as before the delete.
    const edits = await client.query<{ group_capture_id: string; capture_id: string }>(
      `SELECT DISTINCT ON (cv.group_capture_id) cv.group_capture_id, cv.capture_id FROM capture_versions cv
       JOIN captures_all g ON g.id = cv.group_capture_id AND g.deleted_at IS NULL
       WHERE cv.capture_id = ANY($1::uuid[]) AND cv.state = 'linked'
         AND NOT EXISTS (SELECT 1 FROM capture_versions d WHERE d.group_capture_id = cv.group_capture_id AND d.state = 'linked' AND d.displayed)
         AND EXISTS (SELECT 1 FROM originals o WHERE o.capture_id = cv.capture_id AND o.kind <> 'raw')
         AND NOT EXISTS (SELECT 1 FROM originals o WHERE o.capture_id = cv.group_capture_id AND o.kind <> 'raw')
       ORDER BY cv.group_capture_id, cv.capture_id`,
      [ids],
    );
    for (const r of edits.rows) await showVersionTx(client, r.group_capture_id, r.capture_id, recropSpecies);
    return ids;
  });
  if (restored.length > 0) invalidateUserVectors(userId);
  for (const speciesId of new Set(recropSpecies)) ensureDefaultCardCropLater(userId, speciesId);
  return restored.filter((id) => requested.has(id));
}

// Trash: deleting a capture hides it for TRASH_RETENTION_DAYS, then it's purged for good.
// What Import's "Not wildlife" and Review's Ignore record, so neither an import nor a library scan
// brings these files back once Trash lets them go. Answers the records it added, for Undo.
async function rememberNotWildlife(userId: string, captureIds: string[]): Promise<LeftOut> {
  const ignored = await pool.query<{ content_hash: string }>(
    `INSERT INTO ignored_library_files (user_id, content_hash)
     SELECT DISTINCT $1::uuid, content_hash FROM originals WHERE user_id = $1 AND capture_id = ANY($2::uuid[])
     ON CONFLICT DO NOTHING RETURNING content_hash`,
    [userId, captureIds],
  );
  const skipped = await pool.query<{ fingerprint: string }>(
    `INSERT INTO import_skipped_files (user_id, fingerprint, reason, name, size)
     SELECT DISTINCT ON (source_quick_hash) $1::uuid, source_quick_hash, 'no_animal', regexp_replace(ref, '^.*[/\\\\]', ''), file_size
       FROM originals WHERE user_id = $1 AND capture_id = ANY($2::uuid[]) AND source_quick_hash IS NOT NULL
     ON CONFLICT (user_id, fingerprint) DO NOTHING RETURNING fingerprint`,
    [userId, captureIds],
  );
  return {
    contentHashes: ignored.rows.map((r) => r.content_hash),
    fingerprints: skipped.rows.map((r) => r.fingerprint),
  };
}

const LeftOut = Type.Object(
  {
    contentHashes: Type.Array(Type.String({ minLength: 1 }), { maxItems: 20_000 }),
    fingerprints: Type.Array(Type.String({ minLength: 1 }), { maxItems: 20_000 }),
  },
  { description: "What Not wildlife recorded to leave their files out of later imports and scans" },
);
type LeftOut = Static<typeof LeftOut>;

export async function trashRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  /** RAW-only captures among these whose edit is a linked version: their RAW stays unless asked.
   *  Worked out for a whole purge before any of it is deleted, since deleting either side of a
   *  link deletes the link. */
  async function rawsKeptForEdits(captureIds: string[]): Promise<Set<string>> {
    const res = await pool.query<{ id: string }>(
      `SELECT c.id FROM unnest($1::uuid[]) AS c(id)
       WHERE NOT EXISTS (SELECT 1 FROM originals o WHERE o.capture_id = c.id AND o.kind <> 'raw')
         AND EXISTS (
           SELECT 1 FROM capture_versions cv
           JOIN originals o ON o.capture_id IN (cv.capture_id, cv.group_capture_id) AND o.kind <> 'raw'
           WHERE cv.state = 'linked' AND c.id IN (cv.capture_id, cv.group_capture_id))`,
      [captureIds],
    );
    return new Set(res.rows.map((r) => r.id));
  }

  // Permanent removal, after the retention window or when the trash is emptied. Managed files
  // are deleted (a RAW beside an edited original only if deleteRaw was chosen); linked files are
  // never touched.
  async function purgeCaptures(
    userId: string,
    items: Array<{ id: string; deleteRaw: boolean }>,
    keptRaws?: Set<string>,
  ): Promise<{ purged: number }> {
    if (items.length === 0) return { purged: 0 };
    keptRaws ??= await rawsKeptForEdits(items.map((i) => i.id));
    const requestedIds = items.map((i) => i.id);
    // captures_all, since trashed captures are invisible via the `captures` view.
    const capturesRes = await pool.query<{ id: string; species_id: string }>(
      `SELECT id, species_id FROM captures_all WHERE id = ANY($1::uuid[]) AND user_id = $2 AND deleted_at IS NOT NULL`,
      [requestedIds, userId],
    );
    if (capturesRes.rows.length === 0) return { purged: 0 };
    const found = new Set(capturesRes.rows.map((c) => c.id));
    const rawCaptureIds = items.filter((i) => i.deleteRaw && found.has(i.id)).map((i) => i.id);

    // A capture whose file is on a disconnected drive stays in the Trash so the file isn't
    // orphaned; the next purge retries it.
    const managedRes = await pool.query<{
      id: string;
      capture_id: string;
      kind: string;
      ref: string;
      volume_id: string | null;
      volume_relative_path: string | null;
    }>(
      `SELECT id, capture_id, kind, ref, volume_id, volume_relative_path FROM originals
       WHERE capture_id = ANY($1::uuid[]) AND managed = true
         AND (kind IN ('jpeg', 'video', 'audio') OR (kind = 'raw' AND (capture_id = ANY($2::uuid[])
           -- A RAW with no edited original beside it is the photo itself, so it goes with it,
           -- unless its edit is a linked version: then it stays, as one beside its edit would.
           OR (NOT EXISTS (SELECT 1 FROM originals o WHERE o.capture_id = originals.capture_id AND o.kind <> 'raw')
               AND NOT capture_id = ANY($3::uuid[])))))
         -- A file another photo still uses stays: two photos can point at one file.
         AND NOT EXISTS (SELECT 1 FROM originals other WHERE other.ref = originals.ref AND NOT other.capture_id = ANY($1::uuid[]))`,
      [[...found], rawCaptureIds, [...keptRaws]],
    );
    const originalFiles: Array<{ id: string; captureId: string; ref: string; path: string }> = [];
    const waitingForDrive = new Set<string>();
    const resolvedPaths = await resolveOriginalPaths(managedRes.rows);
    managedRes.rows.forEach((row, i) => {
      const resolved = resolvedPaths[i];
      if (resolved.path)
        originalFiles.push({ id: row.id, captureId: row.capture_id, ref: row.ref, path: resolved.path });
      else waitingForDrive.add(row.capture_id);
    });
    const captureIds = [...found].filter((id) => !waitingForDrive.has(id));
    if (captureIds.length === 0) return { purged: 0 };
    const filesToDelete = originalFiles.filter((f) => !waitingForDrive.has(f.captureId));
    const purgedCaptures = capturesRes.rows.filter((c) => !waitingForDrive.has(c.id));
    // Their copies on other drives, read before the rows go (original_copies goes with them).
    const kept = originalFiles.filter((f) => !waitingForDrive.has(f.captureId));
    const copies = await copiesOf(
      pool,
      kept.map((f) => f.id),
    );

    const photosRes = await pool.query<{ id: string; capture_id: string; display_path: string; thumb_path: string }>(
      `SELECT id, capture_id, display_path, thumb_path FROM photos WHERE capture_id = ANY($1::uuid[])`,
      [captureIds],
    );

    const recropSpecies: string[] = [];
    const movedSince: Array<{
      id: string;
      ref: string;
      volume_id: string | null;
      volume_relative_path: string | null;
    }> = [];
    const purgedIds = await withTransaction(async (client) => {
      // A purge runs for minutes: a photo restored since it was listed stays, files and all.
      const live = await client.query<{ id: string }>(
        `SELECT id FROM captures_all WHERE id = ANY($1::uuid[]) AND deleted_at IS NOT NULL FOR UPDATE`,
        [captureIds],
      );
      const stillTrashed = new Set(live.rows.map((r) => r.id));
      const captureIdsNow = captureIds.filter((id) => stillTrashed.has(id));
      if (captureIdsNow.length === 0) return stillTrashed;
      const photoIdsNow = photosRes.rows.filter((p) => stillTrashed.has(p.capture_id)).map((p) => p.id);
      // Fix up user_species before deleting: cover_photo_id's FK has no cascade, so affected
      // species are repointed at their newest remaining capture, or drop back to "unseen".
      const coversRes = await client.query<{ species_id: string; is_target: boolean }>(
        `SELECT species_id, is_target FROM user_species WHERE user_id = $1 AND cover_photo_id = ANY($2::uuid[])`,
        [userId, photoIdsNow],
      );
      for (const cover of coversRes.rows) {
        // A secondary (capture_species) tag on another capture is evidence for this species too.
        const remaining = await client.query<{ current_photo_id: string | null }>(
          `SELECT current_photo_id, taken_at, quality_rating FROM captures WHERE user_id = $1 AND species_id = $2 AND id <> ALL($3::uuid[])
           UNION ALL
           SELECT c.current_photo_id, c.taken_at, c.quality_rating FROM capture_species cs
             JOIN captures c ON c.id = cs.capture_id
             WHERE cs.species_id = $2 AND c.user_id = $1 AND c.id <> ALL($3::uuid[])
           ORDER BY quality_rating DESC NULLS LAST, taken_at DESC NULLS LAST LIMIT 1`,
          [userId, cover.species_id, captureIdsNow],
        );
        if (remaining.rows[0]?.current_photo_id) {
          await client.query(
            `UPDATE user_species SET cover_photo_id = $1, card_crop_x = NULL, card_crop_y = NULL, card_crop_size = NULL
             WHERE user_id = $2 AND species_id = $3`,
            [remaining.rows[0].current_photo_id, userId, cover.species_id],
          );
          recropSpecies.push(cover.species_id);
        } else if (cover.is_target) {
          // is_target is independent of photos, so only state, cover and crop are cleared.
          await client.query(
            `UPDATE user_species SET state = NULL, cover_photo_id = NULL, card_crop_x = NULL, card_crop_y = NULL,
               card_crop_size = NULL, best_quality = NULL WHERE user_id = $1 AND species_id = $2`,
            [userId, cover.species_id],
          );
        } else {
          await client.query(`DELETE FROM user_species WHERE user_id = $1 AND species_id = $2`, [
            userId,
            cover.species_id,
          ]);
        }
      }

      // albums.cover_photo_id has no ON DELETE either: repoint each affected album at its newest
      // remaining capture, or clear it.
      if (photoIdsNow.length > 0) {
        await client.query(
          `UPDATE albums a SET cover_photo_id = (
             SELECT c.current_photo_id FROM album_captures ac
               JOIN captures c ON c.id = ac.capture_id
               WHERE ac.album_id = a.id AND ac.capture_id <> ALL($3::uuid[]) AND c.current_photo_id IS NOT NULL
               ORDER BY c.quality_rating DESC NULLS LAST, c.taken_at DESC NULLS LAST LIMIT 1
           ), cover_crop_x = NULL, cover_crop_y = NULL, cover_crop_size = NULL
           WHERE a.user_id = $1 AND a.cover_photo_id = ANY($2::uuid[])`,
          [userId, photoIdsNow, captureIdsNow],
        );
      }

      // Where their files are as they go: a move into the library may have finished since they
      // were listed, and holding the rows makes a move still saving wait and then find them gone.
      const current = await client.query<{
        id: string;
        ref: string;
        volume_id: string | null;
        volume_relative_path: string | null;
      }>(`SELECT id, ref, volume_id, volume_relative_path FROM originals WHERE id = ANY($1::uuid[]) FOR UPDATE`, [
        originalFiles.map((f) => f.id),
      ]);
      movedSince.push(...current.rows.filter((r) => r.ref !== originalFiles.find((f) => f.id === r.id)?.ref));

      // captures_all again: DELETE FROM the view would filter out these trashed rows and delete
      // nothing.
      const deleted = await client.query<{ id: string }>(
        `DELETE FROM captures_all WHERE id = ANY($1::uuid[]) AND deleted_at IS NOT NULL RETURNING id`,
        [captureIdsNow],
      );
      const gone = new Set(deleted.rows.map((r) => r.id));

      // Deleting captures can remove the current best-rated photo for a species: recompute.
      const speciesIds = [...new Set(purgedCaptures.filter((c) => gone.has(c.id)).map((c) => c.species_id))];
      await client.query(
        `UPDATE user_species us SET best_quality = (
           SELECT MAX(quality_rating) FROM captures c WHERE c.user_id = $1 AND c.species_id = us.species_id
         ) WHERE us.user_id = $1 AND us.species_id = ANY($2::uuid[])`,
        [userId, speciesIds],
      );
      return gone;
    });
    if (purgedIds.size === 0) return { purged: 0 };
    const nowAt = await resolveOriginalPaths(movedSince);
    movedSince.forEach((row, i) => {
      const f = originalFiles.find((o) => o.id === row.id)!;
      f.ref = row.ref;
      f.path = nowAt[i].path ?? f.path;
    });
    invalidateUserVectors(userId);
    // A cover may have moved to another photo above: frame the card on the animal.
    for (const speciesId of recropSpecies) ensureDefaultCardCropLater(userId, speciesId);

    // Derivatives are Lifer's own files, safe to delete. Each unlink is independent so one
    // failure can't stop the rest.
    const files: string[] = [];
    for (const p of photosRes.rows.filter((r) => purgedIds.has(r.capture_id))) {
      files.push(
        p.display_path,
        p.thumb_path,
        path.join(APP_DATA_DIR, "medium", `${p.id}.webp`),
        path.join(APP_DATA_DIR, "phone", `${p.id}.webp`),
        path.join(APP_DATA_DIR, "video-preview", `${p.id}.mp4`),
        path.join(APP_DATA_DIR, "hdr", `${p.id}.jpg`),
        path.join(APP_DATA_DIR, "hdr", `${p.id}.source`),
      );
    }
    for (const file of files) await removeFileQuietly(file);
    // A file shared with a photo restored meanwhile is still in use.
    const purgedFiles = filesToDelete.filter((f) => purgedIds.has(f.captureId));
    const stillUsed = await pool.query<{ ref: string }>(
      `SELECT DISTINCT ref FROM originals WHERE ref = ANY($1::text[])`,
      [purgedFiles.map((f) => f.ref)],
    );
    const inUse = new Set(stillUsed.rows.map((r) => r.ref));
    for (const file of purgedFiles.filter((f) => !inUse.has(f.ref)).map((f) => f.path)) {
      await removeFileQuietly(file);
      await removeSidecarIfUnshared(file);
      if (isInside(file, ORIGINALS_DIR)) {
        await removeEmptyDirsUpward(path.dirname(file), ORIGINALS_DIR).catch((err) =>
          app.log.warn({ err, file }, "Couldn't tidy an empty library folder"),
        );
      }
    }

    // A copy goes only once its file is gone for good; one whose file couldn't be removed stays.
    const gone = new Set(kept.filter((f) => !existsSync(f.path)).map((f) => f.id));
    await queueCopyRemovals(
      pool,
      copies.filter((c) => gone.has(c.original_id)),
      false,
    ).catch((err: unknown) => app.log.warn({ err }, "Couldn't queue a purged photo's copies for removal"));

    return { purged: purgedIds.size };
  }

  async function removeSidecarIfUnshared(file: string): Promise<void> {
    for (const sidecar of await unsharedSidecars(file, metadataGoesInFile(file))) await removeFileQuietly(sidecar);
  }

  function isInside(file: string, dir: string): boolean {
    return canonicalPath(file) !== canonicalPath(dir) && isWithinResolved(dir, file);
  }

  async function removeFileQuietly(file: string | null): Promise<void> {
    if (!file) return;
    try {
      await removeOriginal(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT")
        app.log.warn({ err, file }, "Couldn't delete a purged file");
    }
  }

  // Purges in chunks; a failed chunk is retried one capture at a time so one bad row can't
  // block the rest.
  async function purgeManyCaptures(userId: string, items: Array<{ id: string; deleteRaw: boolean }>): Promise<number> {
    const CHUNK = 500;
    let purged = 0;
    const keptRaws = await rawsKeptForEdits(items.map((i) => i.id));
    for (let i = 0; i < items.length; i += CHUNK) {
      const chunk = items.slice(i, i + CHUNK);
      try {
        purged += (await purgeCaptures(userId, chunk, keptRaws)).purged;
      } catch (err) {
        app.log.warn({ err }, "Batch purge failed, retrying one at a time");
        for (const item of chunk) {
          try {
            purged += (await purgeCaptures(userId, [item], keptRaws)).purged;
          } catch (itemErr) {
            app.log.error({ err: itemErr, captureId: item.id }, "Failed to purge a trashed capture");
          }
        }
      }
    }
    return purged;
  }

  app.delete(
    "/captures/:id",
    {
      preValidation: requireAuth,
      config: notFoundOnInvalidId("Capture not found"),
      schema: {
        params: IdParams,
        querystring: Type.Object({ deleteRaw: Flag("1 to also delete the RAW file when the trash is purged") }),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const { deleted } = await trashCaptures(request.user!.id, [request.params.id], request.query.deleteRaw === "1");
      if (deleted.length === 0) return reply.code(404).send({ error: "Capture not found" });
      return { ok: true };
    },
  );

  // Multi-select delete. deleteRaw applies to the whole batch.
  const MAX_BATCH_TRASH = 5000;
  app.post(
    "/captures/batch-delete",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            captureIds: Type.Array(Uuid(), { minItems: 1, maxItems: MAX_BATCH_TRASH }),
            deleteRaw: Type.Optional(Type.Boolean()),
            notWildlife: Type.Optional(
              Type.Boolean({
                description: "Not wildlife: their files are also left out of later imports and library scans",
              }),
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            deleted: Type.Integer(),
            notFound: Type.Integer(),
            trashedIds: Type.Array(Uuid(), { description: "Every photo moved to Trash, versions included, for Undo" }),
            leftOut: Type.Optional(LeftOut),
          }),
        ),
      },
    },
    async (request) => {
      const { captureIds, deleteRaw, notWildlife } = request.body;
      const userId = request.user!.id;
      const unique = [...new Set(captureIds)];
      const { deleted, trashedIds } = await trashCaptures(userId, unique, !!deleteRaw);
      // Already in Trash: a failed record mustn't hide that, or the page loses its Undo.
      const leftOut = notWildlife
        ? await rememberNotWildlife(userId, trashedIds).catch((err: unknown) => {
            request.log.warn({ err }, "Couldn't record photos as not wildlife");
            return undefined;
          })
        : undefined;
      return { deleted: deleted.length, notFound: unique.length - deleted.length, trashedIds, leftOut };
    },
  );

  // Keeps one request one quick transaction; the web sends a bigger selection in chunks.
  const MAX_BATCH_RESTORE = 500;

  // Trashed Photos (Settings), newest first. Reads captures_all, since the `captures` view
  // hides trashed rows.
  const TRASH_RETENTION_DAYS = 7;
  // No response schema: the trash page reads these rows as they are.
  app.get("/trash", { preValidation: requireAuth, schema: { response: replies(TrashList) } }, async (request) => {
    const userId = request.user!.id;
    const res = await pool.query<{
      id: string;
      species_id: string;
      common_name: string | null;
      scientific_name: string;
      deleted_at: string;
      pending_delete_raw: boolean;
      photo_id: string | null;
      width: number | null;
      height: number | null;
      has_raw_original: boolean;
      photo_kind: "image" | "video" | "audio" | null;
      duration_seconds: number | null;
      original_kind: string | null;
    }>(
      `SELECT c.id, c.species_id, s.common_name, s.scientific_name, c.deleted_at, c.pending_delete_raw,
              c.current_photo_id AS photo_id, p.width, p.height, p.kind AS photo_kind, p.duration_seconds,
              EXISTS (SELECT 1 FROM originals o WHERE o.capture_id = c.id AND o.kind = 'raw') AS has_raw_original,
              o.kind AS original_kind
       FROM captures_all c
       JOIN species s ON s.id = c.species_id
       LEFT JOIN photos p ON p.id = c.current_photo_id
       -- One original per capture, preferring the jpeg (same tiebreak as GALLERY_ITEM_JOINS).
       LEFT JOIN LATERAL (
         SELECT * FROM originals lo WHERE lo.capture_id = c.id ORDER BY (lo.kind = 'jpeg') DESC LIMIT 1
       ) o ON true
       WHERE c.user_id = $1 AND c.deleted_at IS NOT NULL
         -- A version trashed with its photo comes back with it, so it isn't a tile of its own.
         AND NOT EXISTS (
           SELECT 1 FROM capture_versions cv JOIN captures_all g ON g.id = cv.group_capture_id
           WHERE cv.capture_id = c.id AND cv.state = 'linked' AND g.deleted_at = c.deleted_at)
       ORDER BY c.deleted_at DESC`,
      [userId],
    );
    return {
      retentionDays: TRASH_RETENTION_DAYS,
      items: res.rows.map((r) => ({
        captureId: r.id,
        speciesId: r.species_id,
        speciesName: r.common_name ?? r.scientific_name,
        deletedAt: r.deleted_at,
        pendingDeleteRaw: r.pending_delete_raw,
        photoId: r.photo_id,
        width: r.width,
        height: r.height,
        hasRawOriginal: r.has_raw_original,
        kind: r.photo_kind ?? "image",
        durationSeconds: r.duration_seconds,
        originalKind: r.original_kind,
        purgesAt: new Date(new Date(r.deleted_at).getTime() + TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString(),
      })),
    };
  });

  // The web app sends `{}`, so no body schema: there's nothing in it to read.
  app.post(
    "/trash/:id/restore",
    {
      preValidation: requireAuth,
      config: notFoundOnInvalidId("Not in trash"),
      schema: { params: IdParams, response: replies(Ok) },
    },
    async (request, reply) => {
      const restored = await restoreCaptures(request.user!.id, [request.params.id]);
      if (restored.length === 0) return reply.code(404).send({ error: "Not in trash" });
      return { ok: true };
    },
  );

  // Multi-select restore. Ids not in the caller's Trash are skipped.
  app.post(
    "/trash/restore",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            captureIds: Type.Array(Uuid(), { minItems: 1, maxItems: MAX_BATCH_RESTORE }),
            leftOut: Type.Optional(LeftOut),
          },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ restored: Type.Integer(), skipped: Type.Integer() })),
      },
    },
    async (request) => {
      const captureIds = [...new Set(request.body.captureIds)];
      const userId = request.user!.id;
      const restored = (await restoreCaptures(userId, captureIds)).length;
      // Undoing Not wildlife: its files may be imported again.
      const { leftOut } = request.body;
      if (leftOut) {
        await pool.query(`DELETE FROM ignored_library_files WHERE user_id = $1 AND content_hash = ANY($2)`, [
          userId,
          leftOut.contentHashes,
        ]);
        await pool.query(`DELETE FROM import_skipped_files WHERE user_id = $1 AND fingerprint = ANY($2)`, [
          userId,
          leftOut.fingerprints,
        ]);
      }
      return { restored, skipped: captureIds.length - restored };
    },
  );

  // Purges the whole trash now, whatever its age.
  app.post(
    "/trash/empty",
    { preValidation: requireAuth, schema: { response: replies(Type.Object({ purged: Type.Integer() })) } },
    async (request) => {
      const userId = request.user!.id;
      const res = await pool.query<{ id: string; pending_delete_raw: boolean }>(
        `SELECT id, pending_delete_raw FROM captures_all WHERE user_id = $1 AND deleted_at IS NOT NULL`,
        [userId],
      );
      const purged = await purgeManyCaptures(
        userId,
        res.rows.map((r) => ({ id: r.id, deleteRaw: r.pending_delete_raw })),
      );
      const { purgeRedundantCopies } = await import("../integrations/lightroom/inBoth.js");
      await purgeRedundantCopies(new Date(), userId);
      return { purged };
    },
  );

  // Purges every user's trash past its retention window, at startup and then daily.
  async function sweepExpiredTrash(): Promise<void> {
    const cutoff = new Date(Date.now() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const res = await pool.query<{ id: string; user_id: string; pending_delete_raw: boolean }>(
      `SELECT id, user_id, pending_delete_raw FROM captures_all WHERE deleted_at IS NOT NULL AND deleted_at < $1`,
      [cutoff],
    );
    const byUser = new Map<string, Array<{ id: string; deleteRaw: boolean }>>();
    for (const row of res.rows) {
      const list = byUser.get(row.user_id) ?? [];
      list.push({ id: row.id, deleteRaw: row.pending_delete_raw });
      byUser.set(row.user_id, list);
    }
    for (const [userId, items] of byUser) await purgeManyCaptures(userId, items);
    if (res.rows.length > 0) app.log.info(`[trash] purged ${res.rows.length} expired capture(s)`);
    // Lifer's own copies of photos now linked to Lightroom's files wait out the same window.
    const { purgeRedundantCopies } = await import("../integrations/lightroom/inBoth.js");
    await purgeRedundantCopies(cutoff);
  }
  const TRASH_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
  sweepExpiredTrash().catch((err) => app.log.warn({ err }, "Initial trash sweep failed"));
  setInterval(
    () => sweepExpiredTrash().catch((err) => app.log.warn({ err }, "Trash sweep failed")),
    TRASH_SWEEP_INTERVAL_MS,
  );
}
