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
  name: string;
  /** Collection sets it sits in, outermost first. */
  path: string[];
  /** Lifer captures in it (hand-picked collections). */
  captureIds: string[];
  /** Photos in the collection that aren't in Lifer. */
  missing: number;
  /** A smart collection's rules as Lifer filters; captureIds is empty for these. */
  rules: import("./smartRules.js").MappedRules | null;
}

export interface Unmapped {
  kind: "smartCollection" | "collection" | "publishService" | "other";
  name: string;
  reason: string;
}

export interface ChangeSet {
  photos: PhotoChange[];
  albums: AlbumChange[];
  unmapped: Unmapped[];
  /** Lightroom photos whose files aren't in Lifer, for in-place import. */
  notInLifer: string[];
  /** The folders to import them from: a chosen folder that holds them, else each one's own. */
  addFolders: string[];
  /** Lightroom photos a folder import left out because they show no wildlife. */
  noWildlife: number;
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
