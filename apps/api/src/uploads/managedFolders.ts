// Where a Lifer-managed original was filed, and where it goes when its species changes or the
// library is reorganized. Each kind of file follows its own filing rule (users.filing_rules): the
// library, a folder, or one or more drives (filled in turn, or each file copied to every one). A
// file whose drive isn't connected is held in the library drive's holding folder and moved on by
// filingQueue.ts once it is. A new file for a library folder on another drive (a network share)
// waits in Lifer's own data folder the same way, so an import runs at local disk speed. A species
// change keeps a file under the folder it was filed under (its root); Reorganize also moves files
// between drives to follow their rule.
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { pool } from "@lifer/core/db.js";
import { APP_DATA_DIR, DATA_DIR, ORIGINALS_DIR, SINGLE_USER_MODE } from "@lifer/core/config.js";
import { formatBytes, freeSpace, ROOM_MARGIN } from "@lifer/core/lib/freeSpace.js";
import { isWithin, isWithinResolved } from "@lifer/core/lib/pathContainment.js";
import { moveToFolder } from "@lifer/core/lib/safeFs.js";
import {
  checkLibraryFolder,
  libraryUnplugged,
  libraryUnreachable,
  noteLibrarySeen,
} from "@lifer/core/lib/libraryFolder.js";
import { reserveFor, volumeOf } from "../lib/importSpace.js";
import { removeEmptyDirsUpward } from "../lib/fsCleanup.js";
import { getUserFileSettings, type UserFileSettings } from "../lib/userFileSettings.js";
import {
  isReadableDir,
  resolveChosenVolumeDestination,
  VOLUME_ORIGINALS_SUBDIR,
  type ChosenVolumeDestination as ChosenVolume,
} from "../storageVolumes/resolve.js";
import { captureTimeFromTags, readExifTags } from "./exif.js";
import {
  DEFAULT_FILING_RULES,
  PLACE_FOLDER_LEVELS,
  filingRuleFor,
  levelsForPhoto,
  type FilingKind,
  type FilingRule,
  type FolderLevel,
  type Mode,
  type TripKind,
} from "@lifer/shared";
import { originalsFolder } from "./organizedPath.js";
import { queueTransfers } from "./filingQueue.js";
import { photoPlaceForRegion } from "../regions/photoPlace.js";
import { vehicleFacts } from "../vehicles/facts.js";
import { resolveSpeciesFolderName, sanitizeForFilesystem } from "./speciesFolderName.js";

export type Subfolder = "RAW" | "Adjusted" | "Video" | "Audio";

export function subfolderFor(kind: string): Subfolder {
  return kind === "raw" ? "RAW" : kind === "video" ? "Video" : kind === "audio" ? "Audio" : "Adjusted";
}

/** Which filing rule a file follows. A camera JPEG is one shot beside a RAW, not an edit. */
export function filingKindFor(subfolder: Subfolder, cameraJpeg = false): FilingKind {
  if (subfolder === "RAW") return "raw";
  if (subfolder === "Video") return "video";
  if (subfolder === "Audio") return "audio";
  return cameraJpeg ? "cameraJpeg" : "edit";
}

export const KIND_WORD: Record<FilingKind, string> = {
  raw: "RAWs",
  cameraJpeg: "camera JPEGs",
  edit: "photos",
  video: "videos",
  audio: "sound recordings",
};

/** Files waiting for their drive, on the library's drive. Never a filing root, so nothing else
 *  refiles them while they wait. */
export const HOLD_DIR = path.join(DATA_DIR, ".lifer-held");
/** New files for a library folder on another drive, on this computer until they're moved in. */
export const LOCAL_HOLD_DIR = path.join(APP_DATA_DIR, "library-incoming");
export const isHeldLocally = (file: string) => isWithinResolved(LOCAL_HOLD_DIR, file);
export const isHeld = (file: string) => isWithinResolved(HOLD_DIR, file) || isHeldLocally(file);

const deviceOf = (dir: string) =>
  stat(dir).then(
    (s) => s.dev,
    () => null,
  );
// Desktop only: a server's data volume is no faster than its library. A missing library folder is
// held for only when its drive is unplugged (libraryUnplugged); otherwise the import fails.
const onAnotherDrive = async () => {
  if (!SINGLE_USER_MODE) return false;
  // A library that doesn't answer in time waits like an unplugged one, before the uncapped stat below.
  // Looked at afresh only while the last check was fine, so an outage costs one wait, not one per file.
  if (libraryUnreachable() || ((await checkLibraryFolder()) && libraryUnreachable())) return true;
  const [library, appData] = await Promise.all([deviceOf(ORIGINALS_DIR), deviceOf(APP_DATA_DIR)]);
  if (appData === null) return false;
  if (library === null) return libraryUnplugged();
  noteLibrarySeen();
  return library !== appData;
};
let libraryOnAnotherDrive = onAnotherDrive;
/** The library folder is on another drive than Lifer's data (or that drive is unplugged). */
export const isLibraryOnAnotherDrive = () => libraryOnAnotherDrive();
/** Tests stand in another drive. */
export function setLibraryDriveCheck(check: (() => Promise<boolean>) | null): void {
  libraryOnAnotherDrive = check ?? onAnotherDrive;
}

/** Neither the rule's drive nor the library's drive has room for the file. */
export class FilingNoRoomError extends Error {
  statusCode = 409;
  code = "no_room";
}

/** A move or copy owed to a drive (or a folder) that isn't connected, or a copy for "copy to
 *  every drive": queued with the file's row (captureRows.ts insertOriginal). */
