// Photos in both Lifer and a Lightroom catalogue: whether Lifer's file is Lightroom's own, a copy
// of it, or only probably the same photo, and the fixes the user picks on the catalogue import
// page. Each fix is one batch Undo reverses. Lightroom's files are never written or deleted.
import { stat } from "node:fs/promises";
import { pool, withTransaction } from "@lifer/core/db.js";
import { mapWithConcurrency } from "@lifer/core/lib/concurrency.js";
import { log } from "@lifer/core/lib/log.js";
import { syncAlbumIndexForCaptures } from "../../albums/albumIndex.js";
import { restoreCaptures, trashCaptures } from "../../captures/trash.js";
import type { JobContext } from "../../lib/job.js";
import { removeOriginal } from "../../lib/originalsWrite.js";
import { syncCollectedState } from "../../lib/userSpecies.js";
import { quickHash } from "../../movedPhotos/fingerprint.js";
import { applyRelinks, undoBatch } from "../../movedPhotos/relink.js";
import { resolveOriginalPaths } from "../../storageVolumes/resolve.js";
import { computeContentHash } from "../../uploads/fileFingerprint.js";
import { linkPhotos, unlinkPhotos } from "./apply.js";
import { choiceKey, loadChoices, pathKey } from "./catalog.js";
import type { ChangeSet, InBoth, InBothKind } from "./types.js";

const CHECKS_AT_ONCE = 4;

type Ctx = JobContext<unknown, { processed: number | null }>;

// Per Lightroom file as it is now, so a re-read doesn't hash it again.
const sums = new Map<string, { quick?: Promise<string>; sha?: Promise<string> }>();

/** Whether Lightroom's file has the content Lifer's has; null when it isn't on disk. */
async function sameContent(file: string, lifer: NonNullable<InBoth["check"]>): Promise<boolean | null> {
  const s = await stat(file).catch(() => null);
  if (!s?.isFile()) return null;
  const key = `${file}|${s.size}|${s.mtimeMs}`;
  const sum = sums.get(key) ?? {};
  sums.set(key, sum);
  // The quick hash (size and both ends) where Lifer has one, as moved photos are found; else every byte.
  if (lifer.quickHash) return (await (sum.quick ??= quickHash(file, s.size))) === lifer.quickHash;
  return (await (sum.sha ??= computeContentHash(file))) === lifer.contentHash;
}

/** Sorts the photos matched by name and time only: copies, Lightroom's drive away, or unsure. */
export async function checkCopies(ctx: Ctx, userId: string, cs: ChangeSet): Promise<void> {
  const pending = cs.inBoth.filter((b) => b.kind === "pending");
  if (pending.length === 0) return;
  const choices = await loadChoices(userId);
  let processed = 0;
  ctx.update({ phase: "checking", processed, total: pending.length });
  await mapWithConcurrency(pending, CHECKS_AT_ONCE, async (b) => {
    ctx.throwIfCancelled();
    const said = choices.get(choiceKey(b.catalogPath, b.captureId));
    const same = said === "keep" ? true : await sameContent(b.lrPath, b.check!).catch(() => false);
    b.kind = said === "keep" ? "kept" : same === null ? "offline" : same || said === "same" ? "copy" : "unsure";
    delete b.check;
    ctx.update({ processed: ++processed });
  });
}

export const IN_BOTH_ACTIONS = ["useLightroom", "keepLifer", "same", "different", "merge", "separate"] as const;
export type InBothAction = (typeof IN_BOTH_ACTIONS)[number];

// The photos each action is for.
const FOR: Record<InBothAction, InBothKind[]> = {
  useLightroom: ["copy"],
  keepLifer: ["copy", "offline"],
  same: ["unsure"],
  different: ["unsure"],
  merge: ["double"],
  separate: ["double"],
};

interface ManagedCopy {
  originalId: string;
  ref: string;
  volumeId: string | null;
  volumeRel: string | null;
}

interface Merged {
  keep: string;
  dups: string[];
  albums: string[];
  species: string[];
  tags: string[] | null;
}

