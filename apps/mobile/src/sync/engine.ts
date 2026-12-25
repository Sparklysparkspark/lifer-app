// Pull deltas, push marks. Every step is small and resumable: cursors move only after a page is
// stored, queued edits stay until the hub confirms them, and a stopped run loses nothing.
import type { Db } from "../store/db";
import { deleteMeta, getMeta, setMeta } from "../store/meta";
import {
  applyAlbums,
  applyCaptureChanges,
  applyMembers,
  applySpots,
  applyTrips,
  type AlbumChange,
  type CaptureChange,
  type SpotChange,
  type TripChange,
} from "../store/library";
import { applyHubMark, getMark, isBlank, type Mark } from "../store/marks";
import { setPhotoModes } from "../store/photoModes";
import { HubError, HubUnreachable } from "./hubApi";
import { mirrorRegions } from "./regionMirror";
import { getRegionTree, pullRegionTree } from "./regionTree";
import { pullSearchVocab } from "./searchVocab";
import { inBatches, settled } from "./yield";

export interface SyncApi {
  get<T>(path: string, timeoutMs?: number): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
}

export interface HubMark {
  scientificName: string;
  state: "collected" | "seen" | null;
  coverPhotoId: string | null;
  firstCollected: string | null;
  bestQuality: number | null;
  cardCropX: number | null;
  cardCropY: number | null;
  cardCropSize: number | null;
  isTarget: boolean;
  needsBetterPhoto?: boolean;
  /** The hub's rendered loop for a video cover; changes without a new updatedAt. */
  coverClipKey?: string | null;
  coverClipSound?: boolean;
  updatedAt?: string;
}

export interface Preferences {
  nameDisplay: { main: string; also: string[] } | null;
  namingStyles: string[];
  sensitive: { enabled: boolean; added: string[]; removed: string[]; iucnStatuses: string[] };
  geoprivacy: { spotDefault: string };
  regions: { regionId: string | null; name: string; packIds: string[]; speciesCount: number }[];
}

export interface SyncResult {
  /** Whether the hub answered. */
  reached: boolean;
  /** Edits confirmed by the hub. */
  pushed: number;
  /** Edits replaced by a newer copy from the hub. */
  replaced: number;
  /** Captures added or changed. */
  pulled: number;
  /** The hub refused the device key: pair again. */
  unauthorized: boolean;
  /** The hub answered with an error part way: the next sync tries again. */
  failed?: boolean;
}

export interface SyncDeps {
  db: Db;
  api: SyncApi;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  onProgress?: (pulledSoFar: number) => void;
  /** The checklist being fetched, then null. */
  onRegion?: (name: string | null) => void;
}

/** Wait before an edit that failed to send is tried again: 5 s doubling to 15 min. */
export const backoffMs = (attempts: number): number => Math.min(15 * 60_000, 5000 * 2 ** Math.min(attempts, 10));

const rank = (s: Mark["state"]): number => (s === "collected" ? 2 : s === "seen" ? 1 : 0);

/**
 * The hub changed a mark since the version this phone saw. Newest wins, so the hub's copy is taken.
 * The one exception is a mark the hub never showed this phone (an on-its-own list meeting a library
 * for the first time): there nothing is lost, so the stronger state and any target flag are kept.
 */
export function resolveConflict(local: Mark, hub: HubMark): { mark: Mark; requeue: boolean } {
  const { coverClipKey, coverClipSound, ...rest } = hub;
  const theirs: Mark = {
    ...rest,
    needsBetterPhoto: hub.needsBetterPhoto ?? null,
    hubVersion: hub.updatedAt ?? null,
    coverClip: coverClipKey ?? null,
    coverClipSound: !!coverClipSound,
  };
  if (local.hubVersion !== null) return { mark: theirs, requeue: false };
  const state = rank(local.state) > rank(hub.state) ? local.state : hub.state;
  const isTarget = local.isTarget || hub.isTarget;
  return { mark: { ...theirs, state, isTarget }, requeue: state !== hub.state || isTarget !== hub.isTarget };
}