export interface PendingTransfer {
  action: "move" | "copy";
  volumeId: string | null;
  folder: string | null;
  kind: FilingKind;
}

export interface FilingTarget {
  base: string;
  volume: ChosenVolume | null;
  transfers: PendingTransfer[];
}

// "Use another drive this time": per user, another drive stands in for a missing one while it's
// missing, until an hour after it was last used (drive_substitutes, so a restart keeps it).
export async function substituteDrive(userId: string, from: string, to: string | null): Promise<void> {
  if (to)
    await pool.query(
      `INSERT INTO drive_substitutes (user_id, from_volume_id, to_volume_id) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, from_volume_id) DO UPDATE SET to_volume_id = $3, used_at = now()`,
      [userId, from, to],
    );
  else await pool.query(`DELETE FROM drive_substitutes WHERE user_id = $1 AND from_volume_id = $2`, [userId, from]);
}
async function substitutes(userId: string, ids: string[]): Promise<string[]> {
  const res = await pool.query<{ from_volume_id: string; to_volume_id: string }>(
    `SELECT from_volume_id, to_volume_id FROM drive_substitutes
      WHERE user_id = $1 AND from_volume_id = ANY($2::uuid[]) AND used_at > now() - interval '1 hour'`,
    [userId, ids],
  );
  return ids.map((id) => res.rows.find((r) => r.from_volume_id === id)?.to_volume_id ?? id);
}

/** Where a file goes on a drive: the rule's folder there, or its "Lifer Originals" folder. */
export const ruleBaseOn = (rule: Pick<FilingRule, "folder">, dest: ChosenVolume): ChosenVolume => {
  const base = rule.folder ? path.join(dest.mountPath, rule.folder) : dest.baseDir;
  return { ...dest, baseDir: base };
};

/** Files a held file in the holding folder, after checking the library's drive has room. */
async function hold(
  label: string,
  kind: FilingKind,
  bytes: number,
  transfers: PendingTransfer[],
): Promise<FilingTarget> {
  const free = bytes > 0 ? await freeSpace(DATA_DIR) : null;
  if (free != null && free < bytes * ROOM_MARGIN)
    throw new FilingNoRoomError(
      `${label} isn't connected and there's no room to keep its ${KIND_WORD[kind]} until it is: ` +
        `they need ${formatBytes(bytes)} and ${formatBytes(free)} is free. Connect ${label}, or free up space.`,
    );
  return { base: path.join(HOLD_DIR, kind), volume: null, transfers };
}

/** Where the kind's rule files a new file of `bytes`, on which drive, and what's owed to drives
 *  that aren't connected. A drive removed from Library locations is left out (none left: the
 *  library); a missing one gets the file later. `holdBytes` is checked against the library's
 *  drive when the file has to wait there. */
async function ruleTarget(
  userId: string,
  rule: FilingRule,
  kind: FilingKind,
  bytes: number,
  holdBytes = bytes,
): Promise<FilingTarget> {
  if (rule.volumeIds.length > 0) {
    const subs = await substitutes(userId, rule.volumeIds);
    const known = await pool.query<{ id: string; label: string }>(
      `SELECT id, label FROM storage_volumes WHERE id = ANY($1::uuid[]) AND (user_id = $2 OR kind = 'root') AND removed_at IS NULL`,
      [[...rule.volumeIds, ...subs], userId],
    );
    const labelOf = (id: string) => known.rows.find((r) => r.id === id)?.label;
    const drives: Array<{ id: string; label: string; dest: ChosenVolume | null }> = [];
    for (const [i, ruleId] of rule.volumeIds.entries()) {
      // A drive picked to stand in for this one ("Use another drive this time") only while it's missing.
      let id = ruleId;
      let dest = labelOf(id) ? await resolveChosenVolumeDestination(userId, id) : null;
      if (!dest && subs[i] !== ruleId && labelOf(subs[i])) {
        const stand = await resolveChosenVolumeDestination(userId, subs[i]);
        if (stand) {
          [id, dest] = [subs[i], stand];
          await pool.query(`UPDATE drive_substitutes SET used_at = now() WHERE user_id = $1 AND from_volume_id = $2`, [
            userId,
            ruleId,
          ]);
        }
      }
      const label = labelOf(id);
      if (!label || drives.some((d) => d.id === id)) continue;
      drives.push({ id, label, dest: dest && ruleBaseOn(rule, dest) });
    }
    if (drives.length === 0) return { base: ORIGINALS_DIR, volume: null, transfers: [] };
    const owed = (action: "move" | "copy", id: string): PendingTransfer => ({
      action,
      volumeId: id,
      folder: null,
      kind,
    });
    if (rule.multiDrive === "mirror" && drives.length > 1) {
      const primary = drives.find((d) => d.dest);
      if (!primary)
        return hold(
          drives[0].label,
          kind,
          holdBytes,
          drives.map((d, i) => owed(i === 0 ? "move" : "copy", d.id)),
        );
      const copies = drives.filter((d) => d !== primary).map((d) => owed("copy", d.id));
      return { base: primary.dest!.baseDir, volume: primary.dest, transfers: copies };
    }
    // Fill one, then the next: the first connected drive that keeps its margin free after this file.
    const keep = rule.keepFreeGb * 1e9;
    for (const d of drives) {
      if (!d.dest) continue;
      const free = await freeSpace(d.dest.mountPath);
      if (free == null || free - bytes * ROOM_MARGIN >= keep)
        return { base: d.dest.baseDir, volume: d.dest, transfers: [] };
    }
    const missing = drives.find((d) => !d.dest);
    if (missing) return hold(missing.label, kind, holdBytes, [owed("move", missing.id)]);
    throw new FilingNoRoomError(
      `${drives.map((d) => d.label).join(", ")} ${drives.length > 1 ? "are" : "is"} full for ${KIND_WORD[kind]}. ` +
        "Add a drive in Settings > Library > Where files go, or free up space.",
    );
  }
  // A folder on this computer, or on a drive that isn't registered: writing into a missing mount
  // would make a plain folder on the main drive.
  if (rule.folder) {
    if (!isReadableDir(rule.folder))
      return hold(path.basename(rule.folder), kind, holdBytes, [
        { action: "move", volumeId: null, folder: rule.folder, kind },
      ]);
    return { base: rule.folder, volume: null, transfers: [] };
  }
  return { base: ORIGINALS_DIR, volume: null, transfers: [] };
}

