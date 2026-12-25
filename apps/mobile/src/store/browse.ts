// Reads that the Collection, Gallery, Albums, Trips and Stats screens need on top of the base store.
// Everything here is a local read; nothing writes.
import { TIER_ORDER } from "@lifer/shared";
import type { Db, Param } from "./db";
import type { GridPhoto } from "./library";
import { toCrop, type Crop } from "../photos/crop";
import { FEATURED_SQL, SPECIES_SQL, speciesFrom, type RawSpecies, type SpeciesRow } from "./marks";
import { getRegionTree, type TreeNode } from "../sync/regionTree";
import { inBatches } from "../sync/yield";

/** World 0, continent 1, country 2 in the hub's region tree. */
const COUNTRY_DEPTH = 2;

export interface CollectionSpecies extends SpeciesRow {
  vagrant: boolean;
  /** The tier in the region shown; null for Everywhere. `tier` is this, else the worldwide one. */
  localTier: string | null;
  localTierReason: string | null;
  worldTier: string | null;
  needsBetterPhoto: boolean;
  taxonOrder: string | null;
  family: string | null;
  sortOrder: number | null;
}

/** Every species of a kept region (or every species the phone knows, for Everywhere), with its status. */
export async function listCollection(db: Db, regionKey: string | null): Promise<CollectionSpecies[]> {
  type Raw = RawSpecies & {
    vagrant: number;
    local_tier: string | null;
    local_tier_reason: string | null;
    taxon_order: string | null;
    family: string | null;
    sort_order: number | null;
    needs_better_photo: number | null;
  };
  const rows = await db.all<Raw>(
    regionKey
      ? `SELECT x.*, r.vagrant, r.tier AS local_tier, r.tier_reason AS local_tier_reason FROM (${SPECIES_SQL}) x
         JOIN region_species r ON r.region_key = ? AND r.scientific_name = x.scientific_name`
      : `SELECT x.*, COALESCE((SELECT max(r.vagrant) FROM region_species r WHERE r.scientific_name = x.scientific_name), 0) AS vagrant,
           NULL AS local_tier, NULL AS local_tier_reason
         FROM (${SPECIES_SQL}) x`,
    regionKey ? [regionKey] : [],
  );
  return rows.map((r) => ({
    ...speciesFrom(r),
    tier: r.local_tier ?? r.tier,
    vagrant: !!r.vagrant,
    localTier: r.local_tier,
    localTierReason: r.local_tier_reason,
    worldTier: r.tier,
    needsBetterPhoto: !!r.needs_better_photo,
    taxonOrder: r.taxon_order,
    family: r.family,
    sortOrder: r.sort_order,
  }));
}

/**
 * Where each photographed species' photos were taken against a hub region (its whole subtree): "here" with
 * one there, else "elsewhere" with one placed anywhere. Species whose photos have no region are absent.
 */
export async function photographedWhere(db: Db, hubRegionId: string): Promise<Map<string, "here" | "elsewhere">> {
  const rows = await db.all<{ scientific_name: string; here: number }>(
    `WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT r.id FROM search_regions r JOIN tree t ON r.parent_id = t.id OR r.home_country_id = t.id)
     SELECT scientific_name, max(region_id IN (SELECT id FROM tree)) AS here FROM captures
     WHERE hidden = 0 AND photo_id IS NOT NULL AND region_id IS NOT NULL GROUP BY scientific_name`,
    [hubRegionId],
  );
  return new Map(rows.map((r) => [r.scientific_name, r.here ? "here" : "elsewhere"]));
}

export interface PhotoPlaces {
  country: { id: string; name: string };
  /** The region itself when it is a province: below its country with no regions under it (not a group). */
  province: { id: string; name: string } | null;
}

/** The places Include photos from offers for a hub region, as the desktop's: its country (a province shown under
 *  its continent has its home country) and the province. Null above country level or before the region tree syncs. */
