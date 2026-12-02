// Reads how someone already files their photos from folder names alone, so Lifer can keep filing new
// photos the same way. Real libraries are never mechanically tidy: date formats drift, species
// folders have typos or missing group folders, habits change over the years, and some of it is a
// camera dump. So each folder level is read from its own name and then from its siblings (folders in
// one parent are the same kind of thing), and the layout is whatever most files follow.

import { isLayoutLevel, type LayoutLevel } from "./folderLayout.js";
import { NAMED_LEVELS, birdFamilyByWords, learnNaming, type FolderNaming, type NamedLevel } from "./folderNaming.js";

/** What a catalog name lookup can say a folder name is. */
export type NameKind = "species" | "group" | "order" | "family" | "genus" | "country" | "province";
/** A catalog name with what it stands for: `key` is its own catalog name (a family's or species'
 *  scientific name, a group's class), and a species also says its genus, family, order and group. */
export interface NameHit {
  kind: NameKind;
  key?: string;
  group?: string;
  order?: string;
  family?: string;
  genus?: string;
}
/** The caller passes the catalog and regions lookup; names arrive normalised (see normaliseName). */
export type NameLookup = (normalised: string) => NameKind | NameHit | null;

export type FileKind = "raw" | "edit" | "video";

export interface DetectInput {
  /** Path relative to the chosen folder, "/" separated, file name last. */
  path: string;
  /** The file's modified year, when cheap to read: tells a changed habit apart from a mess. */
  year?: number;
}

/** A level is one of Lifer's folder levels, "dateLabel" (a date plus a place or trip name),
 *  "named" (folders with names that aren't dates or catalog names: places, projects) or "fixed:X". */
export type DetectedLevel = string;

export interface KindLayout {
  kind: FileKind;
  files: number;
  verdict: "organized" | "partly" | "unorganized";
  levels: DetectedLevel[];
  /** One real folder name per level, so dates can be written the same way. */
  levelNames: string[];
  /** A folder all of this kind sits in before the levels, such as "RAW" or "Exports". */
  topFolder: string | null;
  /** A folder after the levels, such as "RAW" inside each species folder. */
  subfolder: string | null;
  /** Share of files that follow the layout, those one level off counting half. */
  coverage: number;
  /** The layout holds from this year on; older files follow another. */
  since: number | null;
  examples: string[];
  notes: string[];
  /** How the person names each taxon level's folders, with the folders that exist. */
  naming?: FolderNaming;
}

type SegType =
  | "year"
  | "month"
  | "day"
  | "date"
  | "dateLabel"
  | "trip"
  | "familyLoose"
  | NameKind
  | "kindRaw"
  | "kindEdit"
  | "kindVideo"
  | "camera"
  | "junk"
  | "named"
  | "unknown"
  | `fixed:${string}`;