/** The folder a new file of this kind is filed under, the drive it's on, and any moves or copies
 *  owed to drives that aren't connected: a trip's own folder or the drive picked for this import
 *  win, then the kind's filing rule, then the library. `bytes` is the file's size, for the free
 *  space checks. With speciesFolder, the one place that decides where a file goes. */
export async function filingTarget(
  userId: string,
  kind: FilingKind,
  picked: { tripBaseDir?: string | null; chosenVolume?: ChosenVolume | null; bytes?: number },
  settings?: UserFileSettings,
): Promise<FilingTarget> {
  if (picked.tripBaseDir) return { base: picked.tripBaseDir, volume: picked.chosenVolume ?? null, transfers: [] };
  if (picked.chosenVolume) return { base: picked.chosenVolume.baseDir, volume: picked.chosenVolume, transfers: [] };
  const s = settings ?? (await getUserFileSettings(userId));
  const target = await ruleTarget(userId, filingRuleFor(s.rules, kind), kind, picked.bytes ?? 0);
  if (target.base !== ORIGINALS_DIR || !(await libraryOnAnotherDrive())) return target;
  // Short of room here, a library that's connected takes the file directly, if slowly.
  const here = await volumeOf(APP_DATA_DIR);
  const room = !here || here.free - (picked.bytes ?? 0) * ROOM_MARGIN >= reserveFor(here.total);
  if (!room && !libraryUnreachable() && existsSync(ORIGINALS_DIR)) return target;
  return {
    base: path.join(LOCAL_HOLD_DIR, kind),
    volume: null,
    transfers: [{ action: "move", volumeId: null, folder: ORIGINALS_DIR, kind }],
  };
}

/** Where Reorganize puts a managed original of `kind` now on `volumeId`: its own drive when the
 *  rule lists it and it's connected, else where a new file would go. A target that isn't connected
 *  comes back under HOLD_DIR with the move in `transfers`; the file itself stays where it is. */
export async function reorganizeTarget(
  userId: string,
  settings: UserFileSettings,
  kind: FilingKind,
  volumeId: string | null,
  bytes: number,
): Promise<FilingTarget> {
  const rule = filingRuleFor(settings.rules, kind);
  if (volumeId && rule.volumeIds.includes(volumeId)) {
    const dest = await resolveChosenVolumeDestination(userId, volumeId);
    if (dest) {
      const volume = ruleBaseOn(rule, dest);
      const copies: PendingTransfer[] =
        rule.multiDrive === "mirror"
          ? rule.volumeIds
              .filter((id) => id !== volumeId)
              .map((id) => ({ action: "copy", volumeId: id, folder: null, kind }))
          : [];
      return { base: volume.baseDir, volume, transfers: copies };
    }
  }
  return ruleTarget(userId, rule, kind, bytes, 0);
}

/** The folders filing rules file into on a drive mounted at `mountPath` (null: this computer). */
function ruleRoots(settings: UserFileSettings, volumeId: string | null, mountPath: string | null): string[] {
  return Object.values(settings.rules)
    .filter(
      (r): r is FilingRule => !!r?.folder && (volumeId ? r.volumeIds.includes(volumeId) : r.volumeIds.length === 0),
    )
    .map((r) => (mountPath ? path.join(mountPath, r.folder!) : r.folder!));
}

/** SQL for the folder trip `t` files a photo of mode `domain` into: none outside Wildlife on a trip
 *  that follows the layout, so its branches place it. */
export const tripFolderSql = (t: string, domain: string) =>
  `CASE WHEN ${t}.follows_layout AND ${domain} <> 'wildlife' THEN NULL ELSE ${t}.destination_folder END`;

export interface ManagedOriginalRow {
  ref: string;
  volume_id: string | null;
  volume_relative_path: string | null;
  /** The destination folder of the trip its capture belongs to, if any. */
  trip_destination: string | null;
}

export interface ManagedFileLocation {
  /** The file's current path: on a volume, its current mount plus the stored relative path. */
  path: string;
  /** The volume's current mount when the file is on one; relative paths are kept against it. */
  mountPath: string | null;
  /** The folder the file was filed under, or null when it's under none Lifer knows. */
  root: string | null;
  /** The root is a trip's destination folder, which never gets a location folder. */
  tripRoot: boolean;
}

/** Where a managed original is and which root it was filed under. Null when its volume isn't
 *  connected, so nothing can be moved. `otherTripFolders` are roots too, for a file whose photo
 *  just left that trip. `settings`: its mode's, Wildlife's when left out. */
