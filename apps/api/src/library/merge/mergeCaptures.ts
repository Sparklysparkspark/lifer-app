// Photos in both libraries. A source photo is the same photo as one here when it has the same id
// (both came from one server) or the same fingerprint as a live photo here; it is then kept once.
// The newest edit wins, judged by updated_at (both databases were written on this computer, one
// clock), through sync's own push update. Whichever wins, nothing is lost: tags from both stay, a
// trip from either stays, and a wildlife species is never dropped. Every change is recorded with
// the row as it was before, so Undo can put it back.
import type { Pool, PoolClient } from "pg";
import { applyPushedCaptures, type PushedCapture } from "../../sync/pushServer.js";
import { capturesById, type CaptureChange } from "../../sync/changes.js";

type Db = Pick<Pool | PoolClient, "query">;

export interface CaptureMatches {
  /** Source id to the photo here, for every source photo already here. */
  matched: Map<string, string>;
  /** A source version of a matched photo to the version shown here. */
  photos: Map<string, string>;
}

/** Which source photos are already here. Photos this merge itself added earlier aren't matches. */
export async function findMatches(
  source: Db,
  target: Db,
  sourceUser: string,
  targetUser: string,
  mergeId: string,
): Promise<CaptureMatches> {
  const added = new Set(
    (
      await target.query<{ id: string }>(
        `SELECT row_key->>'id' AS id FROM library_merge_log
         WHERE merge_id = $1 AND table_name = 'captures_all' AND action = 'added'`,
        [mergeId],
      )
    ).rows.map((r) => r.id),
  );
  const here = await target.query<{ id: string; fingerprint: string; live: boolean }>(
    `SELECT id, fingerprint, deleted_at IS NULL AS live FROM captures_all WHERE user_id = $1 ORDER BY id`,
    [targetUser],
  );
  const ids = new Set(here.rows.map((r) => r.id));
  const live = new Map<string, string>();
  for (const r of here.rows) if (r.live && !live.has(r.fingerprint)) live.set(r.fingerprint, r.id);
  const theirs = await source.query<{ id: string; fingerprint: string }>(
    `SELECT id, fingerprint FROM captures_all WHERE user_id = $1`,
    [sourceUser],
  );
  const matched = new Map<string, string>();
  for (const r of theirs.rows) {
    const id = ids.has(r.id) ? r.id : live.get(r.fingerprint);
    if (id && !added.has(id)) matched.set(r.id, id);
  }
  const photos = new Map<string, string>();
  const pairs = [...matched];
  for (let i = 0; i < pairs.length; i += 5000) {
    const chunk = pairs.slice(i, i + 5000);
    const shown = new Map(
      (
        await target.query<{ id: string; photo: string | null }>(
          `SELECT c.id, COALESCE(c.current_photo_id,
             (SELECT p.id FROM photos p WHERE p.capture_id = c.id ORDER BY p.created_at, p.id LIMIT 1)) AS photo
           FROM captures_all c WHERE c.id = ANY($1::uuid[])`,
          [chunk.map(([, t]) => t)],
        )
      ).rows.map((r) => [r.id, r.photo]),
    );
    const theirPhotos = await source.query<{ id: string; capture_id: string }>(
      `SELECT id, capture_id FROM photos WHERE capture_id = ANY($1::uuid[])`,
      [chunk.map(([s]) => s)],
    );
    for (const p of theirPhotos.rows) {
      const to = shown.get(matched.get(p.capture_id)!);
      if (to) photos.set(p.id, to);
    }
  }
  return { matched, photos };
}

const union = (first: string[], second: string[]) => [...first, ...second.filter((t) => !first.includes(t))];

