// What a Lightroom catalogue would change in Lifer, as the preview shows it and as the apply job
// writes it. Pure: nothing here touches the database, so both read the same plan.
import type { MappedPhoto } from "./keywordMap.js";
import type { AlbumChange, ChangeSet, InBoth, InBothKind, LightroomFlag, PhotoChange } from "./types.js";

export const GROUPS = ["ratings", "flags", "keywords", "locations", "albums", "smartAlbums"] as const;
export type Group = (typeof GROUPS)[number];

export interface GroupPreview {
  group: Group;
  /** Items the catalogue has for this kind. */
  total: number;
  /** Items that would change something in Lifer. */
  willChange: number;
  /** Items where Lifer already has a different value; Lifer's wins unless the user switches it. */
  conflicts: number;
  samples: string[];
}

export interface InBothItem {
  captureId: string;
  photoId: string | null;
  path: string;
  lrPath: string;
  /** Lifer wrote its file, so it goes once Lightroom's is used. */
  managed: boolean;
  others: { captureId: string; photoId: string | null; path: string }[];
}

export interface InBothPreview {
  total: number;
  same: number;
  copy: number;
  offline: number;
  unsure: number;
  double: number;
  kept: number;
  /** The first of each to act on; the actions cover all of them. */
  lists: Record<"copy" | "offline" | "unsure" | "double", InBothItem[]>;
}

export interface Preview {
  total: number;
  matched: number;
  inBoth: InBothPreview;
  notInLifer: number;
  /** Folders to add so those photos come into Lifer. */
  addFolders: string[];
  /** Left out by a folder import as not wildlife. */
  noWildlife: number;
  /** Set aside by a folder import, waiting on the Review page for a species. */
  needSpecies: number;
  needSpeciesFolders: string[];
  groups: GroupPreview[];
  unmapped: { kind: string; name: string; reason: string }[];
  /** What the catalogue holds across every photo in scope, in Lifer or not: photos with each mark. */
  holds: { folders: number; ratings: number; flags: number; keywords: number; locations: number; albums: number };
  /** Colour labels and captions are in the catalogue but have nowhere to go in Lifer. */
  leftOut: { labels: number; captions: number };
}

// About 100 m: a Lightroom point this close to Lifer's counts as the same place.
const SAME_PLACE_DEG = 0.001;
const SAMPLES = 3;

const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const samePlace = (p: PhotoChange) =>
  p.current?.lat != null &&
  p.current.lon != null &&
  Math.abs(p.current.lat - p.lat!) < SAME_PLACE_DEG &&
  Math.abs(p.current.lon - p.lon!) < SAME_PLACE_DEG;

/** Tags a photo would gain: its keywords Lifer doesn't have yet. */
const newTags = (p: PhotoChange) => {
  const seen = new Set(p.current?.tags.map((t) => t.toLowerCase()));
  const add: string[] = [];
  for (const k of p.keywords.map((k) => k.trim())) {
    if (k && !seen.has(k.toLowerCase())) {
      seen.add(k.toLowerCase());
      add.push(k);
    }
  }
  return add;
};

// Enough to look through; tens of thousands stay counted, not listed.
export const IN_BOTH_LISTED = 200;

function inBothPreview(all: InBoth[]): InBothPreview {
  const count = (kinds: InBothKind[]) => all.filter((b) => kinds.includes(b.kind)).length;
  const list = (kind: InBothKind) =>
    all
      .filter((b) => b.kind === kind)
      .slice(0, IN_BOTH_LISTED)
      .map((b) => ({
        captureId: b.captureId,
        photoId: b.photoId,
        path: b.path,
        lrPath: b.lrPath,
        managed: b.managed,
        others: b.others.map((o) => ({ captureId: o.captureId, photoId: o.photoId, path: o.path })),
      }));
  return {
    total: all.length,
    same: count(["same"]),
    copy: count(["copy"]),
    offline: count(["offline"]),
    // Not checked yet counts as unsure.
    unsure: count(["unsure", "pending"]),
    double: count(["double"]),
    kept: count(["kept"]),
    lists: { copy: list("copy"), offline: list("offline"), unsure: list("unsure"), double: list("double") },
  };
}