export async function locateManagedOriginal(
  userId: string,
  row: ManagedOriginalRow,
  otherTripFolders: string[] = [],
  settings?: UserFileSettings,
): Promise<ManagedFileLocation | null> {
  let filePath = row.ref;
  let mountPath: string | null = null;
  if (row.volume_id) {
    const volume = await resolveChosenVolumeDestination(userId, row.volume_id);
    if (!volume || row.volume_relative_path == null) return null;
    mountPath = volume.mountPath;
    filePath = `${mountPath}${row.volume_relative_path}`;
  }
  const tripDirs = [...(row.trip_destination ? [row.trip_destination] : []), ...otherTripFolders];
  const root = rootOf(
    filePath,
    fileRoots(settings ?? (await getUserFileSettings(userId)), row.volume_id, mountPath, tripDirs),
  );
  return { path: filePath, mountPath, root: root?.dir ?? null, tripRoot: root?.trip ?? false };
}

export interface FileRoot {
  dir: string;
  trip: boolean;
}

/** The folders a file on `volumeId` (mounted at `mountPath`; null: this computer) can have been
 *  filed under: its trip's folders, then its drive's "Lifer Originals" or the library, then the
 *  filing rules' folders there. */
export function fileRoots(
  settings: UserFileSettings,
  volumeId: string | null,
  mountPath: string | null,
  tripDirs: string[] = [],
): FileRoot[] {
  return [
    ...tripDirs.map((dir) => ({ dir, trip: true })),
    { dir: mountPath ? path.join(mountPath, VOLUME_ORIGINALS_SUBDIR) : ORIGINALS_DIR, trip: false },
    ...ruleRoots(settings, volumeId, mountPath).map((dir) => ({ dir, trip: false })),
  ];
}

/** The root a file sits under. A held file waits for its drive (filingQueue.ts): none, so nothing
 *  else refiles it. */
export const rootOf = (filePath: string, roots: FileRoot[]): FileRoot | null =>
  isHeld(filePath) ? null : (roots.find((r) => isWithinResolved(r.dir, filePath)) ?? null);

/** The filing rule a managed original follows. A JPEG is a camera JPEG when it was shot beside a
 *  RAW and no editor made it (`cameraOriginal`, read from its tags). */
export const reorganizeKind = (o: { kind: string; hasRaw: boolean; cameraOriginal: boolean | null }): FilingKind =>
  filingKindFor(subfolderFor(o.kind), o.kind === "jpeg" && o.hasRaw && !!o.cameraOriginal);

export interface ReorganizePlan {
  /** The rule's base the file is filed under (on another drive or folder too), or null for a file
   *  in a trip's folder, which stays under it. */
  target: FilingTarget | null;
  /** Its drive isn't connected: the move is queued and the file stays. */
  waiting: boolean;
  /** It changes root (another drive or folder), which the preview counts. */
  moves: boolean;
}

/** What Reorganize does with a managed original of `kind` filed under `root` (null: under none
 *  Lifer knows, so it's filed by its rule): the one decision its preview and its run both make,
 *  so they can't disagree. `bytes` is its size, for the free space checks (0 in the preview). */
export async function planReorganize(
  userId: string,
  settings: UserFileSettings,
  f: { kind: FilingKind; volumeId: string | null; root: FileRoot | null; bytes: number },
): Promise<ReorganizePlan> {
  if (f.root?.trip) return { target: null, waiting: false, moves: false };
  const target = await reorganizeTarget(userId, settings, f.kind, f.volumeId, f.bytes);
  const waiting = isHeld(target.base);
  return { target, waiting, moves: waiting || !f.root || path.resolve(target.base) !== path.resolve(f.root.dir) };
}

/** The camera's wall-clock time from the file, which the year folder goes by. Null when
 *  unreadable, so the folder falls back to taken_at. */
async function fileWallClock(filePath: string): Promise<string | null> {
  try {
    return captureTimeFromTags(await readExifTags(filePath))?.wallClock ?? null;
  } catch {
    return null;
  }
}

async function speciesFolderParts(userId: string, speciesId: string, namingStyles: string[]) {
  const res = await pool.query<{
    taxon_class: string | null;
    inat_iconic_taxon: string | null;
    taxon_order: string | null;
    family: string | null;
    scientific_name: string;
  }>(`SELECT taxon_class, inat_iconic_taxon, taxon_order, family, scientific_name FROM species WHERE id = $1`, [
    speciesId,
  ]);
  return {
    speciesFolderName: await resolveSpeciesFolderName(userId, speciesId),
    taxonClass: res.rows[0]?.taxon_class ?? null,
    inatIconicTaxon: res.rows[0]?.inat_iconic_taxon ?? null,
    taxonOrder: res.rows[0]?.taxon_order ?? null,
    family: res.rows[0]?.family ?? null,
    scientificName: res.rows[0]?.scientific_name ?? null,
    namingStyles,
  };
}

const DATE_LEVELS = new Set<string>(["wildlifeYear", "year", "month", "date"]);
const TAXON_LEVELS = new Set<string>(["group", "order", "family", "genus", "species"]);
const isDateLevel = (l: string) =>
  DATE_LEVELS.has(l) || l.startsWith("date:") || l.startsWith("dateLabel:") || l.startsWith("name:");
/** The rule has a level that goes by the capture date, in any branch: the file's own clock is read. */
export const ruleIsDated = (rule: FilingRule) =>
  [...rule.layout, ...(rule.branches ?? []).flatMap((b) => b.levels)].some(isDateLevel);
const isPlaceLevel = (l: string) => PLACE_FOLDER_LEVELS.has(l as FolderLevel);

/** What a file is filed by: a Wildlife photo's species, or another mode's own facts. A Vehicles
 *  photo's capture gives its make, model and facet levels. */
export type FilingSubject =
  { mode: "wildlife"; speciesId: string } | { mode: Exclude<Mode, "wildlife">; captureId?: string };

