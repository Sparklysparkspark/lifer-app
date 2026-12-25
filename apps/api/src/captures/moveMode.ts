// Moving photos to another mode: a General photo that shows a bird, or a Wildlife one that's
// really a family snap. To the life list a move out of Wildlife is like a trash and a move in like
// a restore; the species a photo had is kept (wildlife_species_id) so moving back restores it.
// A version group moves as one, its files follow through the filing queue, and Undo puts back
// rows, covers and files in one step.
// shortcut: undo steps are held in memory for an hour, so a restart drops them; persist if that matters.
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Mode } from "@lifer/shared";
import { withTransaction } from "@lifer/core/db.js";
import { createLimiter } from "@lifer/core/lib/concurrency.js";
import { log } from "@lifer/core/lib/log.js";
import { invalidateUserVectors } from "@lifer/core/species/embeddings.js";
import { ensureDefaultCardCropLater } from "../collection/defaultCardCrop.js";
import { createJob } from "../lib/job.js";
import { userModes } from "../lib/modes.js";
import {
  followFirstCollected,
  repointCoversOffTrashedCaptures,
  restoreCoversForCaptures,
  syncCollectedState,
} from "../lib/userSpecies.js";
import { refileCapture } from "../uploads/managedFolders.js";
import { syncCaptureXmpSidecarsLogged } from "../uploads/xmpSidecarSync.js";
import { takenAtLocal } from "./takenAtLocal.js";

/** Up to this many photos move at once; more run as a background job. */
export const SYNC_MOVE_MAX = 5000;
export const MOVE_MAX = 200_000;
const UNDO_MS = 60 * 60_000;

export class MoveModeError extends Error {
  constructor(
    message: string,
    readonly code: "mode_off" | "species_required" | "unknown_species",
  ) {
    super(message);
  }
}

interface Row {
  id: string;
  domain: Mode;
  species_id: string | null;
  wildlife_species_id: string | null;
  identification_state: string | null;
  suggestion_percent: number | null;
}
interface Cover {
  species_id: string;
  cover_photo_id: string;
  card_crop_x: string | null;
  card_crop_y: string | null;
  card_crop_size: string | null;
}
interface UndoStep {
  userId: string;
  before: Row[];
  covers: Cover[];
  heads: string[];
  /** The move's own file work, which Undo's waits for so its writes and refiles land last. */
  following: Promise<void>;
  expires: number;
}

const undoSteps = new Map<string, UndoStep>();

const ROW_COLUMNS = `c.id, c.domain, c.species_id, c.wildlife_species_id, c.identification_state, c.suggestion_percent`;

// One user's moves (and reassigns) run in turn: their user_species updates would otherwise deadlock.
const lockUser = (client: PoolClient, userId: string) =>
  client.query(`SELECT pg_advisory_xact_lock(hashtext('reassign:' || $1))`, [userId]);

/** Writes `next` over the rows now `before` (same ids), and keeps the life list, first dates and
 *  covers in step: rows leaving Wildlife count like trashed ones, rows entering like restored ones.
 *  Returns the covers taken off leaving photos (for Undo) and the species that need framing. */
async function applyRows(
  client: PoolClient,
  userId: string,
  before: Row[],
  next: Row[],
): Promise<{ covers: Cover[]; recrop: string[] }> {
  const wasWild = new Map(before.map((r) => [r.id, r.domain === "wildlife"]));
  const leaving = next.filter((r) => wasWild.get(r.id) && r.domain !== "wildlife").map((r) => r.id);
  const entering = next.filter((r) => !wasWild.get(r.id) && r.domain === "wildlife").map((r) => r.id);

  // The species leaving photos counted for, with the day each was photographed, before they lose it.
  const left = await client.query<{ species_id: string; day: string | null }>(
    `SELECT e.species_id, ${takenAtLocal("c")}::date::text AS day FROM captures_all c
     CROSS JOIN LATERAL (SELECT c.species_id UNION SELECT cs.species_id FROM capture_species cs WHERE cs.capture_id = c.id) e
     WHERE c.id = ANY($1::uuid[]) AND e.species_id IS NOT NULL`,
    [leaving],
  );
  const covers = (
    await client.query<Cover>(
      `SELECT us.species_id, us.cover_photo_id, us.card_crop_x, us.card_crop_y, us.card_crop_size
         FROM user_species us JOIN photos p ON p.id = us.cover_photo_id
        WHERE us.user_id = $1 AND p.capture_id = ANY($2::uuid[])`,
      [userId, leaving],
    )
  ).rows;

  await client.query(
    `UPDATE captures_all c SET domain = v.domain, species_id = v.species_id, wildlife_species_id = v.kept,
            identification_state = v.state, suggestion_percent = v.pct
       FROM unnest($1::uuid[], $2::text[], $3::uuid[], $4::uuid[], $5::text[], $6::int[]) AS v(id, domain, species_id, kept, state, pct)
      WHERE c.id = v.id AND c.user_id = $7`,
    [
      next.map((r) => r.id),
      next.map((r) => r.domain),
      next.map((r) => r.species_id),
      next.map((r) => r.wildlife_species_id),
      next.map((r) => r.identification_state),
      next.map((r) => r.suggestion_percent),
      userId,
    ],
  );

  const recrop: string[] = [];
  if (leaving.length > 0) {
    await syncCollectedState(client, userId, [], [...new Set(left.rows.map((r) => r.species_id))]);
    const dated = left.rows.filter((r) => r.day);
    await followFirstCollected(
      client,
      userId,
      dated.map((r) => r.species_id),
      dated.map((r) => r.day!),
    );
    recrop.push(...(await repointCoversOffTrashedCaptures(client, userId, leaving)));
  }
  if (entering.length > 0) {
    await syncCollectedState(client, userId, entering);
    recrop.push(...(await restoreCoversForCaptures(client, userId, entering)));
  }
  return { covers, recrop };
}