export function buildPreview(cs: ChangeSet): Preview {
  const here = cs.photos.filter((p) => p.captureId && p.current);
  const row = (
    group: Group,
    rows: { name: string; change: boolean; conflict: boolean; note: string }[],
  ): GroupPreview => ({
    group,
    total: rows.length,
    willChange: rows.filter((r) => r.change && !r.conflict).length,
    conflicts: rows.filter((r) => r.conflict).length,
    samples: rows
      .filter((r) => r.change)
      .slice(0, SAMPLES)
      .map((r) => `${r.name}: ${r.note}`),
  });

  const ratings = here
    .filter((p) => p.rating != null)
    .map((p) => ({
      name: fileName(p.path),
      change: p.current!.rating !== p.rating,
      conflict: p.current!.rating != null && p.current!.rating !== p.rating,
      note: `${p.rating} star${p.rating === 1 ? "" : "s"}`,
    }));
  const flags = here
    .filter((p) => p.flag)
    .map((p) => ({
      name: fileName(p.path),
      change: p.current!.flag !== p.flag,
      conflict: p.current!.flag != null && p.current!.flag !== p.flag,
      note: p.flag!,
    }));
  const keywords = here
    .filter((p) => p.keywords.length > 0)
    .map((p) => {
      const add = newTags(p);
      return { name: fileName(p.path), change: add.length > 0, conflict: false, note: add.join(", ") };
    });
  const locations = here
    .filter((p) => p.lat != null && p.lon != null)
    .map((p) => ({
      name: fileName(p.path),
      change: !samePlace(p),
      conflict: p.current!.lat != null && !samePlace(p),
      note: `${p.lat!.toFixed(4)}, ${p.lon!.toFixed(4)}`,
    }));
  const albumRows = (smart: boolean) =>
    cs.albums
      .filter((a) => (a.rules !== null) === smart)
      .map((a) => ({
        name: a.name,
        // An album made by an earlier import only gains the photos it lacks.
        change: a.albumId === null || (a.toAdd ?? 0) > 0,
        conflict: false,
        note: smart ? "smart album" : `${a.captureIds.length} ${a.captureIds.length === 1 ? "photo" : "photos"}`,
      }));

  return {
    total: cs.total,
    matched: here.length,
    inBoth: inBothPreview(cs.inBoth),
    notInLifer: cs.notInLifer.length,
    addFolders: cs.addFolders,
    noWildlife: cs.noWildlife,
    needSpecies: cs.needSpecies,
    needSpeciesFolders: cs.needSpeciesFolders,
    groups: [
      row("ratings", ratings),
      row("flags", flags),
      row("keywords", keywords),
      row("locations", locations),
      row("albums", albumRows(false)),
      row("smartAlbums", albumRows(true)),
    ],
    unmapped: cs.unmapped,
    holds: {
      folders: new Set(cs.photos.map((p) => p.path.replace(/[\\/][^\\/]*$/, ""))).size,
      ratings: cs.photos.filter((p) => p.rating != null).length,
      flags: cs.photos.filter((p) => p.flag).length,
      keywords: cs.photos.filter((p) => p.keywords.length > 0).length,
      locations: cs.photos.filter((p) => p.lat != null && p.lon != null).length,
      albums: cs.albums.length,
    },
    leftOut: {
      labels: here.filter((p) => p.label).length,
      captions: here.filter((p) => p.caption).length,
    },
  };
}

export interface CaptureEdit {
  id: string;
  rating?: number;
  flag?: LightroomFlag;
  tags?: string[];
  lat?: number;
  lon?: number;
}

/** Per photo, the values to write for the chosen groups; Lifer's own value is kept unless `lightroomWins`. */
export function planEdits(cs: ChangeSet, groups: ReadonlySet<Group>, lightroomWins: boolean): CaptureEdit[] {
  const edits: CaptureEdit[] = [];
  const seen = new Set<string>();
  for (const p of cs.photos) {
    // A file listed twice (two catalogue entries, one capture) is written once.
    if (!p.captureId || !p.current || seen.has(p.captureId)) continue;
    seen.add(p.captureId);
    const e: CaptureEdit = { id: p.captureId };
    const cur = p.current;
    if (groups.has("ratings") && p.rating != null && cur.rating !== p.rating && (cur.rating == null || lightroomWins))
      e.rating = p.rating;
    if (groups.has("flags") && p.flag && cur.flag !== p.flag && (cur.flag == null || lightroomWins)) e.flag = p.flag;
    if (groups.has("keywords")) {
      const add = newTags(p);
      if (add.length > 0) e.tags = [...cur.tags, ...add];
    }
    if (
      groups.has("locations") &&
      p.lat != null &&
      p.lon != null &&
      !samePlace(p) &&
      (cur.lat == null || lightroomWins)
    ) {
      e.lat = p.lat;
      e.lon = p.lon;
    }
    if (Object.keys(e).length > 1) edits.push(e);
  }
  return edits;
}

export function plannedAlbums(cs: ChangeSet, groups: ReadonlySet<Group>): AlbumChange[] {
  return cs.albums.filter((a) => (a.rules ? groups.has("smartAlbums") : groups.has("albums")));
}

/** One photo as the automatic re-read sees it: Lightroom's mapped keywords beside Lifer's values. */
export interface SyncPhoto {
  captureId: string;
  /** When Lightroom last touched the photo, ms; null when the catalogue doesn't say. */
  touchedMs: number | null;
  /** captures_all.updated_at, ms. */
  updatedMs: number;
  mapped: MappedPhoto;
  current: {
    tags: string[];
    speciesId: string | null;
    confirmed: boolean;
    wildlife: boolean;
    tripId: string | null;
    /** The photo's trip is an event, which sync may change; a trip of kind `trip` stays. */
    tripIsEvent: boolean;
  };
  /** Values sync carried here before (the ledger's last word on each was add). */
  synced: { tags: string[]; event: string | null };
  /** Tags (lowercased) and event ids whose keyword was renamed, merged or deleted in Lightroom. That
   *  change has no time, so taking them off goes to Lightroom whatever the photo's times say. */
  gone?: string[];
}