export async function photoPlaces(db: Db, hubRegionId: string): Promise<PhotoPlaces | null> {
  const tree = await getRegionTree(db);
  const byId = new Map(tree.map((n) => [n.id, n]));
  const node = byId.get(hubRegionId);
  if (!node) return null;
  let up: TreeNode | undefined = node;
  while (up && up.depth > COUNTRY_DEPTH) up = up.parentId ? byId.get(up.parentId) : undefined;
  const home = await db.get<{ id: string; name: string }>(
    "SELECT h.id, h.name FROM search_regions r JOIN search_regions h ON h.id = r.home_country_id WHERE r.id = ?",
    [hubRegionId],
  );
  const country = home ?? (up?.depth === COUNTRY_DEPTH ? { id: up.id, name: up.name } : null);
  if (!country) return null;
  const leaf = country.id !== node.id && !tree.some((n) => n.parentId === node.id);
  return { country, province: leaf ? { id: node.id, name: node.name } : null };
}

/** A species' own tier in one kept region and why it is missing; null when it is not on that list. */
export const regionTier = (
  db: Db,
  regionKey: string,
  scientificName: string,
): Promise<{ tier: string | null; reason: string | null } | null> =>
  db.get<{ tier: string | null; reason: string | null }>(
    "SELECT tier, tier_reason AS reason FROM region_species WHERE region_key = ? AND scientific_name = ?",
    [regionKey, scientificName],
  );

/** Years with at least one photo, newest first. */
export async function photoYears(db: Db): Promise<string[]> {
  return (
    await db.all<{ y: string }>(
      `SELECT DISTINCT substr(taken_at, 1, 4) AS y FROM captures WHERE photo_id IS NOT NULL AND hidden = 0 AND taken_at IS NOT NULL
       ORDER BY y DESC`,
    )
  ).map((r) => r.y);
}

export async function speciesPhotographedIn(db: Db, year: string): Promise<Set<string>> {
  return new Set(
    (
      await db.all<{ scientific_name: string }>(
        "SELECT DISTINCT scientific_name FROM captures WHERE hidden = 0 AND photo_id IS NOT NULL AND substr(taken_at, 1, 4) = ?",
        [year],
      )
    ).map((r) => r.scientific_name),
  );
}

export interface ShapedPhoto extends GridPhoto {
  width: number | null;
  height: number | null;
  /** "video" plays (paired only); otherwise a still. */
  kind?: string;
  /** The species name, for the tile's spoken label. */
  name: string | null;
}

/** `prev` when every photo in `next` is the same, else `next`: a sync that changed nothing hands a grid the
 *  list it already has, so nothing is sent again and nothing moves. */
export function keepSame<T extends object>(prev: T[] | null, next: T[]): T[] {
  if (!prev || prev.length !== next.length) return next;
  for (let i = 0; i < next.length; i++) {
    const a = prev[i] as Record<string, unknown>;
    const b = next[i] as Record<string, unknown>;
    for (const k in b) if (a[k] !== b[k]) return next;
  }
  return prev;
}

export interface LibraryFilter {
  /** Featured photos: each species' cover, as the desktop's Featured filter. */
  featured?: boolean;
  /** Taxon classes of the chosen animal groups. */
  taxonClasses?: string[];
  tripId?: string;
  albumId?: string;
  year?: string;
  /** As the desktop's RAW files filter: hide or show only photos whose only file is a RAW. */
  raw?: "hide" | "only";
  /** As the desktop's Edited photos filter: only those with a RAW behind them, or none of those. */
  edited?: "with" | "without";
  sort?: "oldest" | "rating";
  /** Videos too: they play from the hub, so only while paired. */
  videos?: boolean;
  /** `library` reads every mode that is on; the default reads Wildlife only. */
  scope?: Scope;
  /** Only photos taken at this place label. */
  place?: string;
}

export type Scope = "wildlife" | "library";

/** The view a scope reads. */
export const scopeTable = (scope: Scope = "wildlife") => (scope === "library" ? "library_captures" : "captures");

const ORDER = {
  newest: "c.taken_at IS NULL, c.taken_at DESC, c.id",
  oldest: "c.taken_at IS NULL, c.taken_at, c.id",
  rating: "c.rating IS NULL, c.rating DESC, c.taken_at DESC, c.id",
};