/** Settles one batch of matched photos: [source id, id here]. Returns how many changed here. */
export async function settleMatched(
  source: Db,
  target: PoolClient,
  sourceUser: string,
  targetUser: string,
  mergeId: string,
  pairs: [string, string][],
): Promise<number> {
  if (pairs.length === 0) return 0;
  const theirs = await capturesById(
    source,
    sourceUser,
    pairs.map(([s]) => s),
  );
  const ours = await capturesById(
    target,
    targetUser,
    pairs.map(([, t]) => t),
  );
  const before = new Map(
    (
      await target.query<{ id: string; row: unknown }>(
        `SELECT id, to_jsonb(c) AS row FROM captures_all c WHERE id = ANY($1::uuid[])`,
        [pairs.map(([, t]) => t)],
      )
    ).rows.map((r) => [r.id, r.row]),
  );
  await target.query(
    `INSERT INTO library_merge_log (merge_id, table_name, action, row_key, source_key)
     SELECT $1, 'captures_all', 'matched', jsonb_build_object('id', t), jsonb_build_object('id', s)
     FROM unnest($2::uuid[], $3::uuid[]) AS m(s, t) ON CONFLICT DO NOTHING`,
    [mergeId, pairs.map(([s]) => s), pairs.map(([, t]) => t)],
  );
  let changed = 0;
  for (const [sourceId, id] of pairs) {
    const s = theirs.get(sourceId);
    const t = ours.get(id);
    if (!s || !t) continue;
    const detail: Record<string, unknown> = { sourceId };
    let written = false;
    // A photo trashed there but live here stays live: the merge never trashes a photo here.
    if (s.updatedAt > t.updatedAt && !(s.deletedAt && !t.deletedAt)) {
      written = await takeTheirs(target, targetUser, id, s, t, detail);
    }
    if (!written) written = await keepOurs(target, id, s, t, detail);
    if (!written) continue;
    changed++;
    await target.query(
      `INSERT INTO library_merge_log (merge_id, table_name, action, row_key, before, detail)
       VALUES ($1, 'captures_all', 'updated', jsonb_build_object('id', $2::uuid), $3, $4) ON CONFLICT DO NOTHING`,
      [mergeId, id, before.get(id), detail],
    );
  }
  return changed;
}

// The source's edit is newer: its metadata through sync's push update, with the base forced to
// its own time so it's written unless the photo changed here since.
async function takeTheirs(
  target: PoolClient,
  targetUser: string,
  id: string,
  s: CaptureChange,
  t: CaptureChange,
  detail: Record<string, unknown>,
): Promise<boolean> {
  const { photo: _photo, updatedAt, ...rest } = s;
  const item: PushedCapture = {
    ...rest,
    id,
    baseUpdatedAt: updatedAt,
    tags: union(s.tags, t.tags),
    // Tag sources here stay; the source's are added by the table copy.
    tagSources: undefined,
    // No trip there keeps the trip here.
    tripId: s.tripId ?? undefined,
  };
  if ((t.domain ?? "wildlife") === "wildlife" && t.scientificName && item.domain !== "wildlife") {
    item.domain = "wildlife";
    item.scientificName = t.scientificName;
    item.wildlifeSpecies = undefined;
    detail.speciesKept = t.scientificName;
  }
  const { outcomes } = await applyPushedCaptures(target, targetUser, [item]);
  if (outcomes[0]?.status !== "updated") return false;
  detail.winner = "source";
  return true;
}

// This library's edit is newer (or the source's couldn't be written): it stays, plus the tags and
// trip only the source has, and the source's species when this copy has none.
async function keepOurs(
  target: PoolClient,
  id: string,
  s: CaptureChange,
  t: CaptureChange,
  detail: Record<string, unknown>,
): Promise<boolean> {
  const tags = union(t.tags, s.tags);
  const restore =
    (t.domain ?? "wildlife") !== "wildlife" && !!s.scientificName && (s.domain ?? "wildlife") === "wildlife";
  const res = await target.query(
    `WITH sp AS (SELECT id FROM species WHERE scientific_name = $5 ORDER BY id LIMIT 1)
     UPDATE captures_all c SET tags = $2::text[],
       trip_id = COALESCE(c.trip_id, (SELECT tr.id FROM trips tr WHERE tr.id = $3::uuid AND tr.user_id = c.user_id)),
       domain = CASE WHEN $4 AND EXISTS (SELECT 1 FROM sp) THEN 'wildlife' ELSE c.domain END,
       species_id = CASE WHEN $4 AND EXISTS (SELECT 1 FROM sp) THEN (SELECT id FROM sp) ELSE c.species_id END,
       wildlife_species_id = CASE WHEN $4 AND EXISTS (SELECT 1 FROM sp) THEN NULL ELSE c.wildlife_species_id END
     WHERE c.id = $1 AND (c.tags IS DISTINCT FROM $2::text[]
       OR (c.trip_id IS NULL AND EXISTS (SELECT 1 FROM trips tr WHERE tr.id = $3::uuid AND tr.user_id = c.user_id))
       OR ($4 AND EXISTS (SELECT 1 FROM sp)))`,
    [id, tags, s.tripId ?? null, restore, s.scientificName],
  );
  if (!res.rowCount) return false;
  detail.winner = "here";
  if (restore) detail.speciesKept = s.scientificName;
  return true;
}

/** A photo a merge added turned out to be on the linked server already: Undo never deletes it there. */
export async function noteOnServer(db: Db, captureId: string): Promise<void> {
  await db.query(
    `UPDATE library_merge_log SET detail = COALESCE(detail, '{}') || '{"onServer": true}'
     WHERE table_name = 'captures_all' AND action = 'added' AND row_key = jsonb_build_object('id', $1::uuid)`,
    [captureId],
  );
}