const RAW_EXT = /\.(cr2|cr3|crw|nef|nrw|arw|sr2|raf|rw2|orf|ori|pef|srw|x3f|rwl|mrw|erf|3fr|iiq|dng)$/i;
const VIDEO_EXT = /\.(mp4|mov|m4v|avi|mts|m2ts|mkv)$/i;
const EDIT_EXT = /\.(jpe?g|tiff?|psd|psb|heic|heif|png|webp|avif)$/i;
// An edited DNG (Enhanced NR, Photoshop) by its name; its XMP says so too, read later on import.
const EDITED_NAME = /-(enhanced|edit|hdr|pano)(-\d+)?\.dng$/i;

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec";
const MONTH_WORD = `(?:${MONTHS})[a-z]*`;
const Y = "(?:19|20)\\d{2}";
const M = "(?:0?[1-9]|1[0-2])";
const D = "(?:0?[1-9]|[12]\\d|3[01])";
const SEP = "[-_. ]?";
const DATE_SRC = [
  `${Y}${SEP}${M}${SEP}${D}`,
  `${D}${SEP}${M}${SEP}${Y}`,
  `${D}${SEP}${MONTH_WORD}${SEP}${Y}`,
  `${MONTH_WORD}${SEP}${D},?${SEP}${Y}`,
].join("|");
const DATE = new RegExp(`^(?:${DATE_SRC})$`, "i");
const DATE_LABEL = new RegExp(`^(?:${DATE_SRC})[\\s_-]+[\\p{L}].*$|^[\\p{L}].*[\\s_-](?:${DATE_SRC})$`, "iu");
const MONTH = new RegExp(`^(?:${Y}${SEP}${M}|${M}(?:${SEP}${MONTH_WORD})?|${MONTH_WORD}(?:${SEP}${Y})?)$`, "i");
const TRIP = new RegExp(`^(?:${Y}(?:${SEP}${M})?[\\s_-]+[\\p{L}].*|[\\p{L}].*[\\s_-]${Y}(?:${SEP}${M})?)$`, "iu");
// Card folders are upper case ("100CANON"), unlike a numbered folder of the person's ("294_Owls").
const CAMERA = /^(?:[Dd][Cc][Ii][Mm]|\d{3}[A-Z_]{5}|\d{3}_\d{4}|\d{3}(?:gopro|apple|media|GOPRO|APPLE|MEDIA))$/;
const JUNK =
  /^(unsorted|to sort|sort( later)?|new folder|untitled folder|misc|miscellaneous|stuff|temp|tmp|old|backup|import(ed)?|desktop|downloads|dump|card dump|camera roll|everything|random|other|todo|to do|inbox)( ?\(?\d+\)?)?$/i;
const KIND_RAW = /^(raws?|nef|cr[23]|arw|raf|orf|dng|originals?|camera raw)$/i;
const KIND_EDIT =
  /^(jpe?gs?|edit(ed|s)?|exports?|exported|selects?|picks|processed|finals?|adjusted|web|for web|instagram|lightroom exports?|lr exports?|keepers|best|prints?)$/i;
const KIND_VIDEO = /^(videos?|movies?|clips?|footage)$/i;

/** Lowercase, separators to spaces, no numeric prefix ("01 Birds"), no copy suffix, "Eagle, Bald"
 *  reversed. The catalog lookup gets this form. */
export function normaliseName(raw: string): string {
  let s = raw
    .replace(/[_]+|(?<=\p{L})\.(?=\p{L})/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  s = s.replace(/^\d{1,3}[.)\s-]+\s*/, "");
  s = s.replace(/\s*(\(\d+\)|copy)$|\s\d$/, "").trim();
  const comma = /^([^,]+),\s*([^,]+)$/.exec(s);
  if (comma) s = `${comma[2]} ${comma[1]}`;
  return s;
}

/** The parts a folder name may hold a catalog name in: "Bald Eagle - Haliaeetus leucocephalus",
 *  "Bald Eagle (Haliaeetus leucocephalus)". */
function nameParts(raw: string): string[] {
  const whole = normaliseName(raw);
  const parts = raw
    .split(/\s+-\s+|[()[\]]/)
    .map((p) => normaliseName(p))
    .filter(Boolean);
  return [whole, ...parts];
}

interface Classified {
  t: SegType;
  hit?: NameHit;
}

function classifySegment(name: string, lookup: NameLookup): Classified {
  const n = name.trim();
  const t = classifyName(n, lookup);
  if (typeof t !== "string") return { t: t.kind, hit: t };
  if (t !== "unknown") return { t };
  const family = birdFamilyByWords(normaliseName(n));
  // Weaker than a catalog name: its siblings can overrule it (resolveTree).
  return family ? { t: "familyLoose", hit: { kind: "family", key: family, group: "aves" } } : { t };
}

