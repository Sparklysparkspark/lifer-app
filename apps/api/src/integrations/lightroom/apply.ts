// Writes a Lightroom plan into Lifer and keeps what it replaced, so a catalogue's imports since its
// last undo can be undone together. The undo record is a file next to the library's app data, not a table: it
// only serves the one "Undo import" button.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PoolClient } from "pg";
import { APP_DATA_DIR, ORIGINALS_DIR } from "@lifer/core/config.js";
import { pool, withTransaction } from "@lifer/core/db.js";
import { createLimiter } from "@lifer/core/lib/concurrency.js";
import { syncAlbumIndexForCaptures } from "../../albums/albumIndex.js";
import { syncCaptureXmpSidecarsLogged } from "../../uploads/xmpSidecarSync.js";
import { sanitizeForFilesystem } from "../../uploads/speciesFolderName.js";
import { confirmIdentifications } from "../../captures/identification.js";
import { LIGHTROOM_SOURCE, applySourceTags } from "../../captures/tagSources.js";
import { reassignCaptureSpecies } from "../../captures/routes.js";
import { MAX_NAME_LENGTH } from "../../lib/defaultName.js";
import type { JobContext } from "../../lib/job.js";
import { applyLightroomFaces, saveMadeAlbums, type FacesChanged } from "./catalog.js";
import { planEdits, plannedAlbums, type CaptureEdit, type Group, type SyncPlan } from "./plan.js";
import type { MappedRules } from "./smartRules.js";
import type { ChangeSet, LightroomFlag } from "./types.js";

const BATCH = 500;
const UNDO_FILE = path.join(APP_DATA_DIR, "lightroom-undo.json");

export interface ApplyResult {
  photos: number;
  albums: number;
}

/** One apply: each value it replaced beside the one it wrote, so undo leaves later edits alone. */
interface Step {
  ratings: { id: string; rating: number | null; applied: number }[];
  flags: { id: string; flag: LightroomFlag | null; applied: LightroomFlag }[];
  /** Only the tags the import added. */
  tags: { id: string; added: string[] }[];
  locations: { id: string; lat: number | null; lon: number | null; appliedLat: number; appliedLon: number }[];
  albums: { id: string; name: string; rules: MappedRules | null; members: string[] }[];
  /** Photos added to albums an earlier import made. */
  joined?: { id: string; members: string[] }[];
  /** Captures this import first linked to the catalogue for sync. */
  links?: { catalogUuid: string; captureIds: string[] };
  /** Sports photos whose players this import read from Lightroom's People faces, with the ones before. */
  faces?: FacesChanged[];
}

interface Undo {
  createdAt: string;
  /** Oldest first; undone newest first. */
  steps: Step[];
}

/** Each catalogue's imports, by its file lowercased. */
interface UndoFile {
  userId: string;
  catalogs: Record<string, Undo>;
}

type Extra = { processed: number | null };
type Ctx = JobContext<ApplyResult, Extra>;

const chunks = <T>(rows: T[]) =>
  Array.from({ length: Math.ceil(rows.length / BATCH) }, (_, i) => rows.slice(i * BATCH, (i + 1) * BATCH));

async function writeRows(db: PoolClient, userId: string, set: string, shape: string, rows: object[], only = "TRUE") {
  for (const part of chunks(rows))
    await db.query(
      `UPDATE library_captures c SET ${set} FROM jsonb_to_recordset($1::jsonb) AS v(${shape}) WHERE c.id = v.id AND c.user_id = $2 AND ${only}`,
      [JSON.stringify(part), userId],
    );
}

const RATING = ["quality_rating = v.rating", "id uuid, rating int"] as const;
const FLAG = ["cull_verdict = v.flag", "id uuid, flag text"] as const;
const TAGS = ["tags = ARRAY(SELECT jsonb_array_elements_text(v.tags))", "id uuid, tags jsonb"] as const;
const PLACE = [
  "lat = v.lat, lon = v.lon, location_source = NULL, location_accuracy_m = NULL",
  "id uuid, lat float8, lon float8",
] as const;