/** The library newest first with each photo's shape and species, narrowed by the Gallery's filters. */
export function libraryShapes(db: Db, filter: LibraryFilter = {}, limit = -1): Promise<ShapedPhoto[]> {
  const where: string[] = [
    "c.photo_id IS NOT NULL",
    "c.hidden = 0",
    filter.videos ? "c.kind IN ('image', 'video')" : "c.kind = 'image'",
  ];
  const params: Param[] = [];
  if (filter.featured) where.push(`c.photo_id IN (${FEATURED_SQL})`);
  if (filter.taxonClasses) {
    where.push(
      `c.scientific_name IN (SELECT scientific_name FROM species WHERE taxon_class IN (${filter.taxonClasses.map(() => "?").join(",") || "NULL"}))`,
    );
    params.push(...filter.taxonClasses);
  }
  if (filter.tripId) {
    where.push("c.trip_id = ?");
    params.push(filter.tripId);
  }
  if (filter.albumId) {
    where.push("c.id IN (SELECT capture_id FROM album_captures WHERE album_id = ?)");
    params.push(filter.albumId);
  }
  if (filter.year) {
    where.push("substr(c.taken_at, 1, 4) = ?");
    params.push(filter.year);
  }
  if (filter.place) {
    where.push("c.location_label = ?");
    params.push(filter.place);
  }
  if (filter.raw === "hide") where.push("c.raw IS NOT 'only'");
  if (filter.raw === "only") where.push("c.raw = 'only'");
  if (filter.edited === "with") where.push("c.raw IS NOT NULL");
  if (filter.edited === "without") where.push("c.raw IS NOT 'with'");
  return db.all<ShapedPhoto>(
    `SELECT c.photo_id AS photoId, c.taken_at AS takenAt, c.width, c.height, c.kind, COALESCE(sp.common_name, c.scientific_name) AS name
     FROM ${scopeTable(filter.scope)} c LEFT JOIN species sp ON sp.scientific_name = c.scientific_name
     WHERE ${where.join(" AND ")} ORDER BY ${ORDER[filter.sort ?? "newest"]} LIMIT ?`,
    [...params, limit],
  );
}

/** The place most photos of each month were taken, for the month headings ("May 2026, Tofino"). */
export async function monthPlaces(db: Db, scope: Scope = "wildlife"): Promise<Record<string, string>> {
  const rows = await db.all<{ m: string; place: string; n: number }>(
    `SELECT substr(taken_at, 1, 7) AS m, location_label AS place, count(*) AS n FROM ${scopeTable(scope)}
     WHERE photo_id IS NOT NULL AND hidden = 0 AND taken_at IS NOT NULL AND location_label IS NOT NULL AND location_label <> ''
     GROUP BY m, place ORDER BY m, n DESC`,
  );
  const out: Record<string, string> = {};
  for (const r of rows) out[r.m] ??= r.place;
  return out;
}

export interface PlaceRow {
  label: string;
  count: number;
  newest: string | null;
  coverPhotoId: string;
}

/** Each place label in the shown modes with its photos, newest date and best photo, newest first; photos with no place are left out. */
export function listPlaces(db: Db, query?: string): Promise<PlaceRow[]> {
  const q = query?.trim().toLowerCase();
  return db
    .all<{ label: string; n: number; newest: string | null; best: string }>(
      // One grouped pass: the best photo is the max of rating, date, then id joined into one sortable string.
      `SELECT location_label AS label, count(*) AS n, max(taken_at) AS newest,
         max((COALESCE(rating, -1) + 1) || COALESCE(taken_at, '') || '|' || photo_id) AS best
       FROM library_captures
       WHERE photo_id IS NOT NULL AND hidden = 0 AND kind = 'image' AND location_label IS NOT NULL AND location_label <> ''
       GROUP BY location_label ORDER BY newest IS NULL, newest DESC, label COLLATE NOCASE`,
    )
    .then((rows) =>
      rows
        .filter((r) => !q || r.label.toLowerCase().includes(q))
        .map((r) => ({
          label: r.label,
          count: Number(r.n),
          newest: r.newest,
          coverPhotoId: r.best.slice(r.best.indexOf("|") + 1),
        })),
    );
}

export interface PhotoInfo {
  captureId: string;
  scientificName: string;
  takenAt: string | null;
  place: string | null;
  tags: string[];
  trip: { id: string; name: string } | null;
  albums: string[];
}