// Files follow in the background: Lifer's species keywords leave (or come back to) the sidecars and
// embedded metadata, then each group's managed files are re-filed by their new mode's layout.
const following = new Set<Promise<void>>();
function followFiles(userId: string, ids: string[], heads: string[], after?: Promise<void>): Promise<void> {
  invalidateUserVectors(userId);
  const limit = createLimiter(4);
  const headSet = new Set(heads);
  const run = (async () => {
    await after;
    for (const id of ids) if (!headSet.has(id)) await limit(() => syncCaptureXmpSidecarsLogged(userId, id));
    await Promise.all(
      heads.map((id) =>
        limit(async () => {
          await syncCaptureXmpSidecarsLogged(userId, id);
          await refileCapture(userId, id).catch((err) =>
            log.warn(
              { captureId: id, err: err instanceof Error ? err.message : err },
              "Couldn't re-file a moved photo",
            ),
          );
        }),
      ),
    );
  })();
  following.add(run);
  const done = () => void following.delete(run);
  run.then(done, done);
  return run;
}

/** Waits for every move's file work to finish, for tests. */
export async function modeMoveFilesSettled(): Promise<void> {
  while (following.size > 0) await Promise.allSettled([...following]);
}

function remember(step: Omit<UndoStep, "expires">): string {
  const now = Date.now();
  for (const [token, s] of undoSteps) if (s.expires < now) undoSteps.delete(token);
  const token = randomUUID();
  undoSteps.set(token, { ...step, expires: now + UNDO_MS });
  return token;
}

/** Moves this user's photos, with their whole version groups, into `target`. Into Wildlife each
 *  takes `speciesId`, or when that's absent the species it had before it left Wildlife. Returns how
 *  many moved and a token that undoes the move once, for an hour (null when nothing moved). */
