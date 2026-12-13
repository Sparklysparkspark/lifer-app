import type { FolderNaming } from "./folderNaming.js";

// The library's folder layout (users.folder_layout): an ordered list of levels, outermost first.
// A level is a folder only when the photo has a value for it; the RAW/Adjusted/Video/Audio folder
// always comes last.
export const FOLDER_LEVELS = [
  // "Wildlife 2024": the by-year layout's own folder name, kept so its paths stay put.
  "wildlifeYear",
  "year",
  "month",
  "date",
  "trip",
  "country",
  "province",
  "place",
  "group",
  "order",
  "family",
  "genus",
  "species",
] as const;
export type FolderLevel = (typeof FOLDER_LEVELS)[number];

export const FOLDER_LAYOUT_PRESETS = {
  species: ["group", "species"],
  taxonomy: ["group", "order", "family", "species"],
  year: ["wildlifeYear", "group", "species"],
  date: ["year", "date"],
  trip: ["trip", "group", "species"],
  location: ["country", "province", "place", "group", "species"],
} as const satisfies Record<string, readonly FolderLevel[]>;
export type FolderLayoutPreset = keyof typeof FOLDER_LAYOUT_PRESETS;

export const DEFAULT_FOLDER_LAYOUT: readonly FolderLevel[] = FOLDER_LAYOUT_PRESETS.species;

/** Levels that come from where a photo was taken or which trip it's in: never added under a
 *  trip's own destination folder, which already says that. */
export const PLACE_FOLDER_LEVELS: ReadonlySet<FolderLevel> = new Set(["trip", "country", "province", "place"]);

/** The preset this layout is, or "custom". */
export function folderLayoutPreset(layout: readonly string[]): FolderLayoutPreset | "custom" {
  const key = layout.join("/");
  const hit = Object.entries(FOLDER_LAYOUT_PRESETS).find(([, levels]) => levels.join("/") === key);
  return hit ? (hit[0] as FolderLayoutPreset) : "custom";
}

/** A level in a filing rule: one of FOLDER_LEVELS, "fixed:<name>" (the same folder every time),
 *  "date:<pattern>" (the capture date written the user's way) or "dateLabel:<pattern>" (that date,
 *  then the trip or place name). Patterns use YYYY, MM, DD, MMM and MMMM between - _ . or spaces,
 *  and may carry the person's own words ("YYYY Pictures"). */
export type LayoutLevel = FolderLevel | `fixed:${string}` | `date:${string}` | `dateLabel:${string}`;

// shortcut: words are written as they are, so one spelled with a capital YYYY, MM or DD in it would
// be read as a date part; add quoting if that ever turns up.
// Letters and separators: the date parts are letters too, and listing them as alternatives made
// the regex backtrack exponentially.
const DATE_PATTERN = /^[-_. \p{L}]+$/u;
const KNOWN_LEVELS = new Set<string>(FOLDER_LEVELS);

export function isLayoutLevel(level: string): level is LayoutLevel {
  if (KNOWN_LEVELS.has(level)) return true;
  if (level.startsWith("fixed:")) {
    const name = level.slice(6);
    return name.trim().length > 0 && name.length <= 120 && !/[/\\]|^\.\.?$/.test(name);
  }
  const m = /^(date|dateLabel):(.{1,60})$/.exec(level);
  return !!m && DATE_PATTERN.test(m[2]) && /YYYY|MM|DD/.test(m[2]);
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** A "YYYY-MM-DD" day written in `pattern`'s format. */
export function formatDatePattern(pattern: string, day: string): string {
  const [y, m, d] = day.split("-");
  const month = MONTH_NAMES[Number(m) - 1] ?? m;
  return pattern.replace(/YYYY|MMMM|MMM|MM|DD/g, (t) =>
    t === "YYYY" ? y : t === "MMMM" ? month : t === "MMM" ? month.slice(0, 3) : t === "MM" ? m : d,
  );
}

/** The kinds of file that each get their own filing rule. */
export const FILING_KINDS = ["edit", "raw", "cameraJpeg", "video", "audio"] as const;
export type FilingKind = (typeof FILING_KINDS)[number];

export interface FilingRule {
  /** Folder levels (LayoutLevel), outermost first. */
  layout: string[];
  /** A folder the tree starts in, such as "RAW". */
  topFolder: string | null;
  /** Ends in Lifer's RAW, Adjusted, Video or Audio folder. */
  subfolder: boolean;
  /** The drives or library roots it's filed on, in the order they fill; empty for the library or a
   *  folder on this computer. */
  volumeIds: string[];
  /** With two or more drives: fill one, then the next, or copy each file to every drive. */
  multiDrive: MultiDriveMode;
  /** "Fill one, then the next" moves on when a drive has less than this many GB free. */
  keepFreeGb: number;
  /** Where the tree starts: relative to each drive (volumeIds set) or an absolute folder; null for
   *  the library, or each drive's "Lifer Originals" folder. */
  folder: string | null;
  /** How taxon folders are named, per level; a level left out is named Lifer's way. */
  naming?: FolderNaming;
}

export type MultiDriveMode = "fill" | "mirror";
export const DEFAULT_KEEP_FREE_GB = 20;

/** The edits rule plus any kind with its own; a kind left out is filed like edits. */
export type FilingRules = { edit: FilingRule } & { [K in Exclude<FilingKind, "edit">]?: FilingRule };

export const DEFAULT_FILING_RULES: FilingRules = {
  edit: {
    layout: [...DEFAULT_FOLDER_LAYOUT],
    topFolder: null,
    subfolder: true,
    volumeIds: [],
    multiDrive: "fill",
    keepFreeGb: DEFAULT_KEEP_FREE_GB,
    folder: null,
  },
};

export function filingRuleFor(rules: FilingRules, kind: FilingKind): FilingRule {
  return rules[kind] ?? rules.edit;
}

export function isFolderLevel(level: string): level is FolderLevel {
  return KNOWN_LEVELS.has(level);
}