interface Undo {
  managed?: ManagedCopy[];
  merges?: Merged[];
  /** Captures the relink first linked to the catalogue for sync. */
  links?: { catalogUuid: string; captureIds: string[] };
}

export interface InBothResult {
  action: InBothAction;
  count: number;
  /** Null when nothing changed. */
  batchId: string | null;
}

async function newBatch(userId: string, undo: Undo, relinkBatchId: string | null = null): Promise<string> {
  const res = await pool.query<{ id: string }>(
    `INSERT INTO lightroom_in_both_batches (user_id, relink_batch_id, undo) VALUES ($1, $2, $3) RETURNING id`,
    [userId, relinkBatchId, JSON.stringify(undo)],
  );
  return res.rows[0].id;
}

/** Lifer owns its copies again, where an original still points at one. */
async function ownAgain(copies: ManagedCopy[]): Promise<void> {
  if (copies.length === 0) return;
  await pool.query(
    `UPDATE originals o SET managed = true FROM jsonb_to_recordset($1::jsonb) AS v("originalId" uuid, ref text)
     WHERE o.id = v."originalId" AND o.ref = v.ref`,
    [JSON.stringify(copies)],
  );
}

/** Points each copy's original at Lightroom's file; Lifer's own copy waits out the Trash window. */
async function useLightroomFiles(
  userId: string,
  items: InBoth[],
  catalogUuid: string | null | undefined,
): Promise<InBothResult> {
  const now = await pool.query<{
    id: string;
    ref: string;
    volume_id: string | null;
    volume_relative_path: string | null;
  }>(`SELECT id, ref, volume_id, volume_relative_path FROM originals WHERE id = ANY($1::uuid[]) AND user_id = $2`, [
    items.map((b) => b.originalId),
    userId,
  ]);
  const byId = new Map(now.rows.map((r) => [r.id, r]));
  const live: InBoth[] = [];
  for (const b of items)
    if (byId.get(b.originalId)?.ref === b.path && (await stat(b.lrPath).catch(() => null))?.isFile()) live.push(b);
  const managed: ManagedCopy[] = live
    .filter((b) => b.managed)
    .map((b) => ({
      originalId: b.originalId,
      ref: b.path,
      volumeId: byId.get(b.originalId)!.volume_id,
      volumeRel: byId.get(b.originalId)!.volume_relative_path,
    }));
  // Lightroom's file is the user's: Lifer gives up owning the original before pointing it there,
  // so a stop in between leaves a spare copy, never a Lightroom file Lifer would delete.
  await pool.query(`UPDATE originals SET managed = false WHERE id = ANY($1::uuid[]) AND user_id = $2`, [
    managed.map((m) => m.originalId),
    userId,
  ]);
  let relinked: { batchId: string; count: number };
  try {
    relinked = await applyRelinks(
      userId,
      live.map((b) => ({
        originalId: b.originalId,
        captureId: b.captureId,
        oldRef: b.path,
        oldVolumeId: byId.get(b.originalId)!.volume_id,
        oldVolumeRel: byId.get(b.originalId)!.volume_relative_path,
        newRef: b.lrPath,
      })),
      { announced: true },
    );
  } finally {
    // Any that didn't move (changed meanwhile) still point at Lifer's copy.
    await ownAgain(managed);
  }
  if (relinked.count === 0) return { action: "useLightroom", count: 0, batchId: null };
  const rows = live.flatMap((b) =>
    b.imageUuid ? [{ captureId: b.captureId, imageUuid: b.imageUuid, path: b.catalogPath }] : [],
  );
  const links = catalogUuid
    ? { catalogUuid, captureIds: await linkPhotos(pool, userId, catalogUuid, rows) }
    : undefined;
  return {
    action: "useLightroom",
    count: relinked.count,
    batchId: await newBatch(userId, { managed, links }, relinked.batchId),
  };
}

