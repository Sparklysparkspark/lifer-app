// Where a Lifer-managed original was filed, and where it goes when its species changes or the
// library is reorganized. Each kind of file follows its own filing rule (users.filing_rules). A
// managed file always stays under the folder it was filed under (its root): the main library
// (ORIGINALS_DIR), a chosen drive's or library root's "Lifer Originals" folder, a filing rule's own
// folder, or a trip's destination folder. It never moves to another drive or out of a trip, unless
// its photo's trip changed (reorganizeOriginals.ts's followTrip).
import { existsSync } from "node:fs";
import path from "node:path";
import { pool } from "@lifer/core/db.js";
import { ORIGINALS_DIR } from "@lifer/core/config.js";
import { isWithin, isWithinResolved } from "@lifer/core/lib/pathContainment.js";
import { moveToFolder } from "@lifer/core/lib/safeFs.js";
import { removeEmptyDirsUpward } from "../lib/fsCleanup.js";
import { getUserFileSettings, type UserFileSettings } from "../lib/userFileSettings.js";
import {
  isReadableDir,
  resolveChosenVolumeDestination,
  VOLUME_ORIGINALS_SUBDIR,
  type ChosenVolumeDestination as ChosenVolume,
} from "../storageVolumes/resolve.js";
import { captureTimeFromTags, readExifTags } from "./exif.js";
import { PLACE_FOLDER_LEVELS, filingRuleFor, type FilingKind, type FilingRule, type FolderLevel } from "@lifer/shared";
import { originalsFolder } from "./organizedPath.js";
import { photoPlaceForRegion } from "../regions/photoPlace.js";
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

const KIND_WORD: Record<FilingKind, string> = {
  raw: "RAWs",
  cameraJpeg: "camera JPEGs",
  edit: "photos",
  video: "videos",
  audio: "sound recordings",
};

/** A filing rule's drive or folder isn't there, so nothing of that kind is filed. */
export class FilingDriveMissingError extends Error {
  statusCode = 409;
  code = "drive_not_connected";
  constructor(label: string, kind: FilingKind) {
    super(`Connect ${label} to import ${KIND_WORD[kind]}, or change where they go in Settings > Library.`);
  }
}

/** Where the kind's rule files new files, on which drive. A drive removed from Library locations
 *  falls back to the library; one that's only unplugged throws FilingDriveMissingError. */
async function ruleTarget(
  userId: string,
  rule: FilingRule,
  kind: FilingKind,
): Promise<{ base: string; volume: ChosenVolume | null }> {
  if (rule.volumeId) {
    const dest = await resolveChosenVolumeDestination(userId, rule.volumeId);
    if (dest) {
      const base = rule.folder ? path.join(dest.mountPath, rule.folder) : dest.baseDir;
      return { base, volume: { ...dest, baseDir: base } };
    }
    const known = await pool.query<{ label: string }>(
      `SELECT label FROM storage_volumes WHERE id = $1 AND (user_id = $2 OR kind = 'root') AND removed_at IS NULL`,
      [rule.volumeId, userId],
    );
    if (known.rows[0]) throw new FilingDriveMissingError(known.rows[0].label, kind);
    return { base: ORIGINALS_DIR, volume: null };
  }
  // A folder on this computer, or on a drive that isn't registered: writing into a missing mount
  // would make a plain folder on the main drive.
  if (rule.folder) {
    if (!isReadableDir(rule.folder)) throw new FilingDriveMissingError(path.basename(rule.folder), kind);
    return { base: rule.folder, volume: null };
  }
  return { base: ORIGINALS_DIR, volume: null };
}

/** The folder a new file of this kind is filed under and the drive it's on: a trip's own folder
 *  or the drive picked for this import win, then the kind's filing rule, then the library. With
 *  speciesFolder, the one place that decides where a file goes. */
