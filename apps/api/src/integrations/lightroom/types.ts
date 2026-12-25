export type LightroomFlag = "pick" | "reject";

/** One photo's Lightroom values beside what Lifer holds now, so a preview can show conflicts. */
export interface PhotoChange {
  /** Lifer's capture, or null when the file isn't in Lifer. */
  captureId: string | null;
  /** The file as Lightroom knows it. */
  path: string;
  /** 1 to 5; null when Lightroom has no rating. */
  rating: number | null;
  flag: LightroomFlag | null;
  /** Lightroom's colour label name ("Red"), or null. */
  label: string | null;
  /** Keyword names and, per keyword, its path through the hierarchy ("Birds > Herons > Great Blue"). */
  keywords: string[];
  keywordPaths: string[];
  caption: string | null;
  lat: number | null;
  lon: number | null;
  /** Taken time as Lightroom stores it (local, no zone), ISO text. */
  takenAt: string | null;
  /** On a Sports photo only: its confirmed named faces and People keywords, as players. The box is
   *  top-left and size as fractions of the upright photo; null for a People keyword with no face. */
  faces?: { name: string; region: { x: number; y: number; w: number; h: number } | null }[];
  /** Lightroom's own ids for the photo and its keywords (same order as keywords), and the path the
   *  catalogue has (before any found folder), for sync links. Absent in hand-built change sets. */
  lightroom?: { imageUuid: string; catalogPath: string; touchedAt: string | null; keywordUuids: string[] };
  /** What Lifer has for the same photo; null when the photo isn't there. */
  current: null | {
    rating: number | null;
    flag: LightroomFlag | null;
    lat: number | null;
    lon: number | null;
    tags: string[];
  };
}

export interface AlbumChange {
  /** The collection's id in the catalogue. */
  lrId: number;
  /** The album an earlier import made of it, while Lifer still has it; null when there's none. */
  albumId: string | null;
  name: string;
  /** Collection sets it sits in, outermost first. */
  path: string[];
  /** Lifer captures in it (hand-picked collections). */
  captureIds: string[];
  /** Photos in the collection that aren't in Lifer. */
  missing: number;
  /** With albumId: its captureIds not in that album yet. */
  toAdd?: number;
  /** A smart collection's rules as Lifer filters; captureIds is empty for these. */
  rules: import("./smartRules.js").MappedRules | null;
}

export interface Unmapped {
  kind: "smartCollection" | "collection" | "publishService" | "other";
  name: string;
  reason: string;
}

/** How a Lightroom photo Lifer already has is held: "same" is the very file; "copy" is Lifer's own
 *  file with the same content; "offline" can't be checked while Lightroom's drive is away; "unsure"
 *  matched by name and time only; "double" is in Lifer twice; "kept" means the user keeps Lifer's
 *  copy. "pending" is a copy not checked yet. */
export type InBothKind = "same" | "copy" | "offline" | "unsure" | "double" | "kept" | "pending";

export interface InBothFile {
  captureId: string;
  originalId: string;
  photoId: string | null;
  /** Lifer's file. */
  path: string;
}

export interface InBoth extends InBothFile {
  kind: InBothKind;
  /** Lightroom's file where it is now, a found folder applied. */
  lrPath: string;
  /** The file as the catalogue has it, which the user's answers are kept by. */
  catalogPath: string;
  /** Lifer wrote its file (store mode), so it can go once Lightroom's file is used. */
  managed: boolean;
  /** "double": Lifer's other captures of the same file, merged into this one. */
  others: InBothFile[];
  /** Lightroom's id for the photo. */
  imageUuid?: string;
  /** "pending": Lifer's hashes of its file, to compare Lightroom's with. */
  check?: { quickHash: string | null; contentHash: string };
}

export interface ChangeSet {
  /** The catalogue's own id (Adobe_DBID), which sync links are kept by; null when it has none. */
  catalogUuid?: string | null;
  photos: PhotoChange[];
  /** Every photo in scope Lifer already has, and how. */
  inBoth: InBoth[];
  albums: AlbumChange[];
  unmapped: Unmapped[];
  /** Lightroom photos whose files aren't in Lifer, for in-place import. */
  notInLifer: string[];
  /** The folders to import them from: a chosen folder that holds them, else each one's own. */
  addFolders: string[];
  /** In a scoped read, each of addFolders' photos to import; null imports the folders whole. */
  addFiles: Record<string, string[]> | null;
  /** Lightroom photos a folder import left out because they show no wildlife. */
  noWildlife: number;
  /** Lightroom photos a folder import couldn't name, waiting on the Review page for a species. */
  needSpecies: number;
  /** The folders holding them, to import them from with a species picked for each. */
  needSpeciesFolders: string[];
  /** Photos in the catalogue (or its scope), virtual copies left out. */
  total: number;
}

/** Which photos a read covers: those in any chosen folder or collection. Nothing chosen is the whole catalogue. */
export interface Scope {
  /** Lightroom's own folder paths ("/photos/2024/Animals/"). */
  folders: string[];
  /** A chosen folder brings its subfolders too. */
  subfolders: boolean;
  /** Collection and collection set ids; a set brings every collection in it. */
  collections: number[];
}

export interface CatalogTree {
  /** Root folders have no parent. Count is the folder's own photos; total adds its subfolders'. */
  folders: { path: string; parent: string | null; name: string; count: number; total: number }[];
  /** Hand-picked collections and the sets holding them, with photos counted once. */
  collections: { id: number; parent: number | null; name: string; set: boolean; count: number }[];
  /** Smart collections keep rules, not photos, in the catalogue, so they can't scope a read. */
  smartCollections: number;
}