/** Folds each double into its first capture: albums, species and tags kept, the others to Trash. */
async function mergeDoubles(userId: string, items: InBoth[]): Promise<InBothResult> {
  const merges: Merged[] = [];
  await withTransaction(async (client) => {
    for (const b of items) {
      const dups = b.others.map((o) => o.captureId).filter((id) => id !== b.captureId);
      if (dups.length === 0) continue;
      const albums = await client.query<{ album_id: string }>(
        `INSERT INTO album_captures (album_id, capture_id, added_at)
         SELECT album_id, $1, min(added_at) FROM album_captures WHERE capture_id = ANY($2::uuid[]) GROUP BY album_id
         ON CONFLICT DO NOTHING RETURNING album_id`,
        [b.captureId, dups],
      );
      // Every species marked on a double becomes one on the photo kept.
      const species = await client.query<{ species_id: string }>(
        `INSERT INTO capture_species (capture_id, species_id)
         SELECT $1, s.species_id FROM (
           SELECT species_id FROM captures_all WHERE id = ANY($2::uuid[]) AND user_id = $3
           UNION SELECT species_id FROM capture_species WHERE capture_id = ANY($2::uuid[])
         ) s
         WHERE s.species_id <> (SELECT species_id FROM captures_all WHERE id = $1)
         ON CONFLICT DO NOTHING RETURNING species_id`,
        [b.captureId, dups, userId],
      );
      const tagRows = await client.query<{ id: string; tags: string[] }>(
        `SELECT id, tags FROM captures_all WHERE id = ANY($1::uuid[]) AND user_id = $2`,
        [[b.captureId, ...dups], userId],
      );
      const old = tagRows.rows.find((r) => r.id === b.captureId)?.tags ?? [];
      const seen = new Set(old.map((t) => t.toLowerCase()));
      const added = tagRows.rows
        .flatMap((r) => r.tags)
        .filter((t) => !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
      if (added.length > 0)
        await client.query(`UPDATE captures_all SET tags = $2 WHERE id = $1`, [b.captureId, [...old, ...added]]);
      merges.push({
        keep: b.captureId,
        dups,
        albums: albums.rows.map((r) => r.album_id),
        species: species.rows.map((r) => r.species_id),
        tags: added.length > 0 ? old : null,
      });
    }
    await syncCollectedState(
      client,
      userId,
      merges.map((m) => m.keep),
    );
  });
  if (merges.length === 0) return { action: "merge", count: 0, batchId: null };
  await trashCaptures(
    userId,
    merges.flatMap((m) => m.dups),
    false,
  );
  await syncAlbumIndexForCaptures(merges.map((m) => m.keep)).catch((err: unknown) =>
    log.warn({ err }, "[lightroom] album records"),
  );
  return { action: "merge", count: merges.length, batchId: await newBatch(userId, { merges }) };
}

/** Remembers the user's answer for each photo, so it isn't asked again. */
async function remember(userId: string, action: InBothAction, items: InBoth[]): Promise<InBothResult> {
  const choice = { keepLifer: "keep", same: "same", different: "different", separate: "separate" }[
    action as "keepLifer"
  ];
  const rows =
    action === "separate"
      ? items.flatMap((b) => b.others.map((o) => ({ lr: pathKey(b.catalogPath), capture: o.captureId })))
      : items.map((b) => ({ lr: pathKey(b.catalogPath), capture: b.captureId }));
  if (rows.length === 0) return { action, count: 0, batchId: null };
  const batchId = await newBatch(userId, {});
  await pool.query(
    `INSERT INTO lightroom_in_both_choices (user_id, lr_path, capture_id, choice, batch_id)
     SELECT $1, v.lr, v.capture, $3, $4 FROM jsonb_to_recordset($2::jsonb) AS v(lr text, capture uuid)
     JOIN captures_all c ON c.id = v.capture AND c.user_id = $1
     ON CONFLICT (user_id, lr_path, capture_id) DO UPDATE SET choice = EXCLUDED.choice, batch_id = EXCLUDED.batch_id`,
    [userId, JSON.stringify(rows), choice, batchId],
  );
  return { action, count: items.length, batchId };
}

/** Runs one action over the photos it is for, or only those of `captureIds`. */
export async function actOnInBoth(
  userId: string,
  cs: ChangeSet,
  action: InBothAction,
  captureIds?: string[],
): Promise<InBothResult> {
  const only = captureIds && new Set(captureIds);
  const items = cs.inBoth.filter((b) => FOR[action].includes(b.kind) && (!only || only.has(b.captureId)));
  if (items.length === 0) return { action, count: 0, batchId: null };
  if (action === "useLightroom") return useLightroomFiles(userId, items, cs.catalogUuid);
  if (action === "merge") return mergeDoubles(userId, items);
  return remember(userId, action, items);
}

/** Reverses one batch, unless its copies are already gone. False when there's nothing to undo. */
export async function undoInBoth(userId: string, batchId: string): Promise<boolean> {
  const res = await pool.query<{ relink_batch_id: string | null; undo: Undo }>(
    `UPDATE lightroom_in_both_batches SET undone_at = now()
     WHERE id = $1 AND user_id = $2 AND undone_at IS NULL AND purged_at IS NULL
     RETURNING relink_batch_id, undo`,
    [batchId, userId],
  );
  const b = res.rows[0];
  if (!b) return false;
  if (b.relink_batch_id) await undoBatch(userId, b.relink_batch_id);
  await ownAgain(b.undo.managed ?? []);
  await unlinkPhotos(pool, userId, b.undo.links);
  for (const m of b.undo.merges ?? []) {
    // The doubles first, so their species stay on the life list while the kept photo lets go.
    await restoreCaptures(userId, m.dups);
    await pool.query(`DELETE FROM album_captures WHERE capture_id = $1 AND album_id = ANY($2::uuid[])`, [
      m.keep,
      m.albums,
    ]);
    await pool.query(`DELETE FROM capture_species WHERE capture_id = $1 AND species_id = ANY($2::uuid[])`, [
      m.keep,
      m.species,
    ]);
    if (m.tags) await pool.query(`UPDATE captures_all SET tags = $2 WHERE id = $1`, [m.keep, m.tags]);
    await syncCollectedState(pool, userId, [m.keep, ...m.dups]);
  }
  if (b.undo.merges?.length)
    await syncAlbumIndexForCaptures(b.undo.merges.map((m) => m.keep)).catch((err: unknown) =>
      log.warn({ err }, "[lightroom] album records"),
    );
  await pool.query(`DELETE FROM lightroom_in_both_choices WHERE batch_id = $1`, [batchId]);
  return true;
}

/** Deletes Lifer's copies that batches made redundant once they are older than `before`. A copy an
 *  original points at again stays; a batch whose drive is away waits for the next sweep. */
export async function purgeRedundantCopies(before: Date, userId?: string): Promise<number> {
  const res = await pool.query<{ id: string; undo: Undo }>(
    `SELECT id, undo FROM lightroom_in_both_batches
     WHERE undone_at IS NULL AND purged_at IS NULL AND created_at < $1 AND undo ? 'managed'
       AND ($2::uuid IS NULL OR user_id = $2)`,
    [before, userId ?? null],
  );
  let removed = 0;
  for (const batch of res.rows) {
    const copies = batch.undo.managed ?? [];
    const where = await resolveOriginalPaths(
      copies.map((c) => ({ ref: c.ref, volume_id: c.volumeId, volume_relative_path: c.volumeRel })),
    );
    if (where.some((w) => !w.path)) continue;
    const claimed = await pool.query(
      `UPDATE lightroom_in_both_batches SET purged_at = now() WHERE id = $1 AND undone_at IS NULL AND purged_at IS NULL`,
      [batch.id],
    );
    if (!claimed.rowCount) continue;
    const used = await pool.query<{ ref: string }>(`SELECT ref FROM originals WHERE ref = ANY($1::text[])`, [
      copies.map((c) => c.ref),
    ]);
    const stillUsed = new Set(used.rows.map((r) => r.ref));
    for (const [i, c] of copies.entries()) {
      if (stillUsed.has(c.ref)) continue;
      await removeOriginal(where[i].path!).catch((err: unknown) => log.warn({ err }, "[lightroom] copy not removed"));
      removed++;
    }
  }
  return removed;
}