export async function filingTarget(
  userId: string,
  kind: FilingKind,
  picked: { tripBaseDir?: string | null; chosenVolume?: ChosenVolume | null },
  settings?: UserFileSettings,
): Promise<{ base: string; volume: ChosenVolume | null }> {
  if (picked.tripBaseDir) return { base: picked.tripBaseDir, volume: picked.chosenVolume ?? null };
  if (picked.chosenVolume) return { base: picked.chosenVolume.baseDir, volume: picked.chosenVolume };
  // shortcut: one drive per rule and a missing drive fails the import; phase 2 of
  // docs/plans/split-folder-layouts.md adds several drives, spill or mirror, and holding files until connected.
  const s = settings ?? (await getUserFileSettings(userId));
  return ruleTarget(userId, filingRuleFor(s.rules, kind), kind);
}

/** The folders filing rules file into on a drive mounted at `mountPath` (null: this computer). */
function ruleRoots(settings: UserFileSettings, volumeId: string | null, mountPath: string | null): string[] {
  return Object.values(settings.rules)
    .filter((r): r is FilingRule => !!r?.folder && r.volumeId === volumeId)
    .map((r) => (mountPath ? path.join(mountPath, r.folder!) : r.folder!));
}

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
 *  just left that trip. */
export async function locateManagedOriginal(
  userId: string,
  row: ManagedOriginalRow,
  otherTripFolders: string[] = [],
): Promise<ManagedFileLocation | null> {
  let filePath = row.ref;
  let mountPath: string | null = null;
  if (row.volume_id) {
    const volume = await resolveChosenVolumeDestination(userId, row.volume_id);
    if (!volume || row.volume_relative_path == null) return null;
    mountPath = volume.mountPath;
    filePath = `${mountPath}${row.volume_relative_path}`;
  }
  const roots: Array<{ dir: string; trip: boolean }> = [];
  if (row.trip_destination) roots.push({ dir: row.trip_destination, trip: true });
  for (const dir of otherTripFolders) roots.push({ dir, trip: true });
  // A file on a volume was filed in its "Lifer Originals" folder or a filing rule's folder there;
  // anything else in the library or a rule's folder on this computer.
  roots.push({ dir: mountPath ? path.join(mountPath, VOLUME_ORIGINALS_SUBDIR) : ORIGINALS_DIR, trip: false });
  for (const dir of ruleRoots(await getUserFileSettings(userId), row.volume_id, mountPath))
    roots.push({ dir, trip: false });
  const root = roots.find((r) => isWithinResolved(r.dir, filePath)) ?? null;
  return { path: filePath, mountPath, root: root?.dir ?? null, tripRoot: root?.trip ?? false };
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
  }>(`SELECT taxon_class, inat_iconic_taxon, taxon_order, family FROM species WHERE id = $1`, [speciesId]);
  return {
    speciesFolderName: await resolveSpeciesFolderName(userId, speciesId),
    taxonClass: res.rows[0]?.taxon_class ?? null,
    inatIconicTaxon: res.rows[0]?.inat_iconic_taxon ?? null,
    taxonOrder: res.rows[0]?.taxon_order ?? null,
    family: res.rows[0]?.family ?? null,
    namingStyles,
  };
}

const DATE_LEVELS = new Set<string>(["wildlifeYear", "year", "month", "date"]);
const TAXON_LEVELS = new Set<string>(["group", "order", "family", "species"]);
const isDateLevel = (l: string) => DATE_LEVELS.has(l) || l.startsWith("date:") || l.startsWith("dateLabel:");
const isPlaceLevel = (l: string) => PLACE_FOLDER_LEVELS.has(l as FolderLevel);

/** The folder a new or refiled original goes in under `base` (filingTarget's, or the file's own
 *  root), following its kind's filing rule. Every caller files through here, so files of a kind
 *  that share a layout always share one species folder. `allowLocation: false` leaves out the
 *  trip, country, province and place levels (a trip's own folder, a reimport). Pass `settings` to
 *  reuse ones already read. */