/** Albums are made with the catalogue's name, or "<name> (Lightroom)" when one already has it.
 *  A collection that already has its album only adds the photos it lacks. */
async function createAlbums(db: PoolClient, userId: string, cs: ChangeSet, groups: ReadonlySet<Group>) {
  const made: Step["albums"] = [];
  const joined: NonNullable<Step["joined"]> = [];
  const byCollection: Record<string, string> = {};
  const members: string[] = [];
  for (const a of plannedAlbums(cs, groups)) {
    if (a.albumId) {
      if (a.rules || a.captureIds.length === 0) continue;
      const added = await db.query<{ capture_id: string }>(
        `INSERT INTO album_captures (album_id, capture_id)
         SELECT a.id, unnest($3::uuid[]) FROM albums a WHERE a.id = $1 AND a.user_id = $2
         ON CONFLICT DO NOTHING RETURNING capture_id`,
        [a.albumId, userId, a.captureIds],
      );
      const ids = added.rows.map((r) => r.capture_id);
      if (ids.length > 0) {
        joined.push({ id: a.albumId, members: ids });
        members.push(...ids);
      }
      continue;
    }
    const taken = await db.query(`SELECT 1 FROM albums WHERE user_id = $1 AND lower(name) = lower($2)`, [
      userId,
      a.name,
    ]);
    const res = await db.query<{ id: string; name: string }>(
      `INSERT INTO albums (user_id, name, rules) VALUES ($1, $2, $3) RETURNING id, name`,
      [
        userId,
        (taken.rowCount ? `${a.name.slice(0, 480)} (Lightroom)` : a.name).slice(0, 500),
        a.rules ? JSON.stringify(a.rules) : null,
      ],
    );
    const { id, name } = res.rows[0];
    made.push({ id, name, rules: a.rules, members: a.rules ? [] : a.captureIds });
    byCollection[a.lrId] = id;
    if (!a.rules && a.captureIds.length > 0) {
      await db.query(
        `INSERT INTO album_captures (album_id, capture_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
        [res.rows[0].id, a.captureIds],
      );
      members.push(...a.captureIds);
    }
  }
  return { made, joined, byCollection, members };
}

export async function applyChangeSet(
  ctx: Ctx,
  userId: string,
  file: string,
  cs: ChangeSet,
  groups: ReadonlySet<Group>,
  lightroomWins: boolean,
): Promise<ApplyResult> {
  const edits = planEdits(cs, groups, lightroomWins);
  const before = new Map(
    cs.photos.flatMap((p) => (p.captureId && p.current ? [[p.captureId, p.current] as const] : [])),
  );
  const step: Step = { ratings: [], flags: [], tags: [], locations: [], albums: [] };
  const pick = <K extends keyof CaptureEdit>(key: K) => edits.filter((e) => e[key] !== undefined);

  ctx.update({ phase: "applying", processed: 0, total: edits.length });
  const db = await pool.connect();
  let albumMembers: string[];
  try {
    await db.query("BEGIN");
    const ratings = pick("rating");
    await writeRows(
      db,
      userId,
      ...RATING,
      ratings.map((e) => ({ id: e.id, rating: e.rating })),
    );
    step.ratings = ratings.map((e) => ({ id: e.id, rating: before.get(e.id)!.rating, applied: e.rating! }));
    ctx.update({ processed: Math.round(edits.length * 0.25) });

    const flags = pick("flag");
    await writeRows(
      db,
      userId,
      ...FLAG,
      flags.map((e) => ({ id: e.id, flag: e.flag })),
    );
    step.flags = flags.map((e) => ({ id: e.id, flag: before.get(e.id)!.flag, applied: e.flag! }));

    const tags = pick("tags");
    await writeRows(
      db,
      userId,
      ...TAGS,
      tags.map((e) => ({ id: e.id, tags: e.tags })),
    );
    step.tags = tags.map((e) => ({ id: e.id, added: e.tags!.slice(before.get(e.id)!.tags.length) }));
    ctx.update({ processed: Math.round(edits.length * 0.5) });

    const places = pick("lat");
    await writeRows(
      db,
      userId,
      ...PLACE,
      places.map((e) => ({ id: e.id, lat: e.lat, lon: e.lon })),
    );
    step.locations = places.map((e) => ({
      id: e.id,
      lat: before.get(e.id)!.lat,
      lon: before.get(e.id)!.lon,
      appliedLat: e.lat!,
      appliedLon: e.lon!,
    }));

    const albums = await createAlbums(db, userId, cs, groups);
    step.albums = albums.made;
    step.joined = albums.joined;
    albumMembers = albums.members;
    await saveMadeAlbums(db, userId, file, albums.byCollection);
    if (cs.catalogUuid) {
      const rows = cs.photos.flatMap((p) =>
        p.captureId && p.lightroom
          ? [{ captureId: p.captureId, imageUuid: p.lightroom.imageUuid, path: p.lightroom.catalogPath }]
          : [],
      );
      step.links = { catalogUuid: cs.catalogUuid, captureIds: await linkPhotos(db, userId, cs.catalogUuid, rows) };
    }
    if (ratings.length > 0) await recomputeBestQuality(db, userId);
    ctx.throwIfCancelled();
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    db.release();
  }

  // People keywords on Sports photos become players; a later re-read replaces them, Undo takes them back.
  // Best-effort: the import above has already committed.
  if (groups.has("keywords")) step.faces = await applyLightroomFaces(userId, cs.photos).catch(() => []);
  // Added to the catalogue's imports not undone yet, so an apply that changes nothing doesn't lose the earlier ones.
  const all = await readUndoFile(userId);
  const earlier = all.catalogs[file.toLowerCase()];
  all.catalogs[file.toLowerCase()] = { createdAt: new Date().toISOString(), steps: [...(earlier?.steps ?? []), step] };
  await mkdir(path.dirname(UNDO_FILE), { recursive: true });
  await writeFile(UNDO_FILE, JSON.stringify(all));
  ctx.update({ processed: edits.length });
  syncFiles(
    userId,
    [...new Set([...step.ratings, ...step.tags, ...step.flags].map((r) => r.id))],
    step.locations.map((l) => l.id),
  );
  void syncAlbumIndexForCaptures([...new Set(albumMembers)]).catch(() => {});
  return { photos: edits.length, albums: step.albums.length };
}

/** Links each Lifer photo in the change set to its Lightroom photo; the captures newly linked. */
export async function linkPhotos(
  db: PoolClient | typeof pool,
  userId: string,
  catalogUuid: string,
  rows: { captureId: string; imageUuid: string; path: string }[],
): Promise<string[]> {
  const added: string[] = [];
  for (const part of chunks(rows)) {
    const res = await db.query<{ capture_id: string; inserted: boolean }>(
      `INSERT INTO lightroom_photos (user_id, catalog_uuid, capture_id, image_uuid, path)
       SELECT $1, $2, v."captureId", v."imageUuid", v.path
       FROM jsonb_to_recordset($3::jsonb) AS v("captureId" uuid, "imageUuid" text, path text)
       JOIN captures_all c ON c.id = v."captureId" AND c.user_id = $1
       ON CONFLICT (user_id, catalog_uuid, capture_id)
         DO UPDATE SET image_uuid = EXCLUDED.image_uuid, path = EXCLUDED.path
       RETURNING capture_id, (xmax = 0) AS inserted`,
      [userId, catalogUuid, JSON.stringify(part)],
    );
    for (const r of res.rows) if (r.inserted) added.push(r.capture_id);
  }
  return added;
}

export async function unlinkPhotos(db: PoolClient | typeof pool, userId: string, links: Step["links"]) {
  if (!links?.captureIds.length) return;
  await db.query(
    `DELETE FROM lightroom_photos WHERE user_id = $1 AND catalog_uuid = $2 AND capture_id = ANY($3::uuid[])`,
    [userId, links.catalogUuid, links.captureIds],
  );
}

async function recomputeBestQuality(db: PoolClient, userId: string) {
  await db.query(
    `UPDATE user_species us SET best_quality = (SELECT MAX(quality_rating) FROM captures WHERE user_id = us.user_id AND species_id = us.species_id)
     WHERE us.user_id = $1`,
    [userId],
  );
}

/** Metadata files follow in the background; a few at a time because exiftool is slow. */
function syncFiles(userId: string, ids: string[], placeIds: string[]) {
  const limit = createLimiter(4);
  const places = new Set(placeIds);
  for (const id of new Set([...ids, ...placeIds]))
    void limit(() => syncCaptureXmpSidecarsLogged(userId, id, { replaceGps: places.has(id) }));
}

// Another user's record, or one from before it was kept per catalogue, starts afresh.
async function readUndoFile(userId: string): Promise<UndoFile> {
  try {
    const all = JSON.parse(await readFile(UNDO_FILE, "utf8")) as UndoFile;
    if (all.userId === userId && all.catalogs && typeof all.catalogs === "object") return all;
  } catch {
    // None yet, or unreadable.
  }
  return { userId, catalogs: {} };
}

const readUndo = async (userId: string, file: string): Promise<Undo | null> =>
  (await readUndoFile(userId)).catalogs[file.toLowerCase()] ?? null;

/** What "Undo import" would undo for this catalogue, or null when nothing can be. */
export async function undoSummary(
  userId: string,
  file: string,
): Promise<{ createdAt: string; photos: number; albums: number } | null> {
  const undo = await readUndo(userId, file);
  if (!undo) return null;
  const photos = new Set(
    undo.steps.flatMap((s) =>
      [...s.ratings, ...s.flags, ...s.tags, ...s.locations, ...(s.faces ?? [])].map((r) => r.id),
    ),
  );
  return {
    createdAt: undo.createdAt,
    photos: photos.size,
    albums: undo.steps.reduce((n, s) => n + s.albums.length, 0),
  };
}

// Each reverts only where Lifer still has what the import wrote: a later edit stays.
const UNDO_RATING = [
  "quality_rating = v.rating",
  "id uuid, rating int, applied int",
  "c.quality_rating IS NOT DISTINCT FROM v.applied",
] as const;
const UNDO_FLAG = ["cull_verdict = v.flag", "id uuid, flag text, applied text", "c.cull_verdict = v.applied"] as const;
const UNDO_TAGS = [
  "tags = ARRAY(SELECT t FROM unnest(c.tags) t WHERE NOT (v.added ? t))",
  "id uuid, added jsonb",
  "TRUE",
] as const;
const UNDO_PLACE = [
  "lat = v.lat, lon = v.lon, location_source = NULL, location_accuracy_m = NULL",
  'id uuid, lat float8, lon float8, "appliedLat" float8, "appliedLon" float8',
  'c.lat = v."appliedLat"::numeric AND c.lon = v."appliedLon"::numeric',
] as const;

/** Undoes this catalogue's imports since its last undo; other catalogues' stay undoable. */
export async function undoImport(userId: string, file: string): Promise<boolean> {
  const undo = await readUndo(userId, file);
  if (!undo) return false;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const revert = ([set, shape, only]: readonly [string, string, string], rows: object[]) =>
      writeRows(db, userId, set, shape, rows, only);
    for (const step of [...undo.steps].reverse()) {
      await revert(UNDO_RATING, step.ratings);
      await revert(UNDO_FLAG, step.flags);
      await revert(UNDO_TAGS, step.tags);
      await revert(UNDO_PLACE, step.locations);
      await db.query(
        `DELETE FROM album_captures ac USING albums a, jsonb_to_recordset($2::jsonb) AS v(id uuid, members jsonb)
         WHERE a.id = v.id AND a.user_id = $1 AND ac.album_id = a.id AND v.members ? ac.capture_id::text`,
        [userId, JSON.stringify(step.joined ?? [])],
      );
      // An album renamed, re-ruled or given more photos since is the user's now, and stays.
      await db.query(
        `DELETE FROM albums a USING jsonb_to_recordset($2::jsonb) AS v(id uuid, name text, rules jsonb, members jsonb)
         WHERE a.id = v.id AND a.user_id = $1 AND a.name = v.name AND a.rules IS NOT DISTINCT FROM v.rules
           AND NOT EXISTS (SELECT 1 FROM album_captures ac WHERE ac.album_id = a.id AND NOT (v.members ? ac.capture_id::text))`,
        [userId, JSON.stringify(step.albums)],
      );
      await unlinkPhotos(db, userId, step.links);
    }
    if (undo.steps.some((s) => s.ratings.length > 0)) await recomputeBestQuality(db, userId);
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    db.release();
  }
  // The players each photo had from Lightroom before, newest import first, so the oldest wins.
  for (const step of [...undo.steps].reverse())
    for (const f of step.faces ?? []) await applySourceTags(userId, f.id, LIGHTROOM_SOURCE, f.before);
  syncFiles(
    userId,
    undo.steps.flatMap((s) => [...s.ratings, ...s.tags, ...s.flags].map((r) => r.id)),
    undo.steps.flatMap((s) => s.locations.map((l) => l.id)),
  );
  const all = await readUndoFile(userId);
  delete all.catalogs[file.toLowerCase()];
  await writeFile(UNDO_FILE, JSON.stringify(all));
  return true;
}

/** A keyword whose meaning a re-read learned or saw renamed. */
export interface KeywordLink {
  keywordUuid: string;
  kind: "species" | "event" | "tag";
  entityId: string | null;
  tag: string | null;
  nameSeen: string;
}

export interface SyncWrite {
  plan: SyncPlan;
  links: KeywordLink[];
  /** Links whose keyword is on no photo in scope any more. */
  dropLinks: string[];
  photoLinks: { captureId: string; imageUuid: string; path: string }[];
  readThrough: number | null;
}

// An event the re-read makes is filed like one started in Trips; nothing is moved into it.
export const eventFolder = (name: string) => path.join(ORIGINALS_DIR, "Trips", sanitizeForFilesystem(name) || "Event");

/** Writes a re-read's plan in one transaction, every change a ledger row of the batch it answers,
 *  and moves the catalogue's read on to `readThrough`. A new species moves its photo's files, so
 *  those follow one photo at a time once the rest is in. The batch id, or null when nothing changed. */
export async function applySync(
  userId: string,
  catalogUuid: string,
  { plan, links, dropLinks, photoLinks, readThrough }: SyncWrite,
  log: { error: (obj: object, msg: string) => void },
): Promise<string | null> {
  const batch = randomUUID();
  const ledger: { captureId: string; keywordUuid: string | null; field: string; op: string; value: string | null }[] =
    [];
  const reassign: { captureId: string; from: string | null; to: string }[] = [];
  await withTransaction(async (db) => {
    // One event per new name, spanning its photos' days.
    const fresh = new Map<string, { name: string; ids: string[] }>();
    for (const o of plan.ops)
      if (o.newEvent) {
        const key = o.newEvent.toLowerCase();
        const e = fresh.get(key) ?? { name: o.newEvent, ids: [] };
        e.ids.push(o.captureId);
        fresh.set(key, e);
      }
    const madeEvents = new Map<string, string>();
    for (const [key, e] of fresh) {
      const name = Array.from(e.name).slice(0, MAX_NAME_LENGTH).join("");
      const res = await db.query<{ id: string }>(
        `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind, start_date, end_date)
         SELECT $1, $2, $3, $3, 'event', min(taken_at)::date, max(taken_at)::date
           FROM captures_all WHERE user_id = $1 AND id = ANY($4::uuid[])
         RETURNING id`,
        [userId, name, eventFolder(name), e.ids],
      );
      madeEvents.set(key, res.rows[0].id);
      ledger.push({ captureId: e.ids[0], keywordUuid: null, field: "event_created", op: "add", value: res.rows[0].id });
    }
    const ops = plan.ops.map((o) => (o.newEvent ? { ...o, value: madeEvents.get(o.newEvent.toLowerCase())! } : o));

    const tags = new Map<string, { id: string; add: string[]; rm: string[] }>();
    const events = new Map<string, { id: string; trip: string | null; from: string | null }>();
    const confirm: string[] = [];
    const species = new Map<string, { from: string | null; to: string | null }>();
    for (const o of ops) {
      if (o.field === "tag") {
        const t = tags.get(o.captureId) ?? { id: o.captureId, add: [], rm: [] };
        (o.op === "add" ? t.add : t.rm).push(o.value!);
        tags.set(o.captureId, t);
      } else if (o.field === "event") {
        const e = events.get(o.captureId) ?? { id: o.captureId, trip: null, from: null };
        if (o.op === "add") e.trip = o.value;
        else e.from = o.value;
        events.set(o.captureId, e);
      } else {
        const s = species.get(o.captureId) ?? { from: null, to: null };
        if (o.op === "add") s.to = o.value;
        else s.from = o.value;
        species.set(o.captureId, s);
        continue; // written once its photo has it
      }
      ledger.push({ captureId: o.captureId, keywordUuid: o.keywordUuid, field: o.field, op: o.op, value: o.value });
    }
    for (const [captureId, s] of species)
      if (s.to && s.to === s.from) confirm.push(captureId);
      else if (s.to) reassign.push({ captureId, from: s.from, to: s.to });
    for (const part of chunks([...tags.values()]))
      await db.query(
        `UPDATE captures_all c SET tags =
           ARRAY(SELECT t FROM unnest(c.tags) t
                  WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(v.rm) r WHERE lower(r) = lower(t)))
           || ARRAY(SELECT a FROM jsonb_array_elements_text(v.add) a
                     WHERE NOT EXISTS (SELECT 1 FROM unnest(c.tags) x WHERE lower(x) = lower(a)))
         FROM jsonb_to_recordset($1::jsonb) AS v(id uuid, add jsonb, rm jsonb)
         WHERE c.id = v.id AND c.user_id = $2`,
        [JSON.stringify(part), userId],
      );
    // Only a photo with no trip, or in the event sync is replacing, changes.
    for (const part of chunks([...events.values()]))
      await db.query(
        `UPDATE captures_all c SET trip_id = v.trip
         FROM jsonb_to_recordset($1::jsonb) AS v(id uuid, trip uuid, "from" uuid)
         WHERE c.id = v.id AND c.user_id = $2 AND c.trip_id IS NOT DISTINCT FROM v."from"`,
        [JSON.stringify(part), userId],
      );
    if (confirm.length > 0) {
      await confirmIdentifications(db, userId, confirm);
      for (const captureId of confirm) {
        const s = species.get(captureId)!;
        ledger.push({ captureId, keywordUuid: null, field: "species", op: "remove", value: s.from });
        ledger.push({ captureId, keywordUuid: null, field: "species", op: "add", value: s.to });
      }
    }
    for (const t of plan.twoEvents)
      ledger.push({
        captureId: t.captureId,
        keywordUuid: null,
        field: "two_events",
        op: "set",
        value: JSON.stringify({ kept: t.kept, dropped: t.dropped }),
      });
    await writeLedger(db, userId, catalogUuid, batch, ledger);
    for (const part of chunks(links)) {
      // An event keyword renamed in Lightroom renames its event, unless Lifer renamed it since.
      const renamed = await db.query<{ id: string; from: string; to: string; capture: string | null }>(
        `UPDATE trips t SET name = left(v."nameSeen", ${MAX_NAME_LENGTH})
         FROM jsonb_to_recordset($3::jsonb) AS v("keywordUuid" text, kind text, "nameSeen" text)
         JOIN lightroom_keyword_links l ON l.user_id = $1 AND l.catalog_uuid = $2 AND l.keyword_uuid = v."keywordUuid"
         WHERE v.kind = 'event' AND l.kind = 'event' AND t.id = l.entity_id AND t.user_id = $1
           AND t.name = l.name_seen AND l.name_seen <> v."nameSeen"
         RETURNING t.id, l.name_seen AS from, t.name AS to,
           (SELECT c.id FROM captures_all c WHERE c.trip_id = t.id LIMIT 1) AS capture`,
        [userId, catalogUuid, JSON.stringify(part)],
      );
      // Ledger rows hang off a photo; the event's own, else one this read touched.
      const anyPhoto = photoLinks[0]?.captureId;
      await writeLedger(
        db,
        userId,
        catalogUuid,
        batch,
        renamed.rows.flatMap((r) =>
          r.capture || anyPhoto
            ? [
                {
                  captureId: (r.capture ?? anyPhoto)!,
                  keywordUuid: null,
                  field: "event_renamed",
                  op: "set",
                  value: JSON.stringify({ id: r.id, from: r.from, to: r.to }),
                },
              ]
            : [],
        ),
      );
      await db.query(
        `INSERT INTO lightroom_keyword_links (user_id, catalog_uuid, keyword_uuid, kind, entity_id, tag, name_seen)
         SELECT $1, $2, v."keywordUuid", v.kind, COALESCE(v."entityId", e.id), v.tag, v."nameSeen"
         FROM jsonb_to_recordset($3::jsonb) AS v("keywordUuid" text, kind text, "entityId" uuid, tag text, "nameSeen" text)
         -- An event this batch made, by its name.
         LEFT JOIN trips e ON v.kind = 'event' AND v."entityId" IS NULL AND e.id = ANY($4::uuid[]) AND lower(e.name) = lower(v."nameSeen")
         WHERE v.kind <> 'event' OR COALESCE(v."entityId", e.id) IS NOT NULL
         ON CONFLICT (user_id, catalog_uuid, keyword_uuid) DO UPDATE
           SET kind = EXCLUDED.kind, entity_id = EXCLUDED.entity_id, tag = EXCLUDED.tag,
               name_seen = EXCLUDED.name_seen, updated_at = now()`,
        [userId, catalogUuid, JSON.stringify(part), [...madeEvents.values()]],
      );
    }
    await db.query(
      `DELETE FROM lightroom_keyword_links WHERE user_id = $1 AND catalog_uuid = $2 AND keyword_uuid = ANY($3::text[])`,
      [userId, catalogUuid, dropLinks],
    );
    await linkPhotos(db, userId, catalogUuid, photoLinks);
    await db.query(
      `UPDATE lightroom_catalogs SET read_through = GREATEST(read_through, $3), paused = NULL, updated_at = now()
       WHERE user_id = $1 AND catalog_uuid = $2`,
      [userId, catalogUuid, readThrough],
    );
  });
  for (const r of reassign) {
    const done = await reassignCaptureSpecies(userId, r.captureId, r.to, log).catch((err: unknown) => {
      log.error({ err }, "[lightroom] couldn't take a species from a keyword");
      return { ok: false };
    });
    if (done.ok)
      await writeLedger(pool, userId, catalogUuid, batch, [
        { captureId: r.captureId, keywordUuid: null, field: "species", op: "remove", value: r.from },
        { captureId: r.captureId, keywordUuid: null, field: "species", op: "add", value: r.to },
      ]);
  }
  const wrote = await pool.query(`SELECT 1 FROM lightroom_sync_ledger WHERE batch = $1 LIMIT 1`, [batch]);
  return wrote.rowCount ? batch : null;
}

async function writeLedger(
  db: PoolClient | typeof pool,
  userId: string,
  catalogUuid: string,
  batch: string,
  rows: { captureId: string; keywordUuid: string | null; field: string; op: string; value: string | null }[],
) {
  for (const part of chunks(rows))
    await db.query(
      `INSERT INTO lightroom_sync_ledger (user_id, catalog_uuid, batch, capture_id, keyword_uuid, field, op, value, source)
       SELECT $1, $2, $3, v."captureId", v."keywordUuid", v.field, v.op, v.value, 'lightroom'
       FROM jsonb_to_recordset($4::jsonb) AS v("captureId" uuid, "keywordUuid" text, field text, op text, value text)`,
      [userId, catalogUuid, batch, JSON.stringify(part)],
    );
}

/** Undoes one re-read batch where Lifer still has what it wrote; later edits stay. */
export async function undoSync(
  userId: string,
  batch: string,
  log: { error: (obj: object, msg: string) => void },
): Promise<boolean> {
  const res = await pool.query<{ capture_id: string; field: string; op: string; value: string | null }>(
    `SELECT capture_id, field, op, value FROM lightroom_sync_ledger
     WHERE user_id = $1 AND batch = $2 AND source = 'lightroom' ORDER BY id`,
    [userId, batch],
  );
  if (res.rows.length === 0) return false;
  const rows = res.rows;
  const per = (field: string, op: string, id: string) =>
    rows.find((r) => r.capture_id === id && r.field === field && r.op === op)?.value ?? null;
  const ids = (field: string) => [...new Set(rows.filter((r) => r.field === field).map((r) => r.capture_id))];
  const back: { captureId: string; to: string }[] = [];
  await withTransaction(async (db) => {
    const tags = ids("tag").map((id) => ({
      id,
      // Undoing an add removes; undoing a remove adds back.
      add: rows.filter((r) => r.capture_id === id && r.field === "tag" && r.op === "remove").map((r) => r.value),
      rm: rows.filter((r) => r.capture_id === id && r.field === "tag" && r.op === "add").map((r) => r.value),
    }));
    for (const part of chunks(tags))
      await db.query(
        `UPDATE captures_all c SET tags =
           ARRAY(SELECT t FROM unnest(c.tags) t
                  WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(v.rm) r WHERE lower(r) = lower(t)))
           || ARRAY(SELECT a FROM jsonb_array_elements_text(v.add) a
                     WHERE NOT EXISTS (SELECT 1 FROM unnest(c.tags) x WHERE lower(x) = lower(a)))
         FROM jsonb_to_recordset($1::jsonb) AS v(id uuid, add jsonb, rm jsonb)
         WHERE c.id = v.id AND c.user_id = $2`,
        [JSON.stringify(part), userId],
      );
    const events = ids("event").map((id) => ({ id, trip: per("event", "remove", id), to: per("event", "add", id) }));
    for (const part of chunks(events))
      await db.query(
        `UPDATE captures_all c SET trip_id = v.trip
         FROM jsonb_to_recordset($1::jsonb) AS v(id uuid, trip uuid, "to" uuid)
         WHERE c.id = v.id AND c.user_id = $2 AND c.trip_id IS NOT DISTINCT FROM v."to"`,
        [JSON.stringify(part), userId],
      );
    // A species taken from a keyword goes back to being the suggestion it was.
    for (const id of ids("species")) {
      const from = per("species", "remove", id);
      const to = per("species", "add", id);
      if (from && from !== to) back.push({ captureId: id, to: from });
      else
        await db.query(
          `UPDATE captures_all SET identification_state = 'suggested' WHERE id = $1 AND user_id = $2 AND species_id = $3`,
          [id, userId, to],
        );
    }
    // A renamed event takes its old name back, unless Lifer renamed it since.
    const renames = rows
      .filter((r) => r.field === "event_renamed")
      .map((r) => JSON.parse(r.value!) as { id: string; from: string; to: string });
    await db.query(
      `UPDATE trips t SET name = v."from"
       FROM jsonb_to_recordset($2::jsonb) AS v(id uuid, "from" text, "to" text)
       WHERE t.id = v.id AND t.user_id = $1 AND t.name = v."to"`,
      [userId, JSON.stringify(renames)],
    );
    await db.query(
      `DELETE FROM trips t WHERE t.user_id = $1 AND t.id = ANY($2::uuid[])
         AND NOT EXISTS (SELECT 1 FROM captures_all c WHERE c.trip_id = t.id)`,
      [userId, rows.filter((r) => r.field === "event_created").map((r) => r.value)],
    );
    await db.query(`DELETE FROM lightroom_sync_ledger WHERE user_id = $1 AND batch = $2`, [userId, batch]);
  });
  for (const b of back) {
    const to = per("species", "add", b.captureId);
    const now = await pool.query(`SELECT 1 FROM captures_all WHERE id = $1 AND user_id = $2 AND species_id = $3`, [
      b.captureId,
      userId,
      to,
    ]);
    if (!now.rowCount) continue;
    const done = await reassignCaptureSpecies(userId, b.captureId, b.to, log);
    if (done.ok)
      await pool.query(`UPDATE captures_all SET identification_state = 'suggested' WHERE id = $1 AND user_id = $2`, [
        b.captureId,
        userId,
      ]);
  }
  return true;
}
