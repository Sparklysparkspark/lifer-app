// Reads a Lightroom Classic catalogue (.lrcat, a SQLite file) without changing it: opened read-only,
// on a temporary copy while Lightroom has the catalogue open. Nothing here writes to the file.
import { copyFile, mkdtemp, rm, stat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { setImmediate as yieldToLoop } from "node:timers/promises";
import { pool } from "@lifer/core/db.js";
import type { PoolClient } from "pg";
import { ACCEPTED_PHOTO_EXTENSIONS, VENDOR_RAW_EXTENSIONS } from "@lifer/core/uploads/formats.js";
import { getInstallSetting, setInstallSetting } from "../../lib/installSettings.js";
import { stemOf } from "../../trips/rawLink.js";
import { parseLuaTable } from "./luaTable.js";
import { mapSmartRules } from "./smartRules.js";
import { inIgnoredFolder } from "../../library/setAside.js";
import { ignoredFolderTest } from "../../library/reimport.js";
import type {
  AlbumChange,
  CatalogTree,
  ChangeSet,
  InBoth,
  InBothFile,
  LightroomFlag,
  PhotoChange,
  Scope,
  Unmapped,
} from "./types.js";
import { appName } from "../../lib/appBuild.js";
import { facetValueProblem } from "@lifer/shared";
import { uprightBox } from "../../uploads/exif.js";
import { LIGHTROOM_SOURCE, applyFaceNames, type SourceTagInput } from "../../captures/tagSources.js";

const YIELD_EVERY = 2000; // node:sqlite is synchronous, so long reads give the server room to answer

interface ImageRow {
  id: number;
  uuid: string | null;
  touchTime: number | null;
  rating: number | null;
  pick: number | null;
  label: string | null;
  captureTime: string | null;
  baseName: string;
  extension: string | null;
  pathFromRoot: string | null;
  absolutePath: string | null;
  lat: number | null;
  lon: number | null;
  caption: string | null;
}

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

/** The path a Lightroom photo has on disk, in this computer's separators. */
export function imagePath(row: Pick<ImageRow, "absolutePath" | "pathFromRoot" | "baseName" | "extension">): string {
  const file = row.extension ? `${row.baseName}.${row.extension}` : row.baseName;
  // Lightroom stores forward slashes everywhere, even on Windows.
  return path.normalize(`${row.absolutePath ?? ""}${row.pathFromRoot ?? ""}${file}`);
}

// Case and separators ignored, since a catalogue can come from another system or a case-insensitive drive.
export const pathKey = (p: string) => p.replace(/\\/g, "/").toLowerCase();

export class NotACatalogError extends Error {
  readonly statusCode = 400;
  constructor() {
    super("That file isn't a Lightroom Classic catalogue, or it's damaged.");
  }
}

// SQLite's own errors ("file is not a database", "no such table") mean nothing to a person.
function openCatalog(file: string): DatabaseSync {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'Adobe_images'`).get()) return db;
  } catch {
    // Not SQLite at all.
  }
  db?.close();
  throw new NotACatalogError();
}

// Lightroom writes a lock file beside the catalogue while it has it open, and a journal mid-write.
export const catalogBusy = async (file: string) =>
  (await exists(`${file}-lock`)) || (await exists(`${file}-journal`)) || (await exists(`${file}.lock`));

// Remembered per catalogue, so a re-import covers the same photos.
export const scopeKey = (userId: string, file: string) => `lightroom_scope:${userId}:${file.toLowerCase()}`;
export const savedScope = (userId: string, file: string) => getInstallSetting<Scope>(pool, scopeKey(userId, file));

async function openReadOnly(file: string): Promise<{ db: DatabaseSync; cleanup: () => Promise<void> }> {
  const busy = await catalogBusy(file);
  if (!busy) return { db: openCatalog(file), cleanup: async () => {} };
  const dir = await mkdtemp(path.join(os.tmpdir(), "lifer-lrcat-"));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    const copy = path.join(dir, "catalog.lrcat");
    await copyFile(file, copy);
    return { db: openCatalog(copy), cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

// An older or odd catalogue may lack a table or column a newer read uses; that read is skipped, never the rest.
const hasTable = (db: DatabaseSync, table: string) =>
  !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
const columnOr = (db: DatabaseSync, table: string, column: string, alias = table) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column)
    ? `${alias}.${column}`
    : "NULL";

async function* rowsOf<T>(db: DatabaseSync, sql: string): AsyncGenerator<T> {
  let n = 0;
  for (const row of db.prepare(sql).iterate()) {
    yield row as T;
    if (++n % YIELD_EVERY === 0) await yieldToLoop();
  }
}

// Lightroom counts touchTime in seconds from 2001-01-01 UTC.
const LR_EPOCH_S = 978_307_200;
const touchedAt = (t: number | null) => (t ? new Date((t + LR_EPOCH_S) * 1000).toISOString() : null);

const flagOf = (pick: number | null): LightroomFlag | null => (pick === 1 ? "pick" : pick === -1 ? "reject" : null);
const ratingOf = (r: number | null) => (r && r >= 1 ? Math.min(5, Math.round(r)) : null);

/** One of Lifer's originals and its capture's values. */
export interface Lifer {
  captureId: string;
  originalId: string;
  photoId: string | null;
  ref: string;
  managed: boolean;
  contentHash: string;
  quickHash: string | null;
  takenAtMs: number | null;
  rating: number | null;
  flag: LightroomFlag | null;
  lat: number | null;
  lon: number | null;
  tags: string[];
  /** The capture's mode; absent in hand-built indexes. */
  domain?: string;
}

const fileOf = (l: Lifer): InBothFile => ({
  captureId: l.captureId,
  originalId: l.originalId,
  photoId: l.photoId,
  path: l.ref,
});

/** What matching needs of one of Lifer's files. */
export interface MatchEntry {
  captureId: string;
  ref: string;
  contentHash: string;
  takenAtMs: number | null;
}

export interface LiferIndex<T extends MatchEntry = Lifer> {
  byPath: Map<string, T>;
  byName: Map<string, T[]>;
}

const nameKey = (p: string) => path.basename(pathKey(p));
// Lightroom's capture time has no zone, so a moved or renamed-folder file matches by name when one
// photo of that name was taken within a day (the widest zone gap) of it.
const SAME_PHOTO_WINDOW_MS = 14 * 3600_000;

/** The user's answers about a Lightroom file ("lr path|capture id"), so they aren't asked again. */
export type Choices = Map<string, "keep" | "same" | "different" | "separate">;
export const choiceKey = (lrPath: string, captureId: string) => `${pathKey(lrPath)}|${captureId}`;

export async function loadChoices(userId: string): Promise<Choices> {
  const res = await pool.query<{ lr_path: string; capture_id: string; choice: "keep" }>(
    `SELECT lr_path, capture_id, choice FROM lightroom_in_both_choices WHERE user_id = $1`,
    [userId],
  );
  return new Map(res.rows.map((r) => [`${r.lr_path}|${r.capture_id}`, r.choice]));
}

export interface Match<T extends MatchEntry = Lifer> {
  lifer: T;
  /** By the very path, or only by file name and time. */
  byPath: boolean;
  /** Other captures of the same file (same content hash): Lifer has the photo more than once. */
  others: T[];
}

/** Lightroom's file for one of Lifer's photos: the same path, else the one photo (or same-content
 *  copies) of that file name taken within a day of it. Used by every Lightroom path into Lifer. */
export function matchOf<T extends MatchEntry>(
  index: LiferIndex<T>,
  filePath: string,
  takenAt: string | null | undefined,
  choices: Choices = new Map(),
  choicePath = filePath,
): Match<T> | null {
  const said = (l: T) => choices.get(choiceKey(choicePath, l.captureId));
  const exact = index.byPath.get(pathKey(filePath));
  const wall = takenAt ? Date.parse(`${takenAt.slice(0, 19)}Z`) : NaN;
  const near = Number.isNaN(wall)
    ? []
    : (index.byName.get(nameKey(filePath)) ?? []).filter(
        (l) =>
          l.takenAtMs !== null &&
          Math.abs(l.takenAtMs - wall) <= SAME_PHOTO_WINDOW_MS &&
          l.captureId !== exact?.captureId &&
          said(l) !== "different",
      );
  const lead = exact ?? near[0];
  if (!lead) return null;
  const rest = exact ? near : near.slice(1);
  const twins = rest.filter((l) => l.contentHash === lead.contentHash);
  // Several photos of that name and time that aren't one file: no way to tell which it is.
  if (!exact && twins.length < rest.length) return null;
  return { lifer: lead, byPath: !!exact, others: twins.filter((l) => said(l) !== "separate") };
}

/** Entries by path and by file name; give them oldest first, so a file in Lifer twice is its older capture. */
export function indexLifer<T extends MatchEntry>(entries: T[]): LiferIndex<T> {
  const byPath = new Map<string, T>();
  const byName = new Map<string, T[]>();
  for (const e of entries) {
    if (!byPath.has(pathKey(e.ref))) byPath.set(pathKey(e.ref), e);
    const named = byName.get(nameKey(e.ref));
    if (named) named.push(e);
    else byName.set(nameKey(e.ref), [e]);
  }
  return { byPath, byName };
}

/** Lifer's photos by file path and by file name: every file Lifer holds an original of, for this user. */
async function liferIndex(userId: string): Promise<LiferIndex> {
  const res = await pool.query<{
    ref: string;
    id: string;
    original_id: string;
    photo_id: string | null;
    managed: boolean;
    content_hash: string;
    fp_quick_hash: string | null;
    quality_rating: number | null;
    cull_verdict: LightroomFlag | null;
    lat: number | null;
    lon: number | null;
    tags: string[];
    taken_at: Date | null;
    domain: string;
  }>(
    // Oldest first, so a photo in Lifer twice keeps its first capture.
    `SELECT o.ref, c.id, o.id AS original_id, c.current_photo_id AS photo_id, o.managed, o.content_hash,
            o.fp_quick_hash, c.taken_at, c.quality_rating, c.cull_verdict,
            c.lat::float8 AS lat, c.lon::float8 AS lon, c.tags, c.domain
     FROM originals o JOIN library_captures c ON c.id = o.capture_id
     WHERE o.user_id = $1
     ORDER BY c.created_at, c.id`,
    [userId],
  );
  return indexLifer(
    res.rows.map((r): Lifer => ({
      captureId: r.id,
      originalId: r.original_id,
      photoId: r.photo_id,
      ref: r.ref,
      managed: r.managed,
      contentHash: r.content_hash,
      quickHash: r.fp_quick_hash,
      takenAtMs: r.taken_at ? r.taken_at.getTime() : null,
      rating: r.quality_rating,
      flag: r.cull_verdict,
      lat: r.lat,
      lon: r.lon,
      tags: r.tags,
      domain: r.domain,
    })),
  );
}

type Box = { x: number; y: number; w: number; h: number };
type NamedFace = { keyword: number; region: Box | null };

// Lightroom's named faces, as Lightroom Classic catalogues hold them: AgLibraryFace keeps each box
// as tl_x, tl_y, br_x, br_y fractions of the photo upright as it stood when the face was found
// (imageOrientation AB, BC, CD or DA, clockwise quarter turns, beside Adobe_images.orientation now);
// AgLibraryKeywordFace links a face to its People keyword (AgLibraryKeyword.keywordType 'person'),
// with userPick once the person confirmed the name. Lightroom's unconfirmed guesses and ignored
// faces are left out. Without both tables (an older catalogue) there are no faces.
const QUARTERS: Record<string, number> = { AB: 0, BC: 1, CD: 2, DA: 3 };
async function namedFaces(db: DatabaseSync): Promise<Map<number, NamedFace[]>> {
  const byImage = new Map<number, NamedFace[]>();
  if (!hasTable(db, "AgLibraryFace") || !hasTable(db, "AgLibraryKeywordFace")) return byImage;
  for await (const f of rowsOf<{
    image: number;
    tag: number;
    x0: number | null;
    y0: number | null;
    x1: number | null;
    y1: number | null;
    foundAs: string | null;
    nowAs: string | null;
  }>(
    db,
    `SELECT f.image, kf.tag, f.tl_x AS x0, f.tl_y AS y0, f.br_x AS x1, f.br_y AS y1,
            ${columnOr(db, "AgLibraryFace", "imageOrientation", "f")} AS foundAs,
            ${columnOr(db, "Adobe_images", "orientation", "i")} AS nowAs
     FROM AgLibraryFace f
     JOIN AgLibraryKeywordFace kf ON kf.face = f.id_local
     JOIN Adobe_images i ON i.id_local = f.image
     WHERE ${columnOr(db, "AgLibraryKeywordFace", "userPick", "kf")} = 1
       AND coalesce(${columnOr(db, "AgLibraryKeywordFace", "userReject", "kf")}, 0) = 0
       AND coalesce(${columnOr(db, "AgLibraryFace", "ignored", "f")}, 0) = 0`,
  )) {
    const [x0, y0, x1, y1] = [f.x0, f.y0, f.x1, f.y1].map(Number);
    let region: Box | null = null;
    if ([x0, y0, x1, y1].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) && x1 > x0 && y1 > y0) {
      region = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      const found = QUARTERS[f.foundAs?.trim() ?? ""];
      const now = QUARTERS[f.nowAs?.trim() ?? ""];
      // A photo turned in Lightroom after its faces were found keeps their boxes in the old frame.
      if (found !== undefined && now !== undefined) region = uprightBox(region, [1, 6, 3, 8][(now - found + 4) % 4]);
    }
    const list = byImage.get(f.image);
    if (list) list.push({ keyword: f.tag, region });
    else byImage.set(f.image, [{ keyword: f.tag, region }]);
  }
  return byImage;
}

// A file's folder and stem: a RAW and its edited JPEG share one.
const stemKey = (p: string) => pathKey(path.join(path.dirname(p), stemOf(path.basename(p))));

/** Photos a folder import set aside, by stem: true for those left out as not wildlife, false for
 *  those waiting for a species on the Review page, null for those the user ignored. */
async function setAsideStems(userId: string): Promise<Map<string, boolean | null>> {
  const res = await pool.query<{ path: string; status: string; ignored: boolean }>(
    `SELECT path, status, (EXISTS (SELECT 1 FROM ignored_library_files i
              WHERE i.user_id = f.user_id AND i.content_hash = f.content_hash) OR ${inIgnoredFolder("f")}) AS ignored
       FROM set_aside_files f WHERE user_id = $1`,
    [userId],
  );
  return new Map(
    res.rows.map((r) => [
      stemKey(r.path),
      r.ignored ? null : r.status === "not_wildlife" || r.status === "maybe_wildlife",
    ]),
  );
}

interface Collection {
  id: number;
  name: string | null;
  parent: number | null;
  creationId: string | null;
  content: string | null;
}

const kindOf = (c: Collection) => {
  const id = c.creationId ?? "";
  if (id.endsWith(".group")) return "set";
  if (id.endsWith(".smart_collection")) return "smart";
  if (id.endsWith(".quick_collection")) return "quick";
  return id.endsWith(".collection") ? "collection" : "other";
};

async function loadCollections(db: DatabaseSync) {
  const collections = new Map<number, Collection>();
  for await (const c of rowsOf<Collection>(
    db,
    `SELECT c.id_local AS id, c.name, c.parent, c.creationId, cc.content
     FROM AgLibraryCollection c
     LEFT JOIN AgLibraryCollectionContent cc ON cc.collection = c.id_local AND cc.owningModule LIKE '%smart_collection%'`,
  ))
    collections.set(c.id, c);
  // A virtual copy in a collection stands for its master, the photo Lifer knows.
  const members = new Map<number, number[]>();
  for await (const m of rowsOf<{ collection: number; image: number }>(
    db,
    `SELECT ci.collection, COALESCE(i.masterImage, ci.image) AS image
     FROM AgLibraryCollectionImage ci LEFT JOIN Adobe_images i ON i.id_local = ci.image`,
  )) {
    const list = members.get(m.collection);
    if (list) list.push(m.image);
    else members.set(m.collection, [m.image]);
  }
  return { collections, members };
}

const parentDir = (p: string) => p.replace(/[^/]+\/$/, "");

/** The catalogue's folders and collections with their photo counts, for choosing what a read covers. */
export async function readCatalogTree(file: string): Promise<CatalogTree> {
  const { db, cleanup } = await openReadOnly(file);
  try {
    const folders = new Map<string, CatalogTree["folders"][number]>();
    for await (const r of rowsOf<{ path: string; name: string | null }>(
      db,
      `SELECT absolutePath AS path, name FROM AgLibraryRootFolder WHERE absolutePath IS NOT NULL`,
    ))
      folders.set(pathKey(r.path), {
        path: r.path,
        parent: null,
        name: r.name || r.path.replace(/\/$/, ""),
        count: 0,
        total: 0,
      });
    for await (const f of rowsOf<{ path: string; count: number }>(
      db,
      `SELECT r.absolutePath || COALESCE(fo.pathFromRoot, '') AS path, COUNT(i.id_local) AS count
       FROM AgLibraryFolder fo
       JOIN AgLibraryRootFolder r ON r.id_local = fo.rootFolder
       LEFT JOIN AgLibraryFile f ON f.folder = fo.id_local
       LEFT JOIN Adobe_images i ON i.rootFile = f.id_local AND i.masterImage IS NULL
       WHERE r.absolutePath IS NOT NULL
       GROUP BY fo.id_local`,
    )) {
      const known = folders.get(pathKey(f.path));
      if (known) known.count += f.count;
      else folders.set(pathKey(f.path), { path: f.path, parent: null, name: "", count: f.count, total: 0 });
    }
    // A folder's parent is its nearest listed ancestor: Lightroom can skip a level with no photos.
    const parentOf = (p: string) => {
      for (let up = parentDir(p); up && up !== p; p = up, up = parentDir(up)) {
        const found = folders.get(pathKey(up));
        if (found) return found;
      }
      return undefined;
    };
    for (const f of folders.values()) {
      if (f.name) continue; // a root
      const parent = parentOf(f.path);
      f.parent = parent?.path ?? null;
      f.name = f.path.slice(parent?.path.length ?? 0).replace(/\/$/, "") || f.path;
    }
    for (const f of folders.values())
      for (let at: typeof f | undefined = f, depth = 0; at && depth < 200; depth++) {
        at.total += f.count;
        at = at.parent ? folders.get(pathKey(at.parent)) : undefined;
      }

    const { collections, members } = await loadCollections(db);
    const masters = new Set<number>();
    for await (const i of rowsOf<{ id: number }>(
      db,
      `SELECT id_local AS id FROM Adobe_images WHERE masterImage IS NULL`,
    ))
      masters.add(i.id);
    const photos = new Map<number, Set<number>>();
    let smartCollections = 0;
    for (const c of collections.values()) {
      if (kindOf(c) === "smart") smartCollections++;
      if (kindOf(c) !== "collection" || !c.name?.trim()) continue;
      const own = (members.get(c.id) ?? []).filter((id) => masters.has(id));
      // Each set up the chain gains the collection's photos, so a set counts a photo once.
      for (let at: Collection | undefined = c, depth = 0; at && depth < 20; depth++) {
        const seen = photos.get(at.id) ?? new Set<number>();
        for (const id of own) seen.add(id);
        photos.set(at.id, seen);
        at = at.parent ? collections.get(at.parent) : undefined;
      }
    }
    const tree: CatalogTree["collections"] = [];
    for (const c of collections.values())
      if (photos.has(c.id) && (kindOf(c) === "set" || kindOf(c) === "collection"))
        tree.push({
          id: c.id,
          parent: c.parent && photos.has(c.parent) ? c.parent : null,
          name: c.name?.trim() || "",
          set: kindOf(c) === "set",
          count: photos.get(c.id)!.size,
        });

    const byName = (a: { name: string }, b: { name: string }) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    return { folders: [...folders.values()].sort(byName), collections: tree.sort(byName), smartCollections };
  } finally {
    db.close();
    await cleanup();
  }
}

/** Every keyword with an id, as "A > B" paths, for choosing roots and keywords never read. */
export async function readCatalogKeywords(file: string): Promise<{ uuid: string; path: string }[]> {
  const { db, cleanup } = await openReadOnly(file);
  try {
    const keywords = new Map<number, { name: string; parent: number | null; uuid: string | null }>();
    for await (const k of rowsOf<{ id: number; name: string | null; parent: number | null; uuid: string | null }>(
      db,
      `SELECT id_local AS id, name, parent, ${columnOr(db, "AgLibraryKeyword", "id_global")} AS uuid FROM AgLibraryKeyword`,
    ))
      if (k.name) keywords.set(k.id, { name: k.name, parent: k.parent, uuid: k.uuid });
    const out: { uuid: string; path: string }[] = [];
    for (const k of keywords.values()) {
      if (!k.uuid) continue;
      const names = [k.name];
      // A depth cap guards a damaged loop.
      for (
        let p = k.parent ? keywords.get(k.parent) : undefined, d = 0;
        p && d < 20;
        p = p.parent ? keywords.get(p.parent) : undefined, d++
      )
        names.unshift(p.name);
      out.push({ uuid: k.uuid, path: names.join(" > ") });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: "base", numeric: true }));
  } finally {
    db.close();
    await cleanup();
  }
}

/** Every collection id a chosen collection or set stands for. */
function chosenCollections(collections: Map<number, Collection>, chosen: number[]): Set<number> {
  const children = new Map<number, number[]>();
  for (const c of collections.values()) if (c.parent) children.set(c.parent, [...(children.get(c.parent) ?? []), c.id]);
  const out = new Set<number>();
  const queue = [...chosen];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    queue.push(...(children.get(id) ?? []));
  }
  return out;
}

export const within = (outer: string, inner: string) => {
  const o = pathKey(outer).replace(/\/?$/, "/");
  return `${pathKey(inner)}/`.startsWith(o);
};

/** Folders to import the photos not in Lifer from: the chosen folder holding each, else its own, nested ones dropped. */
export function foldersToAdd(files: string[], chosen: string[]): string[] {
  const roots = chosen.map((f) => {
    // A loop, not /[\\/]+$/: that regex is quadratic on a long run of separators.
    const p = path.normalize(f);
    let end = p.length;
    while (end > 0 && (p[end - 1] === "/" || p[end - 1] === "\\")) end--;
    return p.slice(0, end);
  });
  const dirs = [
    ...new Set(
      files.map((f) => {
        const dir = path.dirname(f);
        return roots.find((r) => within(r, dir)) ?? dir;
      }),
    ),
  ].sort((a, b) => (`${pathKey(a)}/` < `${pathKey(b)}/` ? -1 : 1));
  // Sorted this way, a folder's subfolders follow it directly.
  const kept: string[] = [];
  for (const d of dirs) if (kept.length === 0 || !within(kept[kept.length - 1], d)) kept.push(d);
  return kept;
}

/** Each folder's files among `files`, a file going to the nearest folder above it. */
export function filesUnder(folders: string[], files: string[]): Record<string, string[]> {
  const byKey = new Map(folders.map((f) => [pathKey(f), [] as string[]]));
  for (const file of files)
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
      const list = byKey.get(pathKey(dir));
      if (list) {
        list.push(file);
        break;
      }
      if (path.dirname(dir) === dir) break;
    }
  return Object.fromEntries(folders.map((f) => [f, byKey.get(pathKey(f))!]));
}

// Catalogue folders the person found elsewhere ("Find folder"), per catalogue: the folder as the
// catalogue has it, to where it is now. Lightroom's own "Find missing folder", kept in Lifer.
const movedKey = (userId: string, file: string) => `lightroom_moved:${userId}:${file.toLowerCase()}`;

export async function saveMovedFolder(userId: string, file: string, from: string, to: string): Promise<void> {
  const moved = (await getInstallSetting<Record<string, string>>(pool, movedKey(userId, file))) ?? {};
  await setInstallSetting(pool, movedKey(userId, file), { ...moved, [from]: to });
}

/** Where `from` is now, given the folder the person picked for it: that folder, or the one its
 *  photos turn up under when they picked the folder above or inside it. Null when none of a
 *  sample of the catalogue's photos under `from` is there. */
export async function fitMovedFolder(file: string, from: string, picked: string): Promise<string | null> {
  const { db, cleanup } = await openReadOnly(file);
  try {
    const sample: string[] = [];
    for await (const row of rowsOf<ImageRow>(
      db,
      `SELECT f.baseName, f.extension, fo.pathFromRoot, r.absolutePath
       FROM AgLibraryFile f
       JOIN AgLibraryFolder fo ON fo.id_local = f.folder
       JOIN AgLibraryRootFolder r ON r.id_local = fo.rootFolder`,
    )) {
      const p = imagePath(row);
      if (within(from, p)) sample.push(p);
      if (sample.length === 20) break;
    }
    const name = path.basename(from.replace(/[\\/]+$/, "").replace(/\\/g, "/"));
    const up = path.dirname(picked);
    for (const to of [picked, up, path.dirname(up), path.join(picked, name)]) {
      const hits = await Promise.all(sample.map((p) => exists(relocate({ [from]: to }, p))));
      if (hits.some(Boolean)) return to;
    }
    return null;
  } finally {
    db.close();
    await cleanup();
  }
}

/** `p` with the innermost moved folder it's in swapped for where that folder is now. */
export function relocate(moved: Record<string, string>, p: string): string {
  let best: string | null = null;
  for (const from of Object.keys(moved))
    if (within(from, p) && (best === null || from.length > best.length)) best = from;
  if (best === null) return p;
  const rest = p.replace(/\\/g, "/").slice(best.replace(/[\\/]+$/, "").length);
  return path.join(moved[best], ...rest.split("/").filter(Boolean));
}

/** The folder as the catalogue has it, for one shown where a found folder put it. */
export async function catalogFolder(userId: string, file: string, p: string): Promise<string> {
  return unrelocate((await getInstallSetting<Record<string, string>>(pool, movedKey(userId, file))) ?? {}, p);
}

/** Where a catalogue folder is now, after any move the user pointed Lifer to. */
export async function currentFolder(userId: string, file: string, p: string): Promise<string> {
  return relocate((await getInstallSetting<Record<string, string>>(pool, movedKey(userId, file))) ?? {}, p);
}

/** `relocate` turned round: `p` with where a moved folder is now swapped back for the catalogue's folder. */
export function unrelocate(moved: Record<string, string>, p: string): string {
  let best: string | null = null;
  for (const [from, to] of Object.entries(moved))
    if (within(to, p) && (best === null || to.length > moved[best].length)) best = from;
  if (best === null) return p;
  const rest = p.replace(/\\/g, "/").slice(moved[best].replace(/[\\/]+$/, "").replace(/\\/g, "/").length);
  const parts = rest.split("/").filter(Boolean);
  return parts.length === 0 ? best : [best.replace(/[\\/]+$/, ""), ...parts].join("/");
}

// Albums made from this catalogue's collections: collection id to album id.
const albumsKey = (userId: string, file: string) => `lightroom_albums:${userId}:${file.toLowerCase()}`;

export async function saveMadeAlbums(db: PoolClient, userId: string, file: string, made: Record<string, string>) {
  if (Object.keys(made).length === 0) return;
  const had = (await getInstallSetting<Record<string, string>>(db, albumsKey(userId, file))) ?? {};
  await setInstallSetting(db, albumsKey(userId, file), { ...had, ...made });
}

// What a folder import reads (listManagedFiles); a video or PSD would wait to be added forever.
const IMPORTED = new Set([...ACCEPTED_PHOTO_EXTENSIONS, ...VENDOR_RAW_EXTENSIONS]);

/** Reads the catalogue at `file` and works out what it would change for this user's Lifer library,
 *  for the photos in `scope` only (the whole catalogue when it chooses nothing). */
export async function readCatalog(file: string, userId: string, scope?: Scope | null): Promise<ChangeSet> {
  const { db, cleanup } = await openReadOnly(file);
  try {
    const moved = (await getInstallSetting<Record<string, string>>(pool, movedKey(userId, file))) ?? {};
    const lifer = await liferIndex(userId);
    const scoped = scope && (scope.folders.length > 0 || scope.collections.length > 0) ? scope : null;
    const loaded = await loadCollections(db);
    const fromCollections = new Set<number>();
    if (scoped)
      for (const id of chosenCollections(loaded.collections, scoped.collections))
        for (const image of loaded.members.get(id) ?? []) fromCollections.add(image);
    const folderKeys = (scoped?.folders ?? []).map((f) => pathKey(f).replace(/\/?$/, "/"));
    const folderIn = new Map<string, boolean>();
    const inFolders = (folder: string) => {
      const key = pathKey(folder).replace(/\/?$/, "/");
      let hit = folderIn.get(key);
      if (hit === undefined) {
        hit = folderKeys.some((k) => key === k || (scoped!.subfolders && key.startsWith(k)));
        folderIn.set(key, hit);
      }
      return hit;
    };

    // Keywords: each photo's names and their paths through the hierarchy.
    const keywords = new Map<number, { name: string; parent: number | null; uuid: string | null }>();
    const people = new Set<number>();
    for await (const k of rowsOf<{
      id: number;
      name: string | null;
      parent: number | null;
      uuid: string | null;
      type: string | null;
    }>(
      db,
      `SELECT id_local AS id, name, parent, ${columnOr(db, "AgLibraryKeyword", "id_global")} AS uuid,
              ${columnOr(db, "AgLibraryKeyword", "keywordType")} AS type FROM AgLibraryKeyword`,
    )) {
      if (k.name) keywords.set(k.id, { name: k.name, parent: k.parent, uuid: k.uuid });
      if (k.type === "person") people.add(k.id);
    }
    const facesByImage = await namedFaces(db);
    const keywordPath = (id: number): string => {
      const names: string[] = [];
      // The hierarchy's root is Lightroom's own unnamed one; a depth cap guards a damaged loop.
      for (
        let k = keywords.get(id), depth = 0;
        k && depth < 20;
        k = k.parent ? keywords.get(k.parent) : undefined, depth++
      )
        names.unshift(k.name);
      return names.join(" > ");
    };
    const keywordsByImage = new Map<number, number[]>();
    for await (const link of rowsOf<{ image: number; tag: number }>(
      db,
      `SELECT image, tag FROM AgLibraryKeywordImage`,
    )) {
      const list = keywordsByImage.get(link.image);
      if (list) list.push(link.tag);
      else keywordsByImage.set(link.image, [link.tag]);
    }

    const photos: PhotoChange[] = [];
    const notInLifer: string[] = [];
    const inBoth: InBoth[] = [];
    const choices = await loadChoices(userId);
    const byImage = new Map<number, { path: string; captureId: string | null }>();
    // Virtual copies share their master's file and are left out.
    for await (const row of rowsOf<ImageRow>(
      db,
      `SELECT i.id_local AS id, ${columnOr(db, "Adobe_images", "id_global", "i")} AS uuid,
              ${columnOr(db, "Adobe_images", "touchTime", "i")} AS touchTime, i.rating, i.pick, i.colorLabels AS label, i.captureTime,
              f.baseName, f.extension, fo.pathFromRoot, r.absolutePath,
              ex.gpsLatitude AS lat, ex.gpsLongitude AS lon, ip.caption
       FROM Adobe_images i
       JOIN AgLibraryFile f ON f.id_local = i.rootFile
       JOIN AgLibraryFolder fo ON fo.id_local = f.folder
       JOIN AgLibraryRootFolder r ON r.id_local = fo.rootFolder
       LEFT JOIN AgHarvestedExifMetadata ex ON ex.image = i.id_local
       LEFT JOIN AgLibraryIPTC ip ON ip.image = i.id_local
       WHERE i.masterImage IS NULL`,
    )) {
      if (scoped && !fromCollections.has(row.id) && !inFolders(`${row.absolutePath ?? ""}${row.pathFromRoot ?? ""}`))
        continue;
      const ownPath = imagePath(row);
      const filePath = relocate(moved, ownPath);
      const found = matchOf(lifer, filePath, row.captureTime, choices, ownPath);
      const match = found?.lifer;
      if (!found) {
        if (IMPORTED.has(path.extname(filePath).toLowerCase())) notInLifer.push(filePath);
      } else {
        const kind = found.others.length > 0 ? "double" : found.byPath ? "same" : "pending";
        inBoth.push({
          ...fileOf(found.lifer),
          kind,
          ...(row.uuid && { imageUuid: row.uuid }),
          lrPath: filePath,
          catalogPath: ownPath,
          managed: found.lifer.managed,
          others: found.others.map(fileOf),
          ...(kind === "pending" && {
            check: { quickHash: found.lifer.quickHash, contentHash: found.lifer.contentHash },
          }),
        });
      }
      byImage.set(row.id, { path: filePath, captureId: match?.captureId ?? null });
      let tags = keywordsByImage.get(row.id) ?? [];
      // A Sports photo's People keywords are its players, with their boxes, not plain tags.
      let faces: PhotoChange["faces"];
      if (match?.domain === "sports") {
        const named = (facesByImage.get(row.id) ?? []).filter((f) => keywords.has(f.keyword));
        const boxed = new Set(named.map((f) => f.keyword));
        faces = [
          ...named.map((f) => ({ name: keywords.get(f.keyword)!.name, region: f.region })),
          ...tags
            .filter((id) => people.has(id) && !boxed.has(id) && keywords.has(id))
            .map((id) => ({
              name: keywords.get(id)!.name,
              region: null,
            })),
        ];
        tags = tags.filter((id) => !people.has(id));
      }
      photos.push({
        captureId: match?.captureId ?? null,
        path: filePath,
        rating: ratingOf(row.rating),
        flag: flagOf(row.pick),
        label: row.label?.trim() || null,
        keywords: tags.flatMap((id) => (keywords.has(id) ? [keywords.get(id)!.name] : [])),
        keywordPaths: tags.flatMap((id) => (keywords.has(id) ? [keywordPath(id)] : [])),
        caption: row.caption?.trim() || null,
        lat: row.lat ?? null,
        lon: row.lon ?? null,
        takenAt: row.captureTime,
        ...(faces && { faces }),
        ...(row.uuid && {
          lightroom: {
            imageUuid: row.uuid,
            catalogPath: ownPath,
            touchedAt: touchedAt(row.touchTime),
            keywordUuids: tags.flatMap((id) => keywords.get(id)?.uuid ?? []),
          },
        }),
        current: match
          ? { rating: match.rating, flag: match.flag, lat: match.lat, lon: match.lon, tags: match.tags }
          : null,
      });
    }

    // Unscoped, each photo imports from its Lightroom root folder, so a deep tree is one import.
    const roots = (
      scoped?.folders ??
      (db.prepare(`SELECT absolutePath FROM AgLibraryRootFolder`).all() as { absolutePath: string | null }[]).flatMap(
        (r) => (r.absolutePath ? [r.absolutePath] : []),
      )
    ).map((r) => relocate(moved, r));
    const { albums, unmapped } = mapCollections(loaded, byImage, scoped !== null);
    const made = (await getInstallSetting<Record<string, string>>(pool, albumsKey(userId, file))) ?? {};
    const live = new Set(
      (
        await pool.query<{ id: string }>(`SELECT id FROM albums WHERE user_id = $1 AND id = ANY($2::uuid[])`, [
          userId,
          Object.values(made),
        ])
      ).rows.map((r) => r.id),
    );
    for (const a of albums) a.albumId = live.has(made[a.lrId]) ? made[a.lrId] : null;
    const inAlbums = await pool.query<{ album_id: string; capture_id: string }>(
      `SELECT album_id, capture_id FROM album_captures WHERE album_id = ANY($1::uuid[])`,
      [[...live]],
    );
    const inAlbum = new Set(inAlbums.rows.map((r) => `${r.album_id}:${r.capture_id}`));
    for (const a of albums)
      if (a.albumId) a.toAdd = a.captureIds.filter((id) => !inAlbum.has(`${a.albumId}:${id}`)).length;
    // Photos a folder import set aside, and their RAWs, aren't waiting to be added: they're left out
    // as not wildlife, or wait on the Review page for a species.
    const setAside = await setAsideStems(userId);
    // Nor are those in a folder ignored in Review, though no import has seen them yet.
    const ignoredTest = await ignoredFolderTest(userId, null);
    // Photos share folders: each folder is tested once.
    const ignoredDirs = new Map<string, boolean>();
    const ignored = (dir: string) => ignoredDirs.get(dir) ?? ignoredDirs.set(dir, ignoredTest(dir)).get(dir)!;
    const waiting = notInLifer.filter((p) => !setAside.has(stemKey(p)) && !ignored(path.dirname(p)));
    const leftOut = notInLifer.filter((p) => setAside.get(stemKey(p)) === true).length;
    const needSpecies = notInLifer.filter((p) => setAside.get(stemKey(p)) === false);
    const addFolders = foldersToAdd(waiting, roots);
    const catalogUuid = await rememberCatalog(db, userId, file);
    return {
      catalogUuid,
      photos,
      inBoth,
      albums,
      unmapped,
      notInLifer: waiting,
      addFolders,
      addFiles: scoped ? filesUnder(addFolders, waiting) : null,
      noWildlife: leftOut,
      needSpecies: needSpecies.length,
      // Their own folders: the matching import reads a whole folder, so a root would bring far more.
      needSpeciesFolders: foldersToAdd(needSpecies, []),
      total: photos.length,
    };
  } finally {
    db.close();
    await cleanup();
  }
}

/** The catalogue's own id, with its sync row made the first time a read finds it. */
async function rememberCatalog(db: DatabaseSync, userId: string, file: string): Promise<string | null> {
  if (!hasTable(db, "Adobe_variablesTable")) return null;
  const row = db.prepare(`SELECT value FROM Adobe_variablesTable WHERE name = 'Adobe_DBID'`).get() as
    { value: string | null } | undefined;
  const uuid = row?.value?.trim() || null;
  if (uuid)
    await pool.query(
      `INSERT INTO lightroom_catalogs (user_id, catalog_uuid, path) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, catalog_uuid) DO UPDATE SET path = EXCLUDED.path, updated_at = now()
       WHERE lightroom_catalogs.path IS DISTINCT FROM EXCLUDED.path`,
      [userId, uuid, file],
    );
  return uuid;
}

/** Collections as albums; in a scoped read, only those holding a photo in scope, and no smart ones,
 *  since which photos those hold isn't in the catalogue. */
function mapCollections(
  { collections, members }: Awaited<ReturnType<typeof loadCollections>>,
  byImage: Map<number, { path: string; captureId: string | null }>,
  scoped: boolean,
): { albums: AlbumChange[]; unmapped: Unmapped[] } {
  const setPath = (c: Collection): string[] => {
    const names: string[] = [];
    for (
      let p = c.parent ? collections.get(c.parent) : undefined, depth = 0;
      p && depth < 20;
      p = p.parent ? collections.get(p.parent) : undefined, depth++
    )
      if (p.name) names.unshift(p.name);
    return names;
  };

  const albums: AlbumChange[] = [];
  const unmapped: Unmapped[] = [];
  for (const c of collections.values()) {
    const name = c.name?.trim();
    const kind = kindOf(c);
    if (!name || kind === "set" || kind === "quick") continue;
    // byImage holds only photos in scope.
    const images = [...new Set(members.get(c.id))].flatMap((id) => (byImage.has(id) ? [byImage.get(id)!] : []));
    if (scoped && images.length === 0) continue;
    if (kind === "smart") {
      try {
        const mapped = c.content ? mapSmartRules(parseLuaTable(c.content)) : { reason: "It has no rules" };
        if ("rules" in mapped)
          albums.push({
            lrId: c.id,
            albumId: null,
            name,
            path: setPath(c),
            captureIds: [],
            missing: 0,
            rules: mapped.rules,
          });
        else unmapped.push({ kind: "smartCollection", name, reason: mapped.reason });
      } catch (err) {
        unmapped.push({ kind: "smartCollection", name, reason: (err as Error).message });
      }
    } else if (kind === "collection") {
      const captureIds = [...new Set(images.flatMap((i) => (i.captureId ? [i.captureId] : [])))];
      albums.push({
        lrId: c.id,
        albumId: null,
        name,
        path: setPath(c),
        captureIds,
        missing: images.length - captureIds.length,
        rules: null,
      });
    } else
      unmapped.push({
        kind: "publishService",
        name,
        reason: `It is a publish service collection, which ${appName()} doesn't import`,
      });
  }
  return { albums, unmapped };
}

