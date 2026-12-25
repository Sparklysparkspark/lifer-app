// Keep in step, Lightroom to Lifer: each catalogue with "Keep in step" on is read again once
// Lightroom has finished with it (no lock or journal, and a quiet minute since it last changed),
// and what its keywords say now is written into Lifer as one undoable batch.
import { stat } from "node:fs/promises";
import type { Mode } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { log as rootLog } from "@lifer/core/lib/log.js";
import { createJob } from "../../lib/job.js";
import { userModes } from "../../lib/modes.js";
import { groupByScientificName, matchSpeciesByKeywords } from "../../species/matchByKeywords.js";
import { applySync, type KeywordLink, type SyncWrite } from "./apply.js";
import { applyLightroomFaces, catalogBusy, readCatalog, savedScope } from "./catalog.js";
import {
  mapPhoto,
  speciesNameOf,
  type KeywordContext,
  type Link,
  type PhotoKeyword,
  type Roots,
} from "./keywordMap.js";
import type { FeedPaused } from "./feed.js";
import { isMassChange, planSync, type SyncPhoto } from "./plan.js";

const POLL_MS = 60_000;
const QUIET_MS = 60_000;
const LEDGER_DAYS = 30;
// Lightroom counts touchTime in seconds from 2001-01-01 UTC.
export const LR_EPOCH_S = 978_307_200;

export interface SyncResult {
  batch: string | null;
  paused: boolean;
  photos: number;
}

/** What a paused read would write, kept until the person applies or skips it. */
export type Paused = SyncWrite & { at: string };

export const syncJob = createJob<SyncResult, { processed: number | null }>(
  "lightroom-sync",
  { processed: null },
  { silent: true },
);

/** The catalogue's modified time when it is ready to read again, else null: missing (a drive away),
 *  unchanged since `lastRead`, in use by Lightroom, or changed less than a quiet minute ago. */
export async function readyToRead(
  file: string,
  lastRead: number | undefined,
  now = Date.now(),
): Promise<number | null> {
  const st = await stat(file).catch(() => null);
  if (!st || st.mtimeMs === lastRead || now - st.mtimeMs < QUIET_MS) return null;
  return (await catalogBusy(file)) ? null : st.mtimeMs;
}

interface CatalogRow {
  path: string;
  roots: Roots;
  ignored: string[];
  read_through: number | null;
}

type Log = { error: (obj: object, msg: string) => void };

/** Trims the ledger past Undo's 30 days to the rows drop-tracking still reads: the last word on each
 *  value of each photo (a mark's last value sent), less a tag, species or place's last removal. So it
 *  holds about one row per value the photos carry now, however long sync runs. */
export async function pruneLedger(userId: string): Promise<void> {
  await pool.query(
    `DELETE FROM lightroom_sync_ledger l
     WHERE l.user_id = $1 AND l.at < now() - make_interval(days => $2)
       AND (EXISTS (SELECT 1 FROM lightroom_sync_ledger n
              WHERE n.user_id = l.user_id AND n.catalog_uuid = l.catalog_uuid AND n.capture_id = l.capture_id
                AND n.field = l.field AND n.id > l.id
                AND CASE WHEN l.op = 'set' THEN n.op = 'set'
                         ELSE n.op <> 'set' AND lower(n.value) IS NOT DISTINCT FROM lower(l.value) END)
            -- Nothing older is left for these to outweigh; an event keyword's removal still is.
            OR (l.op = 'remove' AND l.field IN ('tag', 'species', 'place')))`,
    [userId, LEDGER_DAYS],
  );
}

/** Reads one catalogue again and writes what changed since the last read. A mass removal or an
 *  event merge is kept in `paused` instead, for the person to apply or skip. */