async function withRetry<T>(fn: () => Promise<T>, sleep: SyncDeps["sleep"]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const transient = e instanceof HubUnreachable || (e instanceof HubError && (e.status >= 500 || e.status === 429));
      if (!transient || attempt >= 2) throw e;
      await sleep(500 * 3 ** attempt);
    }
  }
}

async function pushMarks(d: SyncDeps, result: SyncResult): Promise<boolean> {
  const at = d.now().toISOString();
  const due = await d.db.all<{ ref: string }>(
    "SELECT ref FROM outbox WHERE kind = 'mark' AND (next_try_at IS NULL OR next_try_at <= ?) ORDER BY created_at LIMIT 500",
    [at],
  );
  const marks = (await Promise.all(due.map((r) => getMark(d.db, r.ref)))).filter((m): m is Mark => !!m);
  const gone = due.filter((r) => !marks.some((m) => m.scientificName === r.ref));
  for (const r of gone) await d.db.run("DELETE FROM outbox WHERE kind = 'mark' AND ref = ?", [r.ref]);
  if (!marks.length) return false;

  let reply: { applied: Record<string, string>; conflicts: HubMark[] };
  try {
    reply = await withRetry(
      () =>
        d.api.post("/sync/user-species", {
          items: marks.map((m) => ({
            scientificName: m.scientificName,
            state: m.state,
            coverPhotoId: m.coverPhotoId,
            firstCollected: m.firstCollected,
            bestQuality: m.bestQuality,
            cardCropX: m.cardCropX,
            cardCropY: m.cardCropY,
            cardCropSize: m.cardCropSize,
            isTarget: m.isTarget,
            // Left out until the hub has sent it, so the hub keeps its own.
            needsBetterPhoto: m.needsBetterPhoto ?? undefined,
            baseUpdatedAt: m.hubVersion,
          })),
        }),
      d.sleep,
    );
  } catch (e) {
    for (const m of marks) {
      const row = await d.db.get<{ attempts: number }>("SELECT attempts FROM outbox WHERE kind = 'mark' AND ref = ?", [
        m.scientificName,
      ]);
      const n = (row?.attempts ?? 0) + 1;
      await d.db.run(
        "UPDATE outbox SET attempts = ?, next_try_at = ? WHERE kind = 'mark' AND ref = ? AND created_at <= ?",
        [n, new Date(d.now().getTime() + backoffMs(n)).toISOString(), m.scientificName, at],
      );
    }
    throw e;
  }

  result.reached = true;
  let requeued = false;
  await d.db.tx(async () => {
    const conflicts = new Map(reply.conflicts.map((c) => [c.scientificName, c]));
    for (const m of marks) {
      const name = m.scientificName;
      const hubCopy = conflicts.get(name);
      // Edited again while this was in flight: that edit is newest, so it stays queued, based on the hub's latest.
      const newer = await d.db.get("SELECT 1 FROM outbox WHERE kind = 'mark' AND ref = ? AND created_at > ?", [
        name,
        at,
      ]);
      if (newer) {
        const version = hubCopy ? (hubCopy.updatedAt ?? null) : reply.applied[name];
        if (version !== undefined)
          await d.db.run("UPDATE marks SET hub_version = ? WHERE scientific_name = ?", [version, name]);
        if (!hubCopy && version) result.pushed++;
        continue;
      }
      if (hubCopy) {
        const { mark, requeue } = resolveConflict(m, hubCopy);
        const { hubVersion, coverClip, ...rest } = mark;
        await applyHubMark(d.db, { ...rest, updatedAt: hubVersion, coverClipKey: coverClip }, d.now());
        if (requeue) {
          await d.db.run("INSERT OR REPLACE INTO outbox (kind, ref, created_at) VALUES ('mark', ?, ?)", [name, at]);
          requeued = true;
        } else result.replaced++;
        continue;
      }
      const version = reply.applied[name];
      if (version) {
        await d.db.run("UPDATE marks SET hub_version = ? WHERE scientific_name = ?", [version, name]);
        result.pushed++;
      }
      // Not applied and not in conflict: the hub's catalogue lacks the species, so there is nothing to send.
      await d.db.run("DELETE FROM outbox WHERE kind = 'mark' AND ref = ?", [name]);
    }
  });
  return requeued;
}