function classifyName(n: string, lookup: NameLookup): SegType | NameHit {
  if (CAMERA.test(n)) return "camera";
  if (JUNK.test(n)) return "junk";
  if (KIND_RAW.test(n)) return "kindRaw";
  if (KIND_EDIT.test(n)) return "kindEdit";
  if (KIND_VIDEO.test(n)) return "kindVideo";
  if (new RegExp(`^${Y}$`).test(n)) return "year";
  if (DATE.test(n)) return "date";
  if (/^\d{1,2}$/.test(n)) return Number(n) <= 12 ? "month" : "day"; // refined by siblings
  if (MONTH.test(n)) return "month";
  for (const p of nameParts(n)) {
    const kind = lookup(p);
    if (kind) return kind;
  }
  if (DATE_LABEL.test(n)) return "dateLabel";
  if (TRIP.test(n)) return "trip";
  return "unknown";
}

const LEVEL_TYPES = new Set<SegType>([
  "year",
  "month",
  "day",
  "date",
  "dateLabel",
  "trip",
  "species",
  "group",
  "order",
  "family",
  "genus",
  "country",
  "province",
  "named",
]);
// Siblings vote only for name-like levels: a typo among species is a species, but a stray "2023"
// among species stays a year.
const VOTABLE = new Set<SegType>([
  "species",
  "group",
  "order",
  "family",
  "genus",
  "country",
  "province",
  "trip",
  "dateLabel",
]);
const YEAR_IN = /(?:^|\D)((?:19|20)\d{2})(?:\D|$)/;

const PLACES = new Set<SegType>(["country", "province"]);
const collides = (own: SegType, top: SegType | null) =>
  (own === "species" && top != null && PLACES.has(top)) || (PLACES.has(own) && top === "species");

/** Folders in one parent are the same kind of thing: unknown names take their siblings' kind, and
 *  "01".."31" under a month are days. Returns the type of every folder path. */