export interface SyncOp {
  captureId: string;
  field: "tag" | "species" | "event";
  op: "add" | "remove";
  /** A tag, a species id, or an event id; `newEvent` names an event the apply makes. */
  value: string | null;
  newEvent?: string;
  keywordUuid: string | null;
}

export interface SyncPlan {
  ops: SyncOp[];
  /** Photos with two event keywords: Lifer keeps the newest. */
  twoEvents: { captureId: string; kept: string; dropped: string[] }[];
  /** Events whose keyword went while their photos gained another event keyword (a Lightroom merge):
   *  the event's id and the name its photos would move to. */
  merges: { from: string; into: string }[];
  /** Removals per kind, beside the assignments of that kind the photos hold now, for the guard. */
  removals: { tag: number; event: number };
  held: { tag: number; event: number };
}

// A restored backup or a scope change shows up as a wave of removals; past these it waits to be asked.
// Merging events is a grouping choice, so it always waits for the person.
export const MASS_REMOVALS = 500;
const ROOT_SHARE = 0.2;
// A fifth of a handful is one keyword, not an accident.
const ROOT_SHARE_FLOOR = 25;

export function isMassChange(plan: SyncPlan): boolean {
  const total = plan.removals.tag + plan.removals.event;
  const share = (k: "tag" | "event") =>
    plan.removals[k] >= ROOT_SHARE_FLOOR && plan.removals[k] > plan.held[k] * ROOT_SHARE;
  return plan.merges.length > 0 || total > MASS_REMOVALS || share("tag") || share("event");
}

/** The changes a re-read makes in Lifer. Newest wins per photo (Lightroom's touch time against
 *  Lifer's updated_at, a tie or no time to Lightroom); a confirmed species beats a keyword; removals
 *  mirror only linked values (`linked`) and values sync carried. */
export function planSync(
  photos: SyncPhoto[],
  linked: { tags: ReadonlySet<string>; events: ReadonlySet<string> },
): SyncPlan {
  const plan: SyncPlan = {
    ops: [],
    twoEvents: [],
    merges: [],
    removals: { tag: 0, event: 0 },
    held: { tag: 0, event: 0 },
  };
  for (const p of photos) {
    const { current: cur, mapped, captureId } = p;
    const liferNewer = p.touchedMs !== null && p.updatedMs > p.touchedMs;
    const gone = new Set(p.gone);
    const op = (o: Omit<SyncOp, "captureId">) => plan.ops.push({ captureId, ...o });
    plan.held.tag += cur.tags.length;
    if (cur.tripIsEvent) plan.held.event++;

    const has = new Set(cur.tags.map((t) => t.toLowerCase()));
    const want = new Set(mapped.tags.map((t) => t.tag.toLowerCase()));
    const carried = new Set(p.synced.tags.map((t) => t.toLowerCase()));
    for (const t of mapped.tags)
      if (!has.has(t.tag.toLowerCase()) && !(carried.has(t.tag.toLowerCase()) && liferNewer))
        op({ field: "tag", op: "add", value: t.tag, keywordUuid: t.uuid });
    for (const t of cur.tags) {
      const k = t.toLowerCase();
      if (!want.has(k) && (!liferNewer || gone.has(k)) && (carried.has(k) || linked.tags.has(k) || gone.has(k))) {
        op({ field: "tag", op: "remove", value: t, keywordUuid: null });
        plan.removals.tag++;
      }
    }

    const sp = mapped.species;
    if (sp && cur.wildlife && !cur.confirmed) {
      if (cur.speciesId) op({ field: "species", op: "remove", value: cur.speciesId, keywordUuid: null });
      op({ field: "species", op: "add", value: sp.speciesId, keywordUuid: sp.uuid });
    }

    // A photo in a trip keeps it: trips aren't mapped.
    if (cur.tripId && !cur.tripIsEvent) continue;
    const ev = mapped.events[mapped.events.length - 1];
    if (mapped.events.length > 1)
      plan.twoEvents.push({ captureId, kept: ev.name, dropped: mapped.events.slice(0, -1).map((e) => e.name) });
    const had = cur.tripIsEvent ? cur.tripId : null;
    const lightroomWins = !liferNewer || (had !== null && gone.has(had));
    if (ev && (ev.eventId === null || ev.eventId !== had) && (!had || lightroomWins)) {
      if (had) op({ field: "event", op: "remove", value: had, keywordUuid: null });
      if (had && gone.has(had) && !plan.merges.some((m) => m.from === had && m.into === ev.name))
        plan.merges.push({ from: had, into: ev.name });
      op({
        field: "event",
        op: "add",
        value: ev.eventId,
        keywordUuid: ev.uuid,
        ...(ev.eventId === null && { newEvent: ev.name }),
      });
    } else if (!ev && had && lightroomWins && (p.synced.event === had || linked.events.has(had) || gone.has(had))) {
      op({ field: "event", op: "remove", value: had, keywordUuid: null });
      plan.removals.event++;
    }
  }
  return plan;
}