/** Reads every mode that is on, so the viewer works for a General photo too. */
export async function photoInfo(db: Db, photoId: string): Promise<PhotoInfo | null> {
  const c = await db.get<{
    id: string;
    scientific_name: string | null;
    taken_at: string | null;
    location_label: string | null;
    tags: string;
    trip_id: string | null;
  }>(
    "SELECT id, scientific_name, taken_at, location_label, tags, trip_id FROM library_captures WHERE photo_id = ? LIMIT 1",
    [photoId],
  );
  if (!c) return null;
  const trip = c.trip_id
    ? await db.get<{ id: string; name: string }>("SELECT id, name FROM trips WHERE id = ?", [c.trip_id])
    : null;
  const albums = await db.all<{ name: string }>(
    "SELECT a.name FROM albums a JOIN album_captures ac ON ac.album_id = a.id WHERE ac.capture_id = ? ORDER BY a.name COLLATE NOCASE",
    [c.id],
  );
  return {
    captureId: c.id,
    scientificName: c.scientific_name ?? "",
    takenAt: c.taken_at,
    place: c.location_label,
    tags: JSON.parse(c.tags || "[]") as string[],
    trip,
    albums: albums.map((a) => a.name),
  };
}

export interface AlbumRow {
  id: string;
  name: string;
  count: number;
  coverPhotoId: string | null;
  /** The crop of the cover the user chose; none when Lifer picked the cover. */
  coverCrop: Crop | null;
}