export async function speciesFolder(
  userId: string,
  speciesId: string,
  base: string,
  o: {
    subfolder: Subfolder;
    takenAt: Date | null;
    wallClock?: string | null;
    locationLabel?: string | null;
    /** The capture's region, for the country and province folders. */
    regionId?: string | null;
    /** The capture's trip, for the trip folder. */
    tripId?: string | null;
    allowLocation?: boolean;
    /** A JPEG shot beside a RAW, which follows the camera JPEG rule. */
    cameraJpeg?: boolean;
  },
  settings?: UserFileSettings,
): Promise<string> {
  const s = settings ?? (await getUserFileSettings(userId));
  const rule = filingRuleFor(s.rules, filingKindFor(o.subfolder, o.cameraJpeg));
  const allowLocation = o.allowLocation ?? true;
  const layout = allowLocation ? rule.layout : rule.layout.filter((l) => !isPlaceLevel(l));
  const labelled = layout.some((l) => l.startsWith("dateLabel:")) && allowLocation;
  const place =
    layout.includes("country") || layout.includes("province")
      ? await photoPlaceForRegion(pool, o.regionId ?? null)
      : null;
  const tripName =
    (layout.includes("trip") || labelled) && o.tripId
      ? ((await pool.query<{ name: string | null }>(`SELECT name FROM trips WHERE id = $1`, [o.tripId])).rows[0]
          ?.name ?? null)
      : null;
  return originalsFolder(base, {
    ...(await speciesFolderParts(userId, speciesId, s.namingStyles)),
    layout,
    topFolder: rule.topFolder,
    tripName,
    locationLabel: allowLocation ? (o.locationLabel ?? null) : null,
    country: place?.country ?? null,
    province: place?.state ?? null,
    takenAt: o.takenAt,
    takenAtWallClock: o.wallClock ?? null,
    subfolder: rule.subfolder ? o.subfolder : null,
  });
}

// shortcut: Reorganize applies each kind's layout within the file's own root and never moves it to
// another drive or rule folder; phase 2 of docs/plans/split-folder-layouts.md queues those moves.
/** The folder the kind's filing rule files a managed original in, under its own root: what
 *  Reorganize applies. A trip's own folder never gets the trip or location levels, as trip
 *  imports file it. Null for a file outside every root Lifer knows. */
export async function organizedFolderFor(
  userId: string,
  location: ManagedFileLocation,
  original: {
    kind: string;
    speciesId: string;
    takenAt: Date | null;
    locationLabel: string | null;
    regionId: string | null;
    tripId: string | null;
    cameraJpeg?: boolean;
  },
  settings: UserFileSettings,
): Promise<string | null> {
  if (!location.root) return null;
  const rule = filingRuleFor(settings.rules, filingKindFor(subfolderFor(original.kind), original.cameraJpeg));
  return speciesFolder(
    userId,
    original.speciesId,
    location.root,
    {
      subfolder: subfolderFor(original.kind),
      takenAt: original.takenAt,
      wallClock: rule.layout.some(isDateLevel) ? await fileWallClock(location.path) : null,
      locationLabel: original.locationLabel,
      regionId: original.regionId,
      tripId: original.tripId,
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
  if (!location || !existsSync(location.path)) return null;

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
        speciesId,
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

/** Where `rule` would file one of the user's recent files of this kind, as a path under the
 *  rule's folder (one with the most levels filled, so the example shows them), or a sample's before
 *  there are any: Settings' live example. */
export async function folderLayoutExample(
  userId: string,
  rule: Pick<FilingRule, "layout" | "topFolder" | "subfolder">,
  kind: FilingKind = "edit",
): Promise<{ path: string; sample: boolean }> {
  const current = await getUserFileSettings(userId);
  const full: FilingRule = { ...rule, volumeId: null, folder: null };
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