export async function moveToMode(
  userId: string,
  captureIds: string[],
  target: Mode,
  speciesId: string | null = null,
): Promise<{ moved: number; undoToken: string | null }> {
  const modes = await userModes(userId);
  if (!modes.includes(target)) throw new MoveModeError("That mode is off", "mode_off");

  const result = await withTransaction(async (client) => {
    if (speciesId && !(await client.query(`SELECT 1 FROM species WHERE id = $1`, [speciesId])).rowCount)
      throw new MoveModeError("Unknown species", "unknown_species");
    await lockUser(client, userId);
    // Each photo's group: the group's photo and every version linked under it, hidden ones included.
    const res = await client.query<Row & { head: boolean }>(
      `WITH heads AS (
         SELECT COALESCE(v.group_capture_id, s.id) AS id FROM unnest($1::uuid[]) AS s(id)
         LEFT JOIN capture_versions v ON v.capture_id = s.id AND v.state = 'linked'
       )
       SELECT ${ROW_COLUMNS}, NOT EXISTS (
                SELECT 1 FROM capture_versions m WHERE m.capture_id = c.id AND m.state = 'linked') AS head
         FROM captures_all c
        WHERE c.user_id = $2 AND c.deleted_at IS NULL
          AND (c.id IN (SELECT id FROM heads)
               OR c.id IN (SELECT capture_id FROM capture_versions
                            WHERE state = 'linked' AND group_capture_id IN (SELECT id FROM heads)))
        ORDER BY c.id
          FOR UPDATE OF c`,
      [captureIds, userId],
    );
    if (res.rows.some((r) => !modes.includes(r.domain)))
      throw new MoveModeError("Photos in a mode that's off can't move", "mode_off");
    const before = res.rows.filter((r) => r.domain !== target);
    if (before.length === 0) return null;
    const next = before.map((r): Row => {
      if (target !== "wildlife")
        return { ...r, domain: target, species_id: null, wildlife_species_id: r.species_id ?? r.wildlife_species_id };
      const species = speciesId ?? r.wildlife_species_id;
      if (!species) throw new MoveModeError("Choose the species to move these photos to Wildlife", "species_required");
      // Choosing a species is confirming it; a kept one comes back as it was.
      return speciesId
        ? {
            ...r,
            domain: target,
            species_id: species,
            wildlife_species_id: null,
            identification_state: "confirmed",
            suggestion_percent: null,
          }
        : { ...r, domain: target, species_id: species, wildlife_species_id: null };
    });
    const { covers, recrop } = await applyRows(client, userId, before, next);
    const heads = res.rows.filter((r) => r.head && r.domain !== target).map((r) => r.id);
    return { before: before.map(({ head: _, ...r }) => r as Row), covers, recrop, heads };
  });
  if (!result) return { moved: 0, undoToken: null };
  for (const id of result.recrop) ensureDefaultCardCropLater(userId, id);
  const ids = result.before.map((r) => r.id);
  const following = followFiles(userId, ids, result.heads);
  return {
    moved: ids.length,
    undoToken: remember({ userId, before: result.before, covers: result.covers, heads: result.heads, following }),
  };
}

/** Puts back what a move changed: each photo's mode and species, the covers it took, and its
 *  files. A token works once, for its own user. Returns how many photos, or null for an unknown
 *  or expired token. */
export async function undoModeMove(userId: string, token: string): Promise<number | null> {
  const step = undoSteps.get(token);
  if (!step || step.userId !== userId || step.expires < Date.now()) return null;
  undoSteps.delete(token);
  const recrop = await withTransaction(async (client) => {
    await lockUser(client, userId);
    // A photo trashed since stays as it is.
    const now = await client.query<Row>(
      `SELECT ${ROW_COLUMNS} FROM captures_all c
        WHERE c.id = ANY($1::uuid[]) AND c.user_id = $2 AND c.deleted_at IS NULL ORDER BY c.id FOR UPDATE OF c`,
      [step.before.map((r) => r.id), userId],
    );
    const still = new Set(now.rows.map((r) => r.id));
    const { recrop } = await applyRows(
      client,
      userId,
      now.rows,
      step.before.filter((r) => still.has(r.id)),
    );
    // Each species' cover goes back to the photo it was, crop included, while that photo counts again.
    await client.query(
      `UPDATE user_species us SET cover_photo_id = v.photo, card_crop_x = v.x, card_crop_y = v.y, card_crop_size = v.size
         FROM unnest($2::uuid[], $3::uuid[], $4::numeric[], $5::numeric[], $6::numeric[]) AS v(species_id, photo, x, y, size)
        WHERE us.user_id = $1 AND us.species_id = v.species_id
          AND EXISTS (SELECT 1 FROM photos p JOIN captures c ON c.id = p.capture_id WHERE p.id = v.photo)`,
      [
        userId,
        step.covers.map((c) => c.species_id),
        step.covers.map((c) => c.cover_photo_id),
        step.covers.map((c) => c.card_crop_x),
        step.covers.map((c) => c.card_crop_y),
        step.covers.map((c) => c.card_crop_size),
      ],
    );
    const restored = new Set(step.covers.map((c) => c.species_id));
    return recrop.filter((id) => !restored.has(id));
  });
  for (const id of recrop) ensureDefaultCardCropLater(userId, id);
  void followFiles(
    userId,
    step.before.map((r) => r.id),
    step.heads,
    step.following,
  );
  return step.before.length;
}

export interface ModeMoveJobResult {
  moved: number;
  undoToken: string | null;
}
export const modeMoveJob = createJob<ModeMoveJobResult>("mode-move");
let jobOwner: string | null = null;

export const modeMoveJobOwner = () => jobOwner;

/** Starts a big move in the background. False when one is already running. */
export function startModeMoveJob(
  userId: string,
  captureIds: string[],
  target: Mode,
  speciesId: string | null,
): boolean {
  const started = modeMoveJob.start(() => moveToMode(userId, captureIds, target, speciesId));
  if (started) jobOwner = userId;
  return started;
}