export async function listAlbums(db: Db): Promise<AlbumRow[]> {
  const rows = await db.all<{
    id: string;
    name: string;
    cover: string | null;
    chosen: string | null;
    cx: number | null;
    cy: number | null;
    cs: number | null;
    n: number;
  }>(
    `SELECT a.id, a.name, a.cover_photo_id AS chosen, a.cover_crop_x AS cx, a.cover_crop_y AS cy, a.cover_crop_size AS cs,
       COALESCE((SELECT c.photo_id FROM library_captures c WHERE c.photo_id = a.cover_photo_id AND c.hidden = 0),
                (SELECT c.photo_id FROM library_captures c WHERE c.photo_id = a.hub_cover_photo_id AND c.hidden = 0),
                (SELECT c.photo_id FROM album_captures ac JOIN library_captures c ON c.id = ac.capture_id
                  WHERE ac.album_id = a.id AND c.photo_id IS NOT NULL AND c.hidden = 0 AND c.kind = 'image'
                  ORDER BY c.rating DESC, c.taken_at DESC LIMIT 1)) AS cover,
       (SELECT count(*) FROM album_captures ac JOIN library_captures c ON c.id = ac.capture_id
          WHERE ac.album_id = a.id AND c.photo_id IS NOT NULL AND c.hidden = 0) AS n
     FROM albums a`,
  );
  return rows
    .map((r) => ({
      id: r.id,
      name: r.name,
      count: Number(r.n),
      coverPhotoId: r.cover,
      coverCrop: r.cover && r.cover === r.chosen ? toCrop(r.cx, r.cy, r.cs) : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

export interface SpeciesFacts {
  firstPhotographed: string | null;
  lastSeen: string | null;
  photos: number;
}

export async function speciesFacts(db: Db, scientificName: string): Promise<SpeciesFacts> {
  const c = await db.get<{ first: string | null; last: string | null; n: number }>(
    `SELECT min(taken_at) AS first, max(taken_at) AS last, count(*) AS n FROM captures
     WHERE scientific_name = ? AND hidden = 0 AND photo_id IS NOT NULL`,
    [scientificName],
  );
  return { firstPhotographed: c?.first ?? null, lastSeen: c?.last ?? null, photos: Number(c?.n ?? 0) };
}

/** A thumbnail photo for each trip: its cover capture, else its best photo. */
export async function tripCovers(db: Db): Promise<Record<string, string>> {
  const rows = await db.all<{ id: string; cover: string | null }>(
    `SELECT t.id, COALESCE((SELECT c.photo_id FROM library_captures c WHERE c.id = t.cover_capture_id AND c.photo_id IS NOT NULL),
       (SELECT c.photo_id FROM library_captures c WHERE c.trip_id = t.id AND c.photo_id IS NOT NULL AND c.hidden = 0 AND c.kind = 'image'
          ORDER BY c.rating DESC, c.taken_at DESC LIMIT 1)) AS cover FROM trips t`,
  );
  return Object.fromEntries(rows.filter((r) => r.cover).map((r) => [r.id, r.cover as string]));
}

/** The crop of each trip's chosen cover photo (trips whose cover Lifer picked have none). */
export async function tripCoverCrops(db: Db): Promise<Record<string, Crop>> {
  const rows = await db.all<{ id: string; cx: number | null; cy: number | null; cs: number | null }>(
    `SELECT t.id, t.cover_crop_x AS cx, t.cover_crop_y AS cy, t.cover_crop_size AS cs FROM trips t
     WHERE EXISTS (SELECT 1 FROM library_captures c WHERE c.id = t.cover_capture_id AND c.photo_id IS NOT NULL)`,
  );
  return Object.fromEntries(
    rows.flatMap((r) => {
      const c = toCrop(r.cx, r.cy, r.cs);
      return c ? [[r.id, c]] : [];
    }),
  );
}

export type PhotosToCount = "all" | "featured" | "top";

const COUNTED: Record<PhotosToCount, string> = {
  all: "",
  featured: `AND c.photo_id IN (${FEATURED_SQL})`,
  top: "AND c.rating = 5",
};

export interface Stats {
  photographed: number;
  seenOnly: number;
  photos: number;
  regions: number;
  byGroup: { taxonClass: string | null; n: number }[];
  byYear: { year: string; n: number }[];
  mostPhotographed: { scientificName: string; commonName: string | null; n: number }[];
  oneAndDone: { scientificName: string; commonName: string | null }[];
  oneAndDoneCount: number;
}

export async function stats(db: Db, count: PhotosToCount): Promise<Stats> {
  const where = `c.hidden = 0 AND c.photo_id IS NOT NULL ${COUNTED[count]}`;
  const num = async (sql: string, params: Param[] = []) => Number((await db.get<{ n: number }>(sql, params))?.n ?? 0);
  const photographed = await num(`SELECT count(DISTINCT c.scientific_name) AS n FROM captures c WHERE ${where}`);
  const photos = await num(`SELECT count(*) AS n FROM captures c WHERE ${where}`);
  const seenOnly = await num(
    `SELECT count(*) AS n FROM marks m WHERE m.state = 'seen'
       AND NOT EXISTS (SELECT 1 FROM captures c WHERE c.scientific_name = m.scientific_name AND c.hidden = 0 AND c.photo_id IS NOT NULL)`,
  );
  const regions = await num("SELECT count(*) AS n FROM regions");
  const byGroup = await db.all<{ taxonClass: string | null; n: number }>(
    `SELECT sp.taxon_class AS taxonClass, count(*) AS n FROM species sp
     WHERE sp.scientific_name IN (SELECT c.scientific_name FROM captures c WHERE ${where}) GROUP BY sp.taxon_class`,
  );
  const byYear = await db.all<{ year: string; n: number }>(
    `SELECT substr(first, 1, 4) AS year, count(*) AS n FROM
       (SELECT min(c.taken_at) AS first FROM captures c WHERE ${where} AND c.taken_at IS NOT NULL GROUP BY c.scientific_name)
     GROUP BY year ORDER BY year`,
  );
  const mostPhotographed = await db.all<{ scientificName: string; commonName: string | null; n: number }>(
    `SELECT c.scientific_name AS scientificName, sp.common_name AS commonName, count(*) AS n FROM captures c
     LEFT JOIN species sp ON sp.scientific_name = c.scientific_name WHERE ${where}
     GROUP BY c.scientific_name ORDER BY n DESC, c.scientific_name LIMIT 5`,
  );
  const one = `FROM (SELECT c.scientific_name AS s FROM captures c WHERE ${where} GROUP BY c.scientific_name HAVING count(*) = 1) o
     LEFT JOIN species sp ON sp.scientific_name = o.s`;
  const oneAndDone = await db.all<{ scientificName: string; commonName: string | null }>(
    `SELECT o.s AS scientificName, sp.common_name AS commonName ${one} ORDER BY COALESCE(sp.common_name, o.s) COLLATE NOCASE LIMIT 5`,
  );
  const oneAndDoneCount = await num(`SELECT count(*) AS n ${one}`);
  return {
    photographed,
    seenOnly,
    photos,
    regions,
    byGroup: byGroup.map((r) => ({ taxonClass: r.taxonClass, n: Number(r.n) })),
    byYear: byYear.map((r) => ({ year: r.year, n: Number(r.n) })),
    mostPhotographed: mostPhotographed.map((r) => ({ ...r, n: Number(r.n) })),
    oneAndDone,
    oneAndDoneCount,
  };
}

export interface NearTarget {
  scientificName: string;
  commonName: string | null;
  taxonClass: string | null;
  coverPhotoId: string | null;
}

/** Targets not yet seen or photographed, from the given regions (every kept region when none are given). */
export async function nearTargets(db: Db, keys: string[] | null, limit: number): Promise<NearTarget[]> {
  const only =
    keys && keys.length
      ? `AND m.scientific_name IN (SELECT scientific_name FROM region_species WHERE region_key IN (${keys.map(() => "?").join(",")}))`
      : "";
  return db.all<NearTarget>(
    `SELECT sp.scientific_name AS scientificName, sp.common_name AS commonName, sp.taxon_class AS taxonClass, NULL AS coverPhotoId
     FROM marks m JOIN species sp ON sp.scientific_name = m.scientific_name
     WHERE m.is_target = 1 AND m.state IS NULL ${only}
       AND NOT EXISTS (SELECT 1 FROM captures c WHERE c.scientific_name = m.scientific_name AND c.hidden = 0)
     ORDER BY COALESCE(sp.common_name, sp.scientific_name) COLLATE NOCASE LIMIT ?`,
    [...(keys && keys.length ? keys : []), limit],
  );
}

/**
 * The person's targets on a region's checklist (every kept region when none given) not yet photographed:
 * seen ones first, then never seen, each by difficulty tier (hardest first) then name. No location is used.
 */
export async function regionTargets(
  db: Db,
  keys: string[] | null,
  limit: number,
): Promise<(NearTarget & { seen: boolean })[]> {
  const only =
    keys && keys.length
      ? `AND m.scientific_name IN (SELECT scientific_name FROM region_species WHERE region_key IN (${keys.map(() => "?").join(",")}))`
      : "";
  const rows = await db.all<NearTarget & { tier: string | null; seen: number }>(
    `SELECT sp.scientific_name AS scientificName, sp.common_name AS commonName, sp.taxon_class AS taxonClass, NULL AS coverPhotoId,
            sp.tier AS tier, (m.state IS NOT NULL) AS seen
     FROM marks m JOIN species sp ON sp.scientific_name = m.scientific_name
     WHERE m.is_target = 1 AND COALESCE(m.state, '') <> 'collected' ${only}
       AND NOT EXISTS (SELECT 1 FROM captures c WHERE c.scientific_name = m.scientific_name AND c.hidden = 0)`,
    keys && keys.length ? keys : [],
  );
  const rank = (t: string | null) => TIER_ORDER.indexOf(t as never);
  const name = (r: NearTarget) => r.commonName ?? r.scientificName;
  return rows
    .sort(
      (a, b) =>
        b.seen - a.seen ||
        rank(b.tier) - rank(a.tier) ||
        name(a).localeCompare(name(b), undefined, { sensitivity: "base" }),
    )
    .slice(0, limit)
    .map(({ tier: _t, seen, ...r }) => ({ ...r, seen: !!seen }));
}

/** Rows of `library_captures` for these photos, a batch at a time: SQLite caps the values one query may hold. */
async function capturesAmong<T>(db: Db, columns: string, where: string, photoIds: string[]): Promise<T[]> {
  const rows: T[] = [];
  await inBatches(photoIds, 5000, async (batch) => {
    rows.push(
      ...(await db.all<T>(
        `SELECT ${columns} FROM library_captures WHERE ${where}photo_id IN (${batch.map(() => "?").join(",")})`,
        batch,
      )),
    );
  });
  return rows;
}

/** Width over height of each of these photos whose size is known. */
export async function aspectsAmong(db: Db, photoIds: string[]): Promise<Record<string, number>> {
  const rows = await capturesAmong<{ photo_id: string; width: number | null; height: number | null }>(
    db,
    "photo_id, width, height",
    "",
    photoIds,
  );
  return Object.fromEntries(rows.filter((r) => r.width && r.height).map((r) => [r.photo_id, r.width! / r.height!]));
}

/** Which of these photos are videos. */
export async function videoIdsAmong(db: Db, photoIds: string[]): Promise<Set<string>> {
  const rows = await capturesAmong<{ photo_id: string }>(db, "photo_id", "kind = 'video' AND ", photoIds);
  return new Set(rows.map((r) => r.photo_id));
}