export interface FilingFacts {
  subfolder: Subfolder;
  takenAt: Date | null;
  wallClock?: string | null;
  locationLabel?: string | null;
  /** The capture's region, for the country and province folders. */
  regionId?: string | null;
  /** The capture's trip, for the trip folder and the event, trip or other branch. */
  tripId?: string | null;
  /** For "name:" levels' {camera}. */
  camera?: string | null;
  allowLocation?: boolean;
  /** A JPEG shot beside a RAW, which follows the camera JPEG rule. */
  cameraJpeg?: boolean;
}

const usesToken = (layout: readonly string[], token: RegExp) =>
  layout.some((l) => l.startsWith("name:") && token.test(l));
const VEHICLE_TOKEN = /\{(kind|make|model|registration|fleet number|car number|vessel name)\}/;
const SPORTS_TOKEN = /\{(season|sport)\??\}/;
/** Whether a rule's layout or any branch names a vehicle level. */
export const ruleNamesVehicle = (rule: Pick<FilingRule, "layout" | "branches">) =>
  [rule.layout, ...(rule.branches ?? []).map((b) => b.levels)].some((l) => usesToken(l, VEHICLE_TOKEN));

/** The folder a new or refiled original goes in under `base` (filingTarget's, or the file's own
 *  root), following its kind's filing rule in the subject's mode. Every caller files through here,
 *  so files of a kind that share a layout always share one folder. `allowLocation: false` leaves
 *  out the trip, country, province and place levels (a trip's own folder, a reimport); outside
 *  Wildlife it leaves out every level, so a trip's or event's own folder takes its photos straight
 *  in. Pass `settings` (the subject's mode's) to reuse ones already read. */
export async function filingFolder(
  userId: string,
  subject: FilingSubject,
  base: string,
  o: FilingFacts,
  settings?: UserFileSettings,
): Promise<string> {
  const s = settings ?? (await getUserFileSettings(userId, subject.mode));
  const rule = filingRuleFor(s.rules, filingKindFor(o.subfolder, o.cameraJpeg));
  const allowLocation = o.allowLocation ?? true;
  const wantsTrip =
    !!rule.branches ||
    rule.layout.some((l) => l === "trip" || l.startsWith("dateLabel:")) ||
    usesToken(rule.layout, /\{(trip|event|trip or place)\}/);
  // Only Sports reads its event's season and sport, and only for a rule that names them.
  const wantsSports =
    subject.mode === "sports" &&
    [rule.layout, ...(rule.branches ?? []).map((b) => b.levels)].some((l) => usesToken(l, SPORTS_TOKEN));
  const trip =
    allowLocation && (wantsTrip || wantsSports) && o.tripId
      ? (
          await pool.query<{ name: string | null; kind: TripKind; season?: string | null; sport?: string | null }>(
            wantsSports
              ? `SELECT t.name, t.kind, s.name AS season, se.sport FROM trips t
                   LEFT JOIN sports_events se ON se.trip_id = t.id LEFT JOIN seasons s ON s.id = se.season_id
                  WHERE t.id = $1`
              : `SELECT name, kind FROM trips WHERE id = $1`,
            [o.tripId],
          )
        ).rows[0]
      : undefined;
  const tripName = trip?.name ?? null;
  // Only Vehicles reads its catalog, and only for a rule that names it.
  const vehicle =
    subject.mode === "vehicles" && subject.captureId && ruleNamesVehicle(rule)
      ? (await vehicleFacts([subject.captureId])).get(subject.captureId)
      : undefined;
  let layout = levelsForPhoto(rule, {
    day: null,
    trip: tripName ? { name: tripName, kind: trip!.kind } : null,
    vehicle,
  });
  if (!allowLocation)
    layout =
      subject.mode === "wildlife"
        ? layout.filter(
            (l) => !isPlaceLevel(l) && !usesToken([l], /\{(trip|event|trip or place|place|country|province)\}/),
          )
        : [];
  const place =
    layout.includes("country") || layout.includes("province") || usesToken(layout, /\{(country|province)\}/)
      ? await photoPlaceForRegion(pool, o.regionId ?? null)
      : null;
  const taxa =
    subject.mode === "wildlife"
      ? await speciesFolderParts(userId, subject.speciesId, s.namingStyles)
      : { speciesFolderName: "", taxonClass: null };
  return originalsFolder(base, {
    ...taxa,
    layout,
    topFolder: rule.topFolder,
    naming: rule.naming,
    tripName,
    tripKind: trip?.kind ?? null,
    camera: o.camera ?? null,
    vehicle,
    season: trip?.season ?? null,
    sport: trip?.sport ?? null,
    locationLabel: allowLocation ? (o.locationLabel ?? null) : null,
    country: place?.country ?? null,
    province: place?.state ?? null,
    takenAt: o.takenAt,
    takenAtWallClock: o.wallClock ?? null,
    subfolder: rule.subfolder ? o.subfolder : null,
  });
}

/** filingFolder for a Wildlife photo of `speciesId`. */
export function speciesFolder(
  userId: string,
  speciesId: string,
  base: string,
  o: FilingFacts,
  settings?: UserFileSettings,
): Promise<string> {
  return filingFolder(userId, { mode: "wildlife", speciesId }, base, o, settings);
}

/** The folder the kind's filing rule files a managed original in, under `location.root`: what
 *  Reorganize applies. A trip's own folder never gets the trip or location levels, as trip
 *  imports file it. Null for a file outside every root Lifer knows. */