interface Page<T> {
  items: T[];
  purged: ({ id: string } | { ref: string })[];
  last: { since: string; after: string } | null;
  next: { since: string; after: string } | null;
}

/** A feed's place, and the sync protocol it was read at (missing: 2). */
type Cursor = { since: string; after: string; protocol?: number };

async function pullFeed<T>(
  d: SyncDeps,
  key: string,
  path: string,
  apply: (items: T[], purged: string[]) => Promise<void>,
  protocol?: number,
  extra = "",
): Promise<number> {
  let cursor = await getMeta<Cursor>(d.db, `cursor.${key}`);
  let count = 0;
  const suffix = `${protocol ? `&protocol=${protocol}` : ""}${extra}`;
  for (;;) {
    const q = cursor
      ? `?since=${encodeURIComponent(cursor.since)}${cursor.after ? `&after=${encodeURIComponent(cursor.after)}` : ""}&limit=500${suffix}`
      : `?limit=500${suffix}`;
    const page = await withRetry(() => d.api.get<Page<T>>(`${path}${q}`), d.sleep);
    await settled();
    // Short transactions, so a screen's own queries never wait behind a long write. Every apply is an
    // upsert, so a run stopped halfway just repeats the page: the cursor moves only once it is stored.
    await inBatches(page.items, 100, (b) => d.db.tx(() => apply(b, [])));
    await inBatches(
      page.purged.map((p) => ("id" in p ? p.id : p.ref)),
      200,
      (b) => d.db.tx(() => apply([], b)),
    );
    if (page.last) await setMeta(d.db, `cursor.${key}`, protocol ? { ...page.last, protocol } : page.last);
    count += page.items.length;
    if (key === "captures") d.onProgress?.(count);
    if (!page.next) return count;
    cursor = page.next;
  }
}

/**
 * A smart album has rules, not member rows: the hub says which photos match (minus its exclusions)
 * and the phone keeps them as the album's members, replaced whole at every sync. The same reply
 * carries every album's cover as the desktop shows it, which can change with no album edit.
 */
async function pullSmartAlbums(d: SyncDeps): Promise<number> {
  const res = await withRetry(
    () =>
      d.api.get<{
        albums?: { id: string; captureIds: string[] }[];
        covers?: { id: string; coverPhotoId: string | null }[];
      }>("/companion/v1/albums/smart", 60_000),
    d.sleep,
  );
  await inBatches(res.covers ?? [], 200, (batch) =>
    d.db.tx(async () => {
      for (const c of batch)
        await d.db.run("UPDATE albums SET hub_cover_photo_id = ? WHERE id = ?", [c.coverPhotoId, c.id]);
    }),
  );
  // `covers` names every album the desktop has, so any other album here is one it deleted. Tombstones alone
  // miss some: the desktop forgets them once it has passed them on to a linked server.
  if (res.covers) {
    const live = new Set(res.covers.map((c) => c.id));
    const stale = (await d.db.all<{ id: string }>("SELECT id FROM albums"))
      .map((r) => r.id)
      .filter((id) => !live.has(id));
    await inBatches(stale, 200, (b) => d.db.tx(() => applyAlbums(d.db, [], b)));
  }
  const albums = res.albums ?? [];
  await inBatches(albums, 1, ([a]) =>
    d.db.tx(async () => {
      await d.db.run("DELETE FROM album_captures WHERE album_id = ?", [a.id]);
      for (let i = 0; i < a.captureIds.length; i += 200) {
        const ids = a.captureIds.slice(i, i + 200);
        await d.db.run(
          `INSERT OR IGNORE INTO album_captures (album_id, capture_id) VALUES ${ids.map(() => "(?, ?)").join(",")}`,
          ids.flatMap((id) => [a.id, id]),
        );
      }
    }),
  );
  return albums.length;
}

