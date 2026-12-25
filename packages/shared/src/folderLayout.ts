import type { FolderNaming } from "./folderNaming.js";
import { MONTH_NAMES, isNamePattern } from "./folderPattern.js";
import type { Mode } from "./modes.js";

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
 *  and may carry the person's own words ("YYYY Pictures"). "name:<pattern>" builds the name from
 *  tokens and words (folderPattern.ts). */
export type LayoutLevel = FolderLevel | `fixed:${string}` | `date:${string}` | `dateLabel:${string}` | `name:${string}`;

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
  if (level.startsWith("name:")) return isNamePattern(level.slice(5));
  const m = /^(date|dateLabel):(.{1,60})$/.exec(level);
  return !!m && DATE_PATTERN.test(m[2]) && /YYYY|MM|DD/.test(m[2]);
}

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
  /** Levels per kind of photo: in an event, on a trip, or anything else. A kind with no branch
   *  files by "other", then by layout. */
  branches?: { when: "event" | "trip" | "other"; levels: string[] }[];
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

const TAXON_LEVELS: ReadonlySet<FolderLevel> = new Set([
  "wildlifeYear",
  "group",
  "order",
  "family",
  "genus",
  "species",
]);

/** The plain levels a mode's rules may use: taxon levels are Wildlife's alone. */
export function levelsAllowedFor(mode: Mode): readonly FolderLevel[] {
  return mode === "wildlife" ? FOLDER_LEVELS : FOLDER_LEVELS.filter((l) => !TAXON_LEVELS.has(l));
}

const generalRule = (layout: string[], branches?: FilingRule["branches"]): FilingRules => ({
  edit: { ...DEFAULT_FILING_RULES.edit, layout, ...(branches ? { branches } : {}) },
});
const byYearOther = ["fixed:By year", "name:{year} Miscellaneous", "name:{month short} {year}"];
const vehiclesByDate = ["fixed:Vehicles", "name:{year}", "name:{date} {trip or place}"];
const sportsByEvent = ["fixed:Sports", "name:{season}", "name:{date} {event}"];

/** Ready-made rules per mode, the first used until the user picks. Wildlife's are
 *  FOLDER_LAYOUT_PRESETS. */
export const MODE_FILING_PRESETS: Partial<Record<Mode, { id: string; rules: FilingRules }[]>> = {
  general: [
    { id: "yearAndDate", rules: generalRule(["fixed:General", "name:{year}", "name:{date} {trip or place}"]) },
    { id: "date", rules: generalRule(["name:{year}", "name:{date}"]) },
    {
      id: "eventsAndTrips",
      rules: generalRule(byYearOther, [
        { when: "event", levels: ["fixed:Events", "name:{event} {year}"] },
        { when: "trip", levels: ["fixed:Trips", "name:{trip} {year}"] },
        { when: "other", levels: byYearOther },
      ]),
    },
  ],
  vehicles: [
    { id: "yearAndDate", rules: generalRule(vehiclesByDate) },
    { id: "makeAndModel", rules: generalRule(["fixed:Vehicles", "name:{kind}", "name:{make}", "name:{model}"]) },
    {
      id: "identity",
      rules: generalRule(["fixed:Vehicles", "name:{kind}", "name:{registration}{fleet number}{vessel name}"]),
    },
    {
      id: "eventAndCar",
      rules: generalRule(vehiclesByDate, [
        { when: "event", levels: ["fixed:Vehicles", "name:{year}", "name:{event} {year}", "name:Car {car number}"] },
        { when: "other", levels: vehiclesByDate },
      ]),
    },
  ],
  sports: [
    {
      id: "seasonAndEvent",
      rules: generalRule(sportsByEvent, [
        { when: "event", levels: sportsByEvent },
        // A photo in no event yet.
        { when: "other", levels: ["fixed:Sports", "name:{season?}", "name:{date}"] },
      ]),
    },
  ],
};