export async function organizedFolderFor(
  userId: string,
  location: ManagedFileLocation,
  original: {
    kind: string;
    subject: FilingSubject;
    takenAt: Date | null;
    locationLabel: string | null;
    regionId: string | null;
    tripId: string | null;
    camera?: string | null;
    cameraJpeg?: boolean;
  },
  /** The subject's mode's. */
  settings: UserFileSettings,
): Promise<string | null> {
  if (!location.root) return null;
  const rule = filingRuleFor(settings.rules, filingKindFor(subfolderFor(original.kind), original.cameraJpeg));
  return filingFolder(
    userId,
    original.subject,
    location.root,
    {
      subfolder: subfolderFor(original.kind),
      takenAt: original.takenAt,
      wallClock: ruleIsDated(rule) ? await fileWallClock(location.path) : null,
      locationLabel: original.locationLabel,
      regionId: original.regionId,
      tripId: original.tripId,
      camera: original.camera,
      allowLocation: !location.tripRoot,
      cameraJpeg: original.cameraJpeg,
    },
    settings,
  );
}

export interface MovedOriginal {
  from: string;
  to: string;
  /** The new path relative to the volume's mount, for a file on a volume; else null. */
  volumeRelativePath: string | null;
}

/** Files a Lifer-managed original into its species' folder after its species changed (or a
 *  capture claimed an unmatched RAW). When the layout ends in group and species folders, only
 *  those change: the root and the folders above them stay as they are. Otherwise, or for a file
 *  that isn't in that layout, it's filed under its own root with the current layout; one outside every root Lifer knows, or on
 *  a drive that isn't connected, stays where it is. A file Lifer doesn't manage is never moved.
 *  Returns null when nothing moved; the caller saves the new ref (and volume path). */
export async function moveManagedOriginalToSpeciesFolder(
  userId: string,
  originalId: string,
  speciesId: string,
): Promise<MovedOriginal | null> {
  const res = await pool.query<
    ManagedOriginalRow & {
      kind: string;
      managed: boolean;
      taken_at: Date | null;
      location_label: string | null;
      region_id: string | null;
      trip_id: string | null;
    }
  >(
    // captures_all: a hidden photo's files are filed like any other.
    `SELECT o.ref, o.kind, o.managed, o.volume_id, o.volume_relative_path,
            t.destination_folder AS trip_destination, c.taken_at, c.location_label, c.region_id, c.trip_id
     FROM originals o
     LEFT JOIN captures_all c ON c.id = o.capture_id
     LEFT JOIN trips t ON t.id = c.trip_id
     WHERE o.id = $1`,
    [originalId],
  );
  const row = res.rows[0];
  if (!row || !row.managed) return null;
  const location = await locateManagedOriginal(userId, row);
  // A held file is filed in its species' folder when it reaches its drive.
  if (!location || !existsSync(location.path) || isHeld(location.path)) return null;

  const sourceDir = path.dirname(location.path);
  const settings = await getUserFileSettings(userId);
  const kind = subfolderFor(row.kind);
  const rule = filingRuleFor(settings.rules, filingKindFor(kind));
  // A file whose rule has no species folder (RAWs by date) stays put, so catalogs pointing at it
  // stay valid.
  if (!rule.layout.some((l) => TAXON_LEVELS.has(l))) return null;
  // <above>/<group and species folders>/<fixed folders>/<RAW|Adjusted|Video>: everything in
  // <above> is kept. Only group and species always have a folder, so with an order or family
  // among them the path can't be counted back: the file is refiled whole.
  let end = rule.layout.length;
  while (end > 0 && rule.layout[end - 1].startsWith("fixed:")) end--;
  let tailStart = end;
  while (tailStart > 0 && TAXON_LEVELS.has(rule.layout[tailStart - 1])) tailStart--;
  const tail = rule.layout.slice(tailStart, end);
  const after = [...rule.layout.slice(end).map((l) => l.slice(6)), ...(rule.subfolder ? [kind] : [])];
  const countable = tail.length > 0 && tail.every((l) => l === "group" || l === "species");
  let below = sourceDir;
  const seen: string[] = [];
  for (let i = 0; i < after.length; i++) {
    seen.unshift(path.basename(below));
    below = path.dirname(below);
  }
  let above = below;
  for (let i = 0; i < tail.length; i++) above = path.dirname(above);
  let folder: string | null;
  if (
    countable &&
    seen.join("/") === after.map((a) => sanitizeForFilesystem(a)).join("/") &&
    (!location.root || isWithinResolved(location.root, above))
  ) {
    folder = path.join(
      originalsFolder(above, {
        ...(await speciesFolderParts(userId, speciesId, settings.namingStyles)),
        layout: tail,
        takenAt: null,
        subfolder: null,
      }),
      ...seen,
    );
  } else {
    folder = await organizedFolderFor(
      userId,
      location,
      {
        kind: row.kind,
        subject: { mode: "wildlife", speciesId },
        takenAt: row.taken_at,
        locationLabel: row.location_label,
        regionId: row.region_id,
        tripId: row.trip_id,
      },
      settings,
    );
  }
  // Already filed in the right folder: moving it would only rename it to "-2".
  if (!folder || path.resolve(folder) === path.resolve(sourceDir)) return null;
  // Never off the file's volume: its stored path is relative to that volume.
  if (location.mountPath && !isWithin(location.mountPath, folder)) return null;

  const dest = await moveToFolder(location.path, folder);
  // Removes the emptied RAW/Adjusted folder and then the species folder, never the shared
  // taxon, year and location folders above them. Best effort.
  await removeEmptyDirsUpward(sourceDir, path.dirname(below)).catch(() => {});
  return {
    from: location.path,
    to: dest,
    volumeRelativePath: location.mountPath ? dest.slice(location.mountPath.length) : null,
  };
}