async function pullMarks(d: SyncDeps): Promise<void> {
  const { items } = await withRetry(() => d.api.get<{ items: HubMark[] }>("/sync/user-species"), d.sleep);
  await inBatches(items, 100, (batch) =>
    d.db.tx(async () => {
      // Checked inside the transaction, so an edit made while the list downloaded is never overwritten.
      const queued = new Set(
        (await d.db.all<{ ref: string }>("SELECT ref FROM outbox WHERE kind = 'mark'")).map((r) => r.ref),
      );
      for (const hub of batch) {
        if (queued.has(hub.scientificName)) continue;
        const mine = await getMark(d.db, hub.scientificName);
        // A mark stored before the phone kept Needs a better photo is taken again once to learn it.
        const known = mine?.needsBetterPhoto !== null || hub.needsBetterPhoto === undefined;
        const sameLoop = mine?.coverClip === (hub.coverClipKey ?? null);
        if (mine && mine.hubVersion === (hub.updatedAt ?? null) && known && sameLoop) continue;
        if (!mine && isBlank(hub)) continue;
        await applyHubMark(d.db, hub, d.now());
      }
    }),
  );
  // The list is every mark the hub holds, so one it once sent and no longer lists was deleted there.
  const live = new Set(items.map((m) => m.scientificName));
  const gone = (
    await d.db.all<{ scientific_name: string }>(
      "SELECT scientific_name FROM marks WHERE hub_version IS NOT NULL AND scientific_name NOT IN (SELECT ref FROM outbox WHERE kind = 'mark')",
    )
  )
    .map((r) => r.scientific_name)
    .filter((n) => !live.has(n));
  await inBatches(gone, 200, (b) =>
    d.db.tx(() =>
      d.db.run(
        `DELETE FROM marks WHERE hub_version IS NOT NULL AND scientific_name IN (${b.map(() => "?").join(",")})
           AND scientific_name NOT IN (SELECT ref FROM outbox WHERE kind = 'mark')`,
        b,
      ),
    ),
  );
}