function resolveTree(
  dirs: Map<string, string[]>,
  lookup: NameLookup,
  hits: Map<string, NameHit>,
): Map<string, SegType> {
  const types = new Map<string, SegType>();
  const nameCount = new Map<string, number>();
  for (const children of dirs.values()) for (const c of children) nameCount.set(c, (nameCount.get(c) ?? 0) + 1);
  for (const [parent, children] of dirs) {
    const classified = children.map((c) => classifySegment(c, lookup));
    const own = classified.map((c): SegType => (c.t === "familyLoose" ? "family" : c.t));
    // "2023 Pictures", "2024 Pictures": years written with the same words.
    const label = (c: string) =>
      c
        .replace(YEAR_IN, (m, y: string) => m.replace(y, ""))
        .trim()
        .toLowerCase();
    const trips = children.filter((_, i) => own[i] === "trip");
    const labelledYears = trips.length >= 2 && new Set(trips.map(label)).size === 1;
    const counts = new Map<SegType, number>();
    for (const t of own) if (VOTABLE.has(t)) counts.set(t, (counts.get(t) ?? 0) + 1);
    const [top, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
    const votes = [...counts.values()].reduce((a, b) => a + b, 0);
    const unknown = own.filter((t) => t === "unknown").length;
    const parentType = types.get(parent);
    children.forEach((c, i) => {
      let t: SegType = own[i];
      const key = parent ? `${parent}/${c}` : c;
      if (t === "trip" && labelledYears) t = "year";
      // A family read from loose words among siblings of another kind ("Spotted Sandpipers" among
      // species) is that kind.
      if (classified[i].t === "familyLoose" && top !== "family") t = "unknown";
      // Two-digit folders: days under a month, months under a year.
      if ((t === "month" || t === "day") && /^\d{1,2}$/.test(c)) t = parentType === "month" ? "day" : "month";
      // A name that is both a place and a species ("Victoria", "Jasper") takes its siblings' kind.
      if (collides(t, top) && topCount >= 3 && topCount >= votes * 0.75) t = top!;
      // One species name among several unknown names is a place called like an animal
      // ("Churchill", "Sumatra"), not a species folder.
      if (t === "species" && votes === 1 && unknown >= 3) t = "named";
      if (t === "unknown") {
        if (top && topCount >= Math.max(2, unknown * 0.5)) t = top;
        // The same name under several parents, a lone folder, or the one odd name among
        // siblings of another kind ("Trips" beside year folders): a fixed folder.
        else if ((nameCount.get(c) ?? 0) >= 3 || unknown === 1) t = `fixed:${c}`;
        else t = "named";
      }
      types.set(key, t);
      const hit = classified[i].hit;
      if (hit) hits.set(key, hit);
    });
  }
  // A group holding groups ("Animals" over "Birds") is a fixed folder, not a level of its own.
  for (const [dir, children] of dirs) {
    if (types.get(dir) !== "group") continue;
    const groups = children.filter((c) => types.get(`${dir}/${c}`) === "group").length;
    if (groups * 2 > children.length) types.set(dir, `fixed:${dir.split("/").pop()}`);
  }
  // A name that is a fixed folder in one parent is that folder beside other names too.
  const fixed = new Set([...types.values()].filter((t) => t.startsWith("fixed:")));
  for (const [key, t] of types)
    if (t === "named" && fixed.has(`fixed:${key.split("/").pop()}`)) types.set(key, `fixed:${key.split("/").pop()}`);
  return types;
}

function fileKind(name: string, inEditFolder: boolean): FileKind | null {
  if (RAW_EXT.test(name)) return /\.dng$/i.test(name) && (inEditFolder || EDITED_NAME.test(name)) ? "edit" : "raw";
  if (VIDEO_EXT.test(name)) return "video";
  if (EDIT_EXT.test(name)) return "edit";
  return null;
}

interface FileShape {
  kind: FileKind;
  levels: DetectedLevel[];
  names: string[];
  /** Each level's folder, from the chosen folder. */
  dirs: string[];
  top: string | null;
  sub: string | null;
  messy: boolean;
  year: number | null;
  path: string;
}

function shapeOf(input: DetectInput, types: Map<string, SegType>): FileShape | null {
  const segs = input.path.split("/").filter(Boolean);
  const name = segs.pop();
  if (!name) return null;
  const typed = segs.map((s, i) => ({ s, t: types.get(segs.slice(0, i + 1).join("/")) ?? "unknown" }));
  const kind = fileKind(
    name,
    typed.some((x) => x.t === "kindEdit"),
  );
  if (!kind) return null;
  const levels: DetectedLevel[] = [];
  const names: string[] = [];
  const dirs: string[] = [];
  const level = (t: DetectedLevel, s: string, i: number) => {
    levels.push(t);
    names.push(s);
    dirs.push(segs.slice(0, i + 1).join("/"));
  };
  let top: string | null = null;
  let sub: string | null = null;
  let messy = false;
  typed.forEach(({ s, t }, i) => {
    if (t === "kindRaw" || t === "kindEdit" || t === "kindVideo") {
      if (levels.length === 0 && i < typed.length - 1) top = s;
      else sub = s;
    } else if (t === "camera" || t === "junk") messy = true;
    else if (t.startsWith("fixed:")) {
      if (levels.length === 0 && top == null) level(t, s, i);
      else if (i === typed.length - 1) sub = s;
      else level(t, s, i);
    } else if (LEVEL_TYPES.has(t)) level(t, s, i);
  });
  const yearSeg = segs.find((s) => /^(19|20)\d{2}/.test(s));
  const year = input.year ?? (yearSeg ? Number(yearSeg.slice(0, 4)) : null);
  return { kind, levels, names, dirs, top, sub, messy: messy || levels.length === 0, year, path: input.path };
}

// "2024-05-12" and "2024-05-12 Kruger" are the same habit; a typo'd species is still a species.
const comparable = (levels: DetectedLevel[]) => levels.map((l) => (l === "dateLabel" ? "date" : l)).join("/");

function close(a: string[], b: string[]): boolean {
  if (Math.abs(a.length - b.length) !== 1) return false;
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.some((_, i) => [...long.slice(0, i), ...long.slice(i + 1)].join("/") === short.join("/"));
}

const keyOf = (f: FileShape) => `${f.top ?? ""}|${comparable(f.levels)}|${f.sub ?? ""}`;

function dominant(files: FileShape[]): { key: string; files: FileShape[] } | null {
  const byKey = new Map<string, FileShape[]>();
  for (const f of files) {
    if (f.messy) continue;
    const k = keyOf(f);
    const list = byKey.get(k);
    if (list) list.push(f);
    else byKey.set(k, [f]);
  }
  const best = [...byKey.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  return best ? { key: best[0], files: best[1] } : null;
}

/** Catalog names each folder holds, by level ("family:Anatidae"), counted over its files' species. */
type Votes = Map<string, Map<string, number>>;

function folderVotes(shapes: FileShape[], hits: Map<string, NameHit>): Votes {
  const votes: Votes = new Map();
  for (const f of shapes) {
    const sp = [...f.dirs].reverse().find((d) => hits.get(d)?.kind === "species");
    const hit = sp ? hits.get(sp)! : null;
    if (!hit) continue;
    for (const d of f.dirs) {
      if (d === sp) break;
      const v = votes.get(d) ?? new Map<string, number>();
      for (const l of ["group", "order", "family", "genus"] as const)
        if (hit[l]) v.set(`${l}:${hit[l]}`, (v.get(`${l}:${hit[l]}`) ?? 0) + 1);
      votes.set(d, v);
    }
  }
  return votes;
}

/** The catalog name a folder at `level` stands for: what most of its species say (a family
 *  folder with a misspelled name still holds that family's species), else its own name's. */
function folderKey(dir: string, level: NamedLevel, hits: Map<string, NameHit>, votes: Votes): string | null {
  const counts = [...(votes.get(dir) ?? [])].filter(([k]) => k.startsWith(`${level}:`)).sort((a, b) => b[1] - a[1]);
  const total = counts.reduce((a, [, n]) => a + n, 0);
  if (counts.length > 0 && counts[0][1] * 2 >= total) return counts[0][0].slice(level.length + 1);
  const hit = hits.get(dir);
  if (!hit || hit.kind !== level) return null;
  return hit.key ?? (level === "species" || level === "genus" ? normaliseName(dir.split("/").pop()!) : null);
}

function namingFor(
  levels: DetectedLevel[],
  files: FileShape[],
  hits: Map<string, NameHit>,
  votes: Votes,
): FolderNaming {
  const naming: FolderNaming = {};
  const prefix = (f: FileShape, i: number) => comparable(f.levels.slice(0, i + 1));
  levels.forEach((l, i) => {
    if (!(NAMED_LEVELS as readonly string[]).includes(l)) return;
    const level = l as NamedLevel;
    const want = comparable(levels.slice(0, i + 1));
    const folders: Record<string, string> = {};
    for (const f of files) {
      if (f.messy || prefix(f, i) !== want) continue;
      const key = folderKey(f.dirs[i], level, hits, votes);
      // The first folder for a name wins; a second spelling of it is left as it is.
      if (key && !(key in folders)) folders[key] = f.names[i];
    }
    if (Object.keys(folders).length > 0) naming[level] = learnNaming(level, folders);
  });
  return naming;
}

function layoutFor(
  kind: FileKind,
  all: FileShape[],
  hits: Map<string, NameHit> = new Map(),
  votes: Votes = new Map(),
): KindLayout | null {
  if (all.length === 0) return null;
  let files = all;
  let since: number | null = null;
  // A changed habit: the newest years' layout, when older years clearly followed another.
  const years = [...new Set(all.map((f) => f.year).filter((y): y is number => y != null))].sort((a, b) => a - b);
  if (years.length >= 2) {
    const newest = dominant(all.filter((f) => f.year === years[years.length - 1]));
    if (newest) {
      let from = years[years.length - 1];
      for (let i = years.length - 2; i >= 0; i--) {
        const d = dominant(all.filter((f) => f.year === years[i]));
        if (!d || d.key !== newest.key) break;
        from = years[i];
      }
      const older = all.filter((f) => f.year != null && f.year < from);
      const olderDom = dominant(older);
      // Only a clean break counts: the new habit has to be rare before it started.
      const newInOlder = older.filter((f) => keyOf(f) === newest.key).length;
      if (
        older.length >= all.length * 0.15 &&
        olderDom &&
        olderDom.key !== newest.key &&
        newInOlder < older.length * 0.2
      ) {
        since = from;
        files = all.filter((f) => f.year == null || f.year >= from);
      }
    }
  }
  const dom = dominant(files);
  const notes: string[] = [];
  const messy = files.filter((f) => f.messy).length;
  if (!dom) {
    return {
      kind,
      files: all.length,
      verdict: "unorganized",
      levels: [],
      levelNames: [],
      topFolder: null,
      subfolder: null,
      coverage: 0,
      since: null,
      examples: all.slice(0, 2).map((f) => f.path),
      notes: [],
    };
  }
  const sample = dom.files[0];
  const domLevels = comparable(sample.levels).split("/").filter(Boolean);
  const exact = dom.files.length;
  const inDom = new Set(dom.files);
  const near = files.filter((f) => {
    if (f.messy || inDom.has(f)) return false;
    const l = comparable(f.levels).split("/").filter(Boolean);
    return l.join("/") === domLevels.join("/") || close(l, domLevels);
  }).length;
  // One folder off still follows the habit, but only half as well.
  const coverage = (exact + near / 2) / files.length;
  const levels = sample.levels.map((l, i) => {
    if (l === "dateLabel") return "date";
    // One name everywhere is a fixed folder ("Animals" beside "Landscapes"), not a place.
    if (l === "named" && dom.files.length >= 3 && new Set(dom.files.map((f) => f.names[i])).size === 1)
      return `fixed:${sample.names[i]}`;
    return l;
  });
  if (dom.files.some((f) => f.levels.includes("dateLabel")))
    notes.push("Some date folders also carry a place or trip name.");
  if (near > 0) notes.push(`${near} files sit one folder off the usual layout.`);
  if (messy > 0) notes.push(`${messy} files are in camera, unsorted or loose folders.`);
  const verdict = coverage >= 0.6 ? "organized" : coverage >= 0.3 ? "partly" : "unorganized";
  return {
    kind,
    files: all.length,
    verdict,
    levels: verdict === "unorganized" ? [] : levels,
    levelNames: verdict === "unorganized" ? [] : sample.names,
    topFolder: sample.top,
    subfolder: sample.sub,
    coverage: Math.round(coverage * 100) / 100,
    since,
    examples: dom.files.slice(0, 2).map((f) => f.path),
    notes,
    ...(verdict === "unorganized" ? {} : { naming: namingFor(sample.levels, files, hits, votes) }),
  };
}

/** The layout each kind of file follows under one chosen folder. Only names are read. */
export function detectFolderLayout(inputs: DetectInput[], lookup: NameLookup): KindLayout[] {
  const sets = new Map<string, Set<string>>();
  for (const { path } of inputs) {
    const segs = path.split("/").filter(Boolean);
    segs.pop();
    for (let i = 0; i < segs.length; i++) {
      const parent = segs.slice(0, i).join("/");
      const set = sets.get(parent) ?? new Set<string>();
      set.add(segs[i]);
      sets.set(parent, set);
    }
  }
  const dirs = new Map([...sets].map(([k, v]) => [k, [...v]]));
  // Parents before children, so a day can see its month.
  const ordered = new Map([...dirs.entries()].sort((a, b) => a[0].split("/").length - b[0].split("/").length));
  const hits = new Map<string, NameHit>();
  const types = resolveTree(ordered, lookup, hits);
  const shapes = inputs.map((i) => shapeOf(i, types)).filter((s): s is FileShape => s != null);
  const votes = folderVotes(shapes, hits);
  return (["raw", "edit", "video"] as const)
    .map((k) =>
      layoutFor(
        k,
        shapes.filter((s) => s.kind === k),
        hits,
        votes,
      ),
    )
    .filter((l): l is KindLayout => l != null);
}

const MONTH_WORD_RE = new RegExp(`^${MONTH_WORD}$`, "i");

/** The way a date folder is written ("20240512" is YYYYMMDD), or null when it can't be expressed. */
export function datePatternOf(name: string): string | null {
  const parts = name.trim().match(/\d+|\p{L}+|[^\d\p{L}]+/gu) ?? [];
  const out: string[] = [];
  const numbers: number[] = [];
  let yearAt = -1;
  for (const p of parts) {
    if (/^\d{8}$/.test(p)) {
      out.push(Number(p.slice(0, 4)) > 1900 ? "YYYYMMDD" : "DDMMYYYY");
      yearAt = 0;
    } else if (/^(19|20)\d{2}$/.test(p)) {
      yearAt = numbers.length;
      out.push("YYYY");
    } else if (/^\d{1,2}$/.test(p)) {
      numbers.push(Number(p));
      out.push(`#${numbers.length - 1}`);
    } else if (MONTH_WORD_RE.test(p)) out.push(p.length > 3 ? "MMMM" : "MMM");
    else if (/^[-_. ]+$/.test(p)) out.push(p);
    else return null;
  }
  const hasWord = out.some((o) => o.startsWith("MMM"));
  // Numbers: day after a month word; otherwise month then day after a leading year, and day then
  // month before a trailing one unless the first can't be a month.
  if (numbers.length > 2) return null;
  const roles =
    numbers.length === 1 ? [hasWord ? "DD" : "MM"] : yearAt === 0 || numbers[1] > 12 ? ["MM", "DD"] : ["DD", "MM"];
  const pattern = out.map((o) => (o.startsWith("#") ? roles[Number(o.slice(1))] : o)).join("");
  return /YYYY|MM|DD/.test(pattern) ? pattern : null;
}

function dateLevel(type: string, name: string): LayoutLevel {
  if (type === "dateLabel" || type === "trip") {
    const m = /^([\d\s_.-]+?)[\s_-]+[\p{L}]|[\p{L}].*?[\s_-]([\d\s_.-]+)$/u.exec(name);
    const pattern = datePatternOf((m?.[1] ?? m?.[2] ?? "").trim());
    return `dateLabel:${pattern ?? (type === "trip" ? "YYYY" : "YYYY-MM-DD")}`;
  }
  const pattern = datePatternOf(name);
  if (type === "day") return `date:${pattern === "MM" ? "DD" : (pattern ?? "DD")}`;
  if (type === "month") {
    if (!pattern || pattern === "YYYY-MM") return "month";
    return `date:${pattern === "DD" ? "MM" : pattern}`;
  }
  // Date folders that also carry a place or trip name were folded into "date".
  if (!pattern && DATE_LABEL.test(name)) return dateLevel("dateLabel", name);
  return !pattern || pattern === "YYYY-MM-DD" ? "date" : `date:${pattern}`;
}

/** The filing rule that keeps filing new files the way this kind already is: the same folder
 *  levels, dates written the same way, and the same top and last folders. Names Lifer can't look
 *  up (places, projects) become the place level. */
export function ruleLayoutFrom(d: KindLayout): {
  layout: LayoutLevel[];
  topFolder: string | null;
  naming?: FolderNaming;
} {
  const layout = d.levels.map((level, i): LayoutLevel => {
    const name = d.levelNames[i] ?? "";
    // "2024 Pictures": the year with the person's words.
    if (level === "year") return /^\d{4}$/.test(name) ? "year" : yearWithWords(name);
    if (["month", "day", "date", "dateLabel", "trip"].includes(level)) return dateLevel(level, name);
    if (level === "named") return "place";
    return level as LayoutLevel;
  });
  if (d.subfolder) layout.push(`fixed:${d.subfolder}`);
  const naming = Object.keys(d.naming ?? {}).length > 0 ? d.naming : undefined;
  return { layout, topFolder: d.topFolder, ...(naming ? { naming } : {}) };
}

function yearWithWords(name: string): LayoutLevel {
  const level = `date:${name.trim().replace(YEAR_IN, (m, y: string) => m.replace(y, "YYYY"))}`;
  return isLayoutLevel(level) ? (level as LayoutLevel) : "year";
}