/** The subject a capture of `domain` is filed by; null for a Wildlife one with no species. */
export const subjectOf = (domain: Mode, speciesId: string | null, captureId?: string | null): FilingSubject | null =>
  domain === "vehicles" && captureId
    ? { mode: domain, captureId }
    : domain !== "wildlife"
      ? { mode: domain }
      : speciesId
        ? { mode: "wildlife", speciesId }
        : null;

/** After a fact its layout uses changed (its mode, its trip's kind or name): every managed
 *  original of the capture and its linked versions is filed again under its own root by its
 *  mode's rules, through the filing queue (copy, verify, record, remove). A file in a trip's own
 *  folder, held, on a drive that isn't connected, under a drive folder its rule no longer files
 *  to, or not Lifer's (linked, in place) stays where it is. Returns how many were queued. */
export async function refileCapture(userId: string, captureId: string): Promise<number> {
  const res = await pool.query<
    ManagedOriginalRow & { id: string; kind: string; domain: Mode; has_raw: boolean; camera_original: boolean | null }
  >(
    `SELECT o.id, o.ref, o.kind, o.volume_id, o.volume_relative_path, o.camera_original, c.domain,
            ${tripFolderSql("t", "c.domain")} AS trip_destination,
            EXISTS (SELECT 1 FROM originals r WHERE r.capture_id = o.capture_id AND r.kind = 'raw') AS has_raw
       FROM originals o
       JOIN captures_all c ON c.id = o.capture_id
       LEFT JOIN trips t ON t.id = c.trip_id
      WHERE o.managed AND o.user_id = $1
        AND (o.capture_id = $2 OR o.capture_id IN
              (SELECT capture_id FROM capture_versions WHERE group_capture_id = $2 AND state = 'linked'))`,
    [userId, captureId],
  );
  const settingsByMode = new Map<Mode, UserFileSettings>();
  let queued = 0;
  for (const row of res.rows) {
    const settings = settingsByMode.get(row.domain) ?? (await getUserFileSettings(userId, row.domain));
    settingsByMode.set(row.domain, settings);
    const at = await locateManagedOriginal(userId, row, [], settings);
    if (!at?.root || at.tripRoot || !(await stat(at.path).catch(() => null))) continue;
    // On a drive: the queue files it under that drive's base for its rule, so its path stays relative to it.
    const kind = reorganizeKind({ kind: row.kind, hasRaw: row.has_raw, cameraOriginal: row.camera_original });
    if (row.volume_id) {
      // The queue files it under the drive's base for its rule (its "Lifer Originals" once the rule
      // drops the drive): only when that is the root it's under, or it would leave that root.
      const rule = filingRuleFor(settings.rules, kind);
      const sub = rule.folder && rule.volumeIds.includes(row.volume_id) ? rule.folder : VOLUME_ORIGINALS_SUBDIR;
      if (path.resolve(at.mountPath!, sub) !== path.resolve(at.root)) continue;
    }
    const folder = row.volume_id ? null : at.root;
    // Replaces a row already queued for the same place, which a pass may be moving by the photo's
    // earlier mode right now; the new row then files it again by the mode it has now.
    await pool.query(
      `DELETE FROM filing_queue WHERE original_id = $1 AND action = 'move'
          AND COALESCE(volume_id::text, folder) = COALESCE($2::text, $3)`,
      [row.id, row.volume_id, folder],
    );
    await queueTransfers(pool, userId, row.id, [{ action: "move", volumeId: row.volume_id, folder, kind }]);
    queued++;
  }
  return queued;
}

/** Where filing would put a capture's file of `kind` now (its trip's folder, else the rule's
 *  base, then its layout); null for a Wildlife capture with no species. */
export async function filingFolderForCapture(captureId: string, kind: FilingKind): Promise<string | null> {
  const c = (
    await pool.query<{
      user_id: string;
      domain: Mode;
      species_id: string | null;
      taken_at: Date | null;
      location_label: string | null;
      region_id: string | null;
      trip_id: string | null;
      camera_model: string | null;
      trip_destination: string | null;
    }>(
      `SELECT c.user_id, c.domain, c.species_id, c.taken_at, c.location_label, c.region_id, c.trip_id, c.camera_model,
              ${tripFolderSql("t", "c.domain")} AS trip_destination
         FROM captures_all c LEFT JOIN trips t ON t.id = c.trip_id WHERE c.id = $1`,
      [captureId],
    )
  ).rows[0];
  const subject = c && subjectOf(c.domain, c.species_id, captureId);
  if (!c || !subject) return null;
  const settings = await getUserFileSettings(c.user_id, c.domain);
  const target = await filingTarget(c.user_id, kind, { tripBaseDir: c.trip_destination }, settings);
  return filingFolder(
    c.user_id,
    subject,
    target.base,
    {
      subfolder: kind === "raw" ? "RAW" : kind === "video" ? "Video" : kind === "audio" ? "Audio" : "Adjusted",
      cameraJpeg: kind === "cameraJpeg",
      takenAt: c.taken_at,
      locationLabel: c.location_label,
      regionId: c.region_id,
      tripId: c.trip_id,
      camera: c.camera_model,
      allowLocation: !c.trip_destination,
    },
    settings,
  );
}

/** Where `rule` would file one of the user's recent files of this kind, as a path under the
 *  rule's folder (one with the most levels filled, so the example shows them), or a sample's before
 *  there are any: Settings' live example. */