/** Learns common names from the hub's photo list for species no checklist has named, a few pages at most. */
async function fillNames(d: SyncDeps, maxPages = 6): Promise<void> {
  const missing = () =>
    d.db.get<{ n: number }>(
      `SELECT count(*) AS n FROM species WHERE common_name IS NULL
         AND scientific_name IN (SELECT scientific_name FROM captures)`,
    );
  let cursor: string | null = null;
  for (let page = 0; page < maxPages && Number((await missing())?.n) > 0; page++) {
    const res: {
      items: { scientificName: string; commonName: string | null; taxonClass: string | null }[];
      nextCursor: string | null;
    } = await d.api.get(`/gallery?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    await inBatches(res.items, 100, (batch) =>
      d.db.tx(async () => {
        for (const i of batch)
          if (i.commonName)
            await d.db.run(
              "UPDATE species SET common_name = ?, taxon_class = COALESCE(taxon_class, ?) WHERE scientific_name = ? AND common_name IS NULL",
              [i.commonName, i.taxonClass, i.scientificName],
            );
      }),
    );
    if (!res.nextCursor) break;
    cursor = res.nextCursor;
  }
}

/**
 * The account's modes from the hub, kept for what the phone shows. A hub that answers speaks protocol 4,
 * returned so the photo feed sends every mode's photos; one too old to know modes means Wildlife.
 */
async function pullPhotoModes(d: SyncDeps): Promise<number | undefined> {
  try {
    const res = await withRetry(() => d.api.get<{ modes?: unknown }>("/sync/modes"), d.sleep);
    if (Array.isArray(res?.modes) && res.modes.every((m) => typeof m === "string")) {
      await setPhotoModes(d.db, res.modes);
      return 4;
    }
  } catch (e) {
    // 403: a desktop listener too old to forward it. Any other error keeps what's stored.
    if (!(e instanceof HubError) || e.status === 401) throw e;
    if (e.status !== 404 && e.status !== 403) return undefined;
  }
  await setPhotoModes(d.db, ["wildlife"]);
  return undefined;
}

/** One full pass: send queued edits, then fetch everything that changed. Never throws for an unreachable hub. */
export async function runSync(d: SyncDeps): Promise<SyncResult> {
  const result: SyncResult = { reached: false, pushed: 0, replaced: 0, pulled: 0, unauthorized: false };
  try {
    for (let pass = 0; pass < 2; pass++) if (!(await pushMarks(d, result))) break;
    const prefs = await withRetry(() => d.api.get<Preferences>("/sync/preferences"), d.sleep);
    await setMeta(d.db, "prefs", prefs);
    result.reached = true;
    // A hub too old for the tree keeps what the phone already has.
    await pullRegionTree(d).catch((e) => {
      if (!(e instanceof HubError) || e.status === 401 || e.status === 403) throw e;
    });
    await mirrorRegions(d, prefs, await getRegionTree(d.db));
    const protocol = await pullPhotoModes(d);
    // A pass from the start is a full copy of the hub's library: whatever it didn't send is gone there
    // (a hub can lose photos without telling the phone), so it goes here too. The pass is kept on disk,
    // so one cut off part way is finished by a later run.
    if (!(await getMeta(d.db, "cursor.captures"))) {
      await d.db.run("DELETE FROM capture_sweep");
      await setMeta(d.db, "sweep.captures", true);
    }
    const full = !!(await getMeta(d.db, "sweep.captures"));
    const applyCaptures = async (i: CaptureChange[], p: string[]) => {
      if (full && i.length)
        await d.db.run(
          `INSERT OR IGNORE INTO capture_sweep (id) VALUES ${i.map(() => "(?)").join(",")}`,
          i.map((c) => c.id),
        );
      return applyCaptureChanges(d.db, i, p);
    };
    // Once, when a cursor earned below protocol 3 meets a hub at 4: the photos outside Wildlife the
    // older feed held back. Its own cursor lets a run cut off part way carry on next time.
    const held = await getMeta<Cursor>(d.db, "cursor.captures");
    if (protocol && held && (held.protocol ?? 2) < 3) {
      result.pulled += await pullFeed(d, "catchup", "/sync/changes", applyCaptures, protocol, "&outsideWildlife=true");
      await setMeta(d.db, "cursor.captures", { ...held, protocol });
      await deleteMeta(d.db, "cursor.catchup");
    }
    result.pulled += await pullFeed<CaptureChange>(d, "captures", "/sync/changes", applyCaptures, protocol);
    if (full) {
      const stale = (
        await d.db.all<{ id: string }>("SELECT id FROM captures_all WHERE id NOT IN (SELECT id FROM capture_sweep)")
      ).map((r) => r.id);
      await inBatches(stale, 200, (b) => d.db.tx(() => applyCaptureChanges(d.db, [], b)));
      await d.db.run("DELETE FROM capture_sweep");
      await deleteMeta(d.db, "sweep.captures");
    }
    // A hub too old for one of these feeds still syncs the rest.
    const soft = (p: Promise<number>) =>
      p.catch((e) => {
        if (!(e instanceof HubError) || e.status === 401 || e.status === 403) throw e;
        return 0;
      });
    await soft(pullFeed<AlbumChange>(d, "albums", "/sync/albums", (i, p) => applyAlbums(d.db, i, p)));
    await soft(pullFeed<TripChange>(d, "trips", "/sync/trips", (i, p) => applyTrips(d.db, i, p)));
    await soft(pullFeed<SpotChange>(d, "spots", "/sync/saved-spots", (i, p) => applySpots(d.db, i, p)));
    await soft(
      pullFeed<{ albumId: string; captureId: string }>(d, "members", "/sync/album-captures", (i, p) =>
        applyMembers(d.db, i, p),
      ),
    );
    await soft(pullSearchVocab(d).then(() => 0));
    await soft(pullSmartAlbums(d));
    await pullMarks(d);
    await fillNames(d).catch(() => undefined);
    await setMeta(d.db, "lastSyncAt", d.now().toISOString());
  } catch (e) {
    if (e instanceof HubError && (e.status === 401 || e.status === 403)) {
      result.reached = true;
      result.unauthorized = true;
    } else if (e instanceof HubError) result.failed = true;
    else if (!(e instanceof HubUnreachable)) throw e;
  }
  return result;
}

/** Edits still waiting to reach the hub. */
export const pendingCount = async (db: Db): Promise<number> =>
  Number((await db.get<{ n: number }>("SELECT count(*) AS n FROM outbox"))?.n ?? 0);