/** A photo whose Lightroom players a read replaced, with the ones it had before. */
export interface FacesChanged {
  id: string;
  before: SourceTagInput[];
}

const regionKey = (r: ArrayLike<number> | null | undefined) =>
  r ? Array.from(r, (v) => Number(v).toFixed(4)).join(",") : "";

/** Lightroom's named faces on Sports photos become their players (LIGHTROOM_SOURCE), replacing what
 *  an earlier read gave. Photos whose faces are as last read are left alone, so a re-read every few
 *  minutes changes nothing. Names are people's: never logged. */
export async function applyLightroomFaces(userId: string, photos: PhotoChange[]): Promise<FacesChanged[]> {
  const sports = photos.filter((p) => p.captureId && p.faces);
  if (sports.length === 0) return [];
  const rows = await pool.query<{
    capture_id: string;
    tag: string;
    source: string;
    state: string;
    region: number[] | null;
  }>(
    `SELECT capture_id, tag, source, state, region FROM capture_tag_sources
      WHERE user_id = $1 AND capture_id = ANY($2::uuid[]) AND (source = $3 OR state = 'rejected')`,
    [userId, sports.map((p) => p.captureId), LIGHTROOM_SOURCE],
  );
  const had = new Map<string, { rejected: Set<string>; keys: string[]; before: SourceTagInput[] }>();
  for (const r of rows.rows) {
    const h = had.get(r.capture_id) ?? { rejected: new Set(), keys: [], before: [] };
    if (r.state === "rejected") h.rejected.add(r.tag.toLowerCase());
    else if (r.source === LIGHTROOM_SOURCE) {
      h.keys.push(`${r.tag.toLowerCase()}@${regionKey(r.region)}`);
      const [x, y, w, hh] = r.region ?? [];
      h.before.push({
        facet: "Player" as SourceTagInput["facet"],
        value: r.tag.slice(r.tag.indexOf("|") + 1),
        state: r.state as SourceTagInput["state"],
        ...(r.region && { region: { x, y, w, h: hh } }),
      });
    }
    had.set(r.capture_id, h);
  }
  const changed: FacesChanged[] = [];
  for (const p of sports) {
    const h = had.get(p.captureId!) ?? { rejected: new Set<string>(), keys: [], before: [] };
    const wanted = new Map<string, string>();
    for (const f of p.faces!) {
      const tag = `player|${f.name.trim().toLowerCase()}`;
      if (!facetValueProblem(f.name.trim()) && !h.rejected.has(tag) && !wanted.has(tag))
        wanted.set(tag, `${tag}@${regionKey(f.region && [f.region.x, f.region.y, f.region.w, f.region.h])}`);
    }
    const same = [...wanted.values()].sort().join("\n") === [...h.keys].sort().join("\n");
    if (same) continue;
    await applyFaceNames(userId, p.captureId!, LIGHTROOM_SOURCE, p.faces!);
    changed.push({ id: p.captureId!, before: h.before });
  }
  return changed;
}