export async function folderLayoutExample(
  userId: string,
  rule: Pick<FilingRule, "layout" | "topFolder" | "subfolder" | "branches">,
  kind: FilingKind = "edit",
  mode: Mode = "wildlife",
): Promise<{ path: string; sample: boolean; branches?: { when: BranchKind; path: string }[] }> {
  if (mode !== "wildlife") return modeLayoutExample(rule, kind, mode);
  const current = await getUserFileSettings(userId);
  // The saved rule's folder naming, so the example shows names the way they'll be written.
  const naming = filingRuleFor(current.rules, kind).naming;
  const full: FilingRule = {
    ...rule,
    volumeIds: [],
    multiDrive: "fill",
    keepFreeGb: 0,
    folder: null,
    ...(naming ? { naming } : {}),
  };
  const settings = { ...current, rules: { ...current.rules, edit: full, [kind]: full } };
  const subfolder: Subfolder =
    kind === "raw" ? "RAW" : kind === "video" ? "Video" : kind === "audio" ? "Audio" : "Adjusted";
  const res = await pool.query<{
    species_id: string;
    taken_at: Date | null;
    location_label: string | null;
    region_id: string | null;
    trip_id: string | null;
    ref: string;
  }>(
    `SELECT c.species_id, c.taken_at, c.location_label, c.region_id, c.trip_id, o.ref
       FROM (SELECT * FROM captures WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50) c
       JOIN originals o ON o.capture_id = c.id AND o.kind = ANY($2::text[])
      ORDER BY (c.location_label IS NOT NULL)::int + (c.region_id IS NOT NULL)::int
             + (c.trip_id IS NOT NULL)::int + (c.taken_at IS NOT NULL)::int DESC, c.created_at DESC
      LIMIT 1`,
    [userId, subfolder === "Adjusted" ? ["jpeg"] : [subfolder.toLowerCase()]],
  );
  const row = res.rows[0];
  if (row) {
    const folder = await speciesFolder(
      userId,
      row.species_id,
      "",
      {
        subfolder,
        cameraJpeg: kind === "cameraJpeg",
        takenAt: row.taken_at,
        locationLabel: row.location_label,
        regionId: row.region_id,
        tripId: row.trip_id,
      },
      settings,
    );
    return { path: path.join(folder, path.basename(row.ref)), sample: false };
  }
  const folder = originalsFolder("", {
    layout: rule.layout,
    topFolder: rule.topFolder,
    speciesFolderName: "American Robin",
    taxonClass: "aves",
    taxonOrder: "Passeriformes",
    family: "Turdidae",
    scientificName: "Turdus migratorius",
    naming,
    tripName: "Alberta 2025",
    country: "Canada",
    province: "Alberta",
    locationLabel: "Pigeon Lake",
    takenAt: null,
    takenAtWallClock: "2025-06-14T08:30:00",
    subfolder: rule.subfolder ? subfolder : null,
  });
  const file = { raw: "IMG_4411.CR3", video: "MVI_4411.MP4", audio: "ZOOM0411.WAV" }[kind as string] ?? "IMG_4411.jpg";
  return { path: path.join(folder, file), sample: true };
}

type BranchKind = NonNullable<FilingRule["branches"]>[number]["when"];
const SAMPLE_TRIPS: Record<BranchKind, { name: string; kind: TripKind } | null> = {
  event: { name: "Christmas", kind: "event" },
  trip: { name: "Kenya", kind: "trip" },
  other: null,
};

const SAMPLE_VEHICLE = {
  kind: "aircraft" as const,
  make: "Airbus",
  model: "A320neo",
  facets: { Registration: "G-EUPT", Car: "46" },
};

/** Outside Wildlife: one sample path per branch (a photo at an event, on a trip, and any other),
 *  `path` being the "other" one. */
function modeLayoutExample(
  rule: Pick<FilingRule, "layout" | "topFolder" | "subfolder" | "branches">,
  kind: FilingKind,
  mode: Mode,
): { path: string; sample: boolean; branches: { when: BranchKind; path: string }[] } {
  const subfolder = rule.subfolder ? subfolderFor(kind) : null;
  const file = { raw: "IMG_4411.CR3", video: "MVI_4411.MP4", audio: "ZOOM0411.WAV" }[kind as string] ?? "IMG_4411.jpg";
  // Photos outside every branch file by the layout, so "other" always has an example.
  const whens = [...new Set<BranchKind>([...(rule.branches ?? []).map((b) => b.when), "other"])];
  const branches = whens.map((when) => {
    const sports = mode === "sports" && when === "event";
    const trip = sports ? { name: "Lions v Tigers", kind: "event" as const } : SAMPLE_TRIPS[when];
    const folder = originalsFolder("", {
      layout: levelsForPhoto(
        { ...DEFAULT_FILING_RULES.edit, ...rule },
        { day: null, trip, vehicle: mode === "vehicles" ? SAMPLE_VEHICLE : undefined },
      ),
      topFolder: rule.topFolder,
      speciesFolderName: "",
      taxonClass: null,
      tripName: trip?.name ?? null,
      tripKind: trip?.kind ?? null,
      country: "Kenya",
      province: "Nairobi",
      locationLabel: "Nairobi",
      camera: "Canon EOS R5",
      vehicle: mode === "vehicles" ? SAMPLE_VEHICLE : undefined,
      season: sports ? "2026" : null,
      sport: sports ? "Football" : null,
      takenAt: null,
      takenAtWallClock: "2026-03-14T08:30:00",
      subfolder,
    });
    return { when, path: path.join(folder, file) };
  });
  return { path: branches.find((b) => b.when === "other")!.path, sample: true, branches };
}