export async function resync(userId: string, catalogUuid: string, log: Log = rootLog): Promise<SyncResult> {
  const row = (
    await pool.query<CatalogRow>(
      `SELECT path, roots, ignored, read_through FROM lightroom_catalogs WHERE user_id = $1 AND catalog_uuid = $2`,
      [userId, catalogUuid],
    )
  ).rows[0];
  if (!row) return { batch: null, paused: false, photos: 0 };
  const cs = await readCatalog(row.path, userId, await savedScope(userId, row.path));
  // Another catalogue saved over this one's path isn't this one.
  if (cs.catalogUuid !== catalogUuid) throw new Error("That catalogue has been replaced by another one");
  await pruneLedger(userId);

  const toSeconds = (iso: string | null) => (iso ? Date.parse(iso) / 1000 - LR_EPOCH_S : null);
  const inLifer = cs.photos.flatMap((p) => {
    if (!p.captureId || !p.lightroom) return [];
    const { keywordUuids, touchedAt } = p.lightroom;
    // Ids pair with paths by position, so a catalogue missing some ids reads no keywords for the photo.
    const keywords: PhotoKeyword[] =
      keywordUuids.length === p.keywordPaths.length
        ? keywordUuids.map((uuid, i) => ({ uuid, path: p.keywordPaths[i].split(" > ") }))
        : [];
    return [{ captureId: p.captureId, lightroom: p.lightroom, keywords, touched: toSeconds(touchedAt) }];
  });
  const readThrough = inLifer.reduce<number | null>(
    (max, p) => (p.touched !== null && (max === null || p.touched > max) ? p.touched : max),
    row.read_through,
  );

  const links = new Map<string, Link>(
    (
      await pool.query<{
        keyword_uuid: string;
        kind: Link["kind"];
        entity_id: string | null;
        tag: string | null;
        name_seen: string;
      }>(
        `SELECT keyword_uuid, kind, entity_id, tag, name_seen FROM lightroom_keyword_links WHERE user_id = $1 AND catalog_uuid = $2`,
        [userId, catalogUuid],
      )
    ).rows.map((l) => [l.keyword_uuid, { kind: l.kind, entityId: l.entity_id, tag: l.tag, nameSeen: l.name_seen }]),
  );
  const leafOf = (k: PhotoKeyword) => k.path[k.path.length - 1]?.trim() ?? "";
  const present = new Map<string, string>();
  for (const p of inLifer) for (const k of p.keywords) present.set(k.uuid, leafOf(k));
  const renamed = new Set(
    [...links].filter(([uuid, l]) => present.has(uuid) && present.get(uuid) !== l.nameSeen).map(([u]) => u),
  );
  // A linked keyword on no photo in scope any more was deleted, merged away or taken off them all.
  const gone = [...links].filter(([uuid]) => !present.has(uuid));
  const goneTags = new Set(gone.flatMap(([, l]) => (l.kind === "tag" && l.tag ? [l.tag.toLowerCase()] : [])));
  const goneEvents = new Set(gone.flatMap(([, l]) => (l.kind === "event" && l.entityId ? [l.entityId] : [])));

  const current = new Map(
    (
      await pool.query<{
        id: string;
        tags: string[];
        species_id: string | null;
        identification_state: string;
        domain: Mode;
        trip_id: string | null;
        trip_kind: string | null;
        updated_at: Date;
      }>(
        `SELECT c.id, c.tags, c.species_id, c.identification_state, c.domain, c.trip_id, t.kind AS trip_kind, c.updated_at
         FROM captures_all c LEFT JOIN trips t ON t.id = c.trip_id
         WHERE c.user_id = $1 AND c.id = ANY($2::uuid[]) AND c.deleted_at IS NULL`,
        [userId, inLifer.map((p) => p.captureId)],
      )
    ).rows.map((r) => [r.id, r]),
  );
  const considered = inLifer.filter((p) => {
    const cur = current.get(p.captureId);
    if (!cur) return false;
    if (row.read_through === null || (p.touched !== null && p.touched > row.read_through)) return true;
    return (
      p.keywords.some((k) => renamed.has(k.uuid)) ||
      cur.tags.some((t) => goneTags.has(t.toLowerCase())) ||
      (cur.trip_id !== null && goneEvents.has(cur.trip_id))
    );
  });

  const modes = new Set(await userModes(userId));
  const roots = row.roots;
  const ctxBase = { roots, ignored: new Set(row.ignored), modes, links };
  // Species names under the species root, matched once each the way imports match keywords.
  const speciesNames = new Set<string>();
  for (const p of considered)
    for (const k of p.keywords) {
      const name = speciesNameOf(k, ctxBase);
      if (name) speciesNames.add(name);
    }
  const species = new Map<string, string>();
  for (const name of speciesNames) {
    const found = groupByScientificName(await matchSpeciesByKeywords(pool, [name]));
    if (found.size === 1) species.set(name, [...found.values()][0][0].id);
  }
  const events = new Map<string, string>();
  for (const e of (
    await pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM trips WHERE user_id = $1 AND kind = 'event' ORDER BY created_at`,
      [userId],
    )
  ).rows)
    if (!events.has(e.name.toLowerCase())) events.set(e.name.toLowerCase(), e.id);
  const facets = new Map(
    (
      await pool.query<{ facet: string }>(
        `SELECT DISTINCT split_part(t, '|', 1) AS facet FROM captures_all c, unnest(c.tags) t
         WHERE c.user_id = $1 AND c.deleted_at IS NULL AND t LIKE '_%|_%'`,
        [userId],
      )
    ).rows.map((r) => [r.facet.trim().toLowerCase(), r.facet.trim()]),
  );
  const ctx: KeywordContext = { ...ctxBase, species, events, facets };

  const ledger = await pool.query<{ capture_id: string; field: string; value: string | null }>(
    `SELECT capture_id, field, value FROM (
       SELECT DISTINCT ON (capture_id, field, CASE WHEN field = 'tag' THEN lower(value) END)
              capture_id, field, value, op
       FROM lightroom_sync_ledger
       WHERE user_id = $1 AND catalog_uuid = $2 AND field IN ('tag', 'event') AND capture_id = ANY($3::uuid[])
       ORDER BY capture_id, field, CASE WHEN field = 'tag' THEN lower(value) END, id DESC) last
     WHERE op = 'add'`,
    [userId, catalogUuid, considered.map((p) => p.captureId)],
  );
  const synced = new Map<string, SyncPhoto["synced"]>();
  for (const l of ledger.rows) {
    const s = synced.get(l.capture_id) ?? { tags: [], event: null };
    if (l.field === "tag" && l.value) s.tags.push(l.value);
    else if (l.field === "event") s.event = l.value;
    synced.set(l.capture_id, s);
  }

  const learned = new Map<string, KeywordLink>();
  const photos: SyncPhoto[] = considered.map((p) => {
    const cur = current.get(p.captureId)!;
    const mapped = mapPhoto(p.keywords, ctx);
    const leaf = (uuid: string) => leafOf(p.keywords.find((k) => k.uuid === uuid)!);
    const learn = (uuid: string, l: Omit<KeywordLink, "keywordUuid" | "nameSeen">) => {
      const known = links.get(uuid);
      if (!known || renamed.has(uuid) || known.kind !== l.kind)
        learned.set(uuid, { keywordUuid: uuid, nameSeen: leaf(uuid), ...l });
    };
    if (mapped.species) learn(mapped.species.uuid, { kind: "species", entityId: mapped.species.speciesId, tag: null });
    for (const e of mapped.events) learn(e.uuid, { kind: "event", entityId: e.eventId, tag: null });
    for (const t of mapped.tags) learn(t.uuid, { kind: "tag", entityId: null, tag: t.tag });
    return {
      captureId: p.captureId,
      touchedMs: p.lightroom.touchedAt ? Date.parse(p.lightroom.touchedAt) : null,
      updatedMs: cur.updated_at.getTime(),
      mapped,
      current: {
        tags: cur.tags,
        speciesId: cur.species_id,
        confirmed: cur.identification_state === "confirmed",
        wildlife: cur.domain === "wildlife",
        tripId: cur.trip_id,
        tripIsEvent: cur.trip_kind === "event",
      },
      synced: synced.get(p.captureId) ?? { tags: [], event: null },
      gone: [
        ...cur.tags.map((t) => t.toLowerCase()).filter((t) => goneTags.has(t)),
        ...p.keywords.flatMap((k) => {
          const l = renamed.has(k.uuid) ? links.get(k.uuid) : undefined;
          return l?.kind === "tag" && l.tag ? [l.tag.toLowerCase()] : [];
        }),
        ...(cur.trip_id && goneEvents.has(cur.trip_id) ? [cur.trip_id] : []),
      ],
    };
  });
  const linked = {
    tags: new Set([...links.values()].flatMap((l) => (l.kind === "tag" && l.tag ? [l.tag.toLowerCase()] : []))),
    events: new Set([...links.values()].flatMap((l) => (l.kind === "event" && l.entityId ? [l.entityId] : []))),
  };
  const plan = planSync(photos, linked);
  const paused: Paused = {
    plan,
    links: [...learned.values()],
    dropLinks: gone.map(([uuid]) => uuid),
    photoLinks: considered.map((p) => ({
      captureId: p.captureId,
      imageUuid: p.lightroom.imageUuid,
      path: p.lightroom.catalogPath,
    })),
    readThrough,
    at: new Date().toISOString(),
  };
  if (isMassChange(plan)) {
    await pool.query(`UPDATE lightroom_catalogs SET paused = $3 WHERE user_id = $1 AND catalog_uuid = $2`, [
      userId,
      catalogUuid,
      JSON.stringify(paused),
    ]);
    return { batch: null, paused: true, photos: photos.length };
  }
  const batch = await applySync(userId, catalogUuid, paused, log);
  // The message only: a database error's detail can carry a person's name.
  await applyLightroomFaces(userId, cs.photos).catch((err: unknown) =>
    log.error({ err: err instanceof Error ? err.message : "unknown" }, "[lightroom] couldn't read named faces"),
  );
  return { batch, paused: false, photos: photos.length };
}

/** Applies or skips a paused read. Skipping moves the read on, so the same removals aren't asked again. */
export async function settlePaused(
  userId: string,
  catalogUuid: string,
  apply: boolean,
): Promise<string | null | false> {
  const res = await pool.query<{ paused: Paused | null }>(
    `SELECT paused FROM lightroom_catalogs WHERE user_id = $1 AND catalog_uuid = $2`,
    [userId, catalogUuid],
  );
  const paused = res.rows[0]?.paused;
  if (!paused) return false;
  if (apply) return applySync(userId, catalogUuid, paused, rootLog);
  await applySync(
    userId,
    catalogUuid,
    { ...paused, plan: { ...paused.plan, ops: [], twoEvents: [] }, links: [] },
    rootLog,
  );
  return null;
}

const SUMMARY_BATCHES = 20;
const SUMMARY_LISTED = 50;

/** The latest batches with their new events and two-event photos, and a paused read's size. */
export async function syncSummary(userId: string, catalogUuid: string) {
  const batches = await pool.query<{
    batch: string;
    at: Date;
    photos: number;
    tags_added: number;
    tags_removed: number;
    species: number;
    events: number;
  }>(
    `SELECT batch, min(at) AS at,
            count(DISTINCT capture_id) FILTER (WHERE field IN ('tag', 'species', 'event'))::int AS photos,
            count(*) FILTER (WHERE field = 'tag' AND op = 'add')::int AS tags_added,
            count(*) FILTER (WHERE field = 'tag' AND op = 'remove')::int AS tags_removed,
            count(*) FILTER (WHERE field = 'species' AND op = 'add')::int AS species,
            count(*) FILTER (WHERE field = 'event' AND op = 'add')::int AS events
     FROM lightroom_sync_ledger WHERE user_id = $1 AND catalog_uuid = $2 AND source = 'lightroom'
     GROUP BY batch ORDER BY min(at) DESC LIMIT $3`,
    [userId, catalogUuid, SUMMARY_BATCHES],
  );
  const ids = batches.rows.map((b) => b.batch);
  const notes = await pool.query<{
    batch: string;
    field: string;
    capture_id: string;
    value: string;
    name: string | null;
  }>(
    `SELECT l.batch, l.field, l.capture_id, l.value, t.name FROM lightroom_sync_ledger l
     LEFT JOIN trips t ON l.field = 'event_created' AND t.id::text = l.value
     WHERE l.user_id = $1 AND l.batch = ANY($2::uuid[]) AND l.field IN ('event_created', 'two_events')
     ORDER BY l.id`,
    [userId, ids],
  );
  const { paused, feed_paused: feedPaused } = (
    await pool.query<{ paused: Paused | null; feed_paused: FeedPaused | null }>(
      `SELECT paused, feed_paused FROM lightroom_catalogs WHERE user_id = $1 AND catalog_uuid = $2`,
      [userId, catalogUuid],
    )
  ).rows[0] ?? { paused: null, feed_paused: null };
  const ops = paused?.plan.ops ?? [];
  const merges = paused?.plan.merges ?? [];
  const names = new Map(
    (
      await pool.query<{ id: string; name: string }>(
        `SELECT id, name FROM trips WHERE user_id = $1 AND id = ANY($2::uuid[])`,
        [userId, merges.map((m) => m.from)],
      )
    ).rows.map((t) => [t.id, t.name]),
  );
  return {
    error: syncJob.status.error ?? null,
    paused: paused
      ? {
          at: paused.at,
          photos: new Set(ops.map((o) => o.captureId)).size,
          adds: ops.filter((o) => o.op === "add").length,
          removals: paused.plan.removals.tag + paused.plan.removals.event,
          // An event deleted since drops out.
          merges: merges.flatMap((m) => (names.has(m.from) ? [{ from: names.get(m.from)!, into: m.into }] : [])),
        }
      : null,
    toLightroom: feedPaused && !feedPaused.approved ? { at: feedPaused.at, removals: feedPaused.removals } : null,
    batches: batches.rows.map((b) => {
      const own = notes.rows.filter((n) => n.batch === b.batch);
      return {
        batch: b.batch,
        at: b.at.toISOString(),
        photos: b.photos,
        tagsAdded: b.tags_added,
        tagsRemoved: b.tags_removed,
        species: b.species,
        events: b.events,
        // An event deleted since drops out.
        newEvents: own
          .filter((n) => n.field === "event_created" && n.name !== null)
          .slice(0, SUMMARY_LISTED)
          .map((n) => ({ id: n.value, name: n.name! })),
        twoEvents: own
          .filter((n) => n.field === "two_events")
          .slice(0, SUMMARY_LISTED)
          .map((n) => ({ captureId: n.capture_id, ...(JSON.parse(n.value) as { kept: string; dropped: string[] }) })),
      };
    }),
  };
}

// The modified time each catalogue was last read at, so an unchanged one isn't read again.
const lastRead = new Map<string, number>();

async function tick(busy: () => boolean): Promise<void> {
  if (busy() || syncJob.status.running) return;
  const due = await pool.query<{ user_id: string; catalog_uuid: string; path: string }>(
    `SELECT user_id, catalog_uuid, path FROM lightroom_catalogs WHERE keep_in_step AND paused IS NULL`,
  );
  for (const c of due.rows) {
    const key = `${c.user_id}:${c.catalog_uuid}`;
    const mtime = await readyToRead(c.path, lastRead.get(key));
    if (mtime === null || busy()) continue;
    syncJob.start(() => resync(c.user_id, c.catalog_uuid));
    await syncJob.settled();
    if (!syncJob.status.error) lastRead.set(key, mtime);
  }
}

let timer: NodeJS.Timeout | null = null;

/** Starts the once-a-minute look; `busy` holds it off while a catalogue import or fix is running. */
export function startLightroomWatch(busy: () => boolean): void {
  timer ??= setInterval(() => {
    tick(busy).catch((err: unknown) => rootLog.warn({ err }, "[lightroom] keeping in step failed"));
  }, POLL_MS);
  timer.unref();
}
