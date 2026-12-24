// "Match a folder I already have": reads the folder names (never files) under a folder the user
// picked and proposes the layout they already keep, one branch per top folder, for them to confirm.
import { opendir } from "node:fs/promises";
import path from "node:path";
import { MONTH_NAMES, renderFolderName, type TripKind } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";

export interface FolderNode {
  name: string;
  /** Subfolders read, a sample when there were more than MAX_SAMPLE. */
  children: FolderNode[];
  /** Subfolders seen. */
  total: number;
}

const MAX_DEPTH = 4;
// Entries read per folder, files included, so a folder of 100,000 photos is cut short.
const MAX_ENTRIES = 20_000;
const MAX_SAMPLE = 2_000;
const MAX_FOLDERS = 50_000;
const READ_TIMEOUT_MS = 15_000;
const WALK_TIMEOUT_MS = 120_000;
// Hidden, NAS and system folders.
const SKIP = /^[.@#$~]|^(System Volume Information|lost\+found)$/i;

export class SlowFolderError extends Error {
  constructor() {
    super("Lifer couldn't read that folder in time. Check that its drive is connected.");
  }
}

// A hung network share never settles; the walk gives up instead of waiting forever.
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SlowFolderError()), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function listFolders(dir: string, deadline: number): Promise<{ names: string[]; total: number }> {
  const ms = () => Math.max(1, Math.min(READ_TIMEOUT_MS, deadline - Date.now()));
  const handle = await withTimeout(opendir(dir, { bufferSize: 256 }), ms());
  const names: string[] = [];
  try {
    for (let i = 0; i < MAX_ENTRIES; i++) {
      const entry = await withTimeout(handle.read(), ms());
      if (!entry) break;
      if (entry.isDirectory() && !SKIP.test(entry.name)) names.push(entry.name);
    }
  } finally {
    try {
      void handle.close().catch(() => {});
    } catch {
      // A read still pending on a hung share; the handle is dropped with it.
    }
  }
  names.sort();
  const total = names.length;
  if (total <= MAX_SAMPLE) return { names, total };
  return { names: Array.from({ length: MAX_SAMPLE }, (_, i) => names[Math.floor((i * total) / MAX_SAMPLE)]), total };
}

/** Folder names under `root`, four levels deep, sampled and time-limited. */
export async function readFolderTree(root: string): Promise<{ tree: FolderNode; sampled: boolean }> {
  const deadline = Date.now() + WALK_TIMEOUT_MS;
  let budget = MAX_FOLDERS;
  let sampled = false;
  const visit = async (dir: string, name: string, depth: number): Promise<FolderNode> => {
    const node: FolderNode = { name, children: [], total: 0 };
    if (depth >= MAX_DEPTH) return node;
    if (budget <= 0) {
      sampled = true;
      return node;
    }
    if (Date.now() > deadline) throw new SlowFolderError();
    const { names, total } = await listFolders(dir, deadline);
    node.total = total;
    if (names.length < total) sampled = true;
    budget -= names.length;
    for (const n of names) node.children.push(await visit(path.join(dir, n), n, depth + 1));
    return node;
  };
  return { tree: await visit(root, path.basename(root), 0), sampled };
}

// ---- Reading one folder name ----

export type Template =
  "{date}" | "{date} {words}" | "{month short} {year}" | "{year}" | "{year} {words}" | "{words} {year}";
type MonthForm = "short" | "name";
interface NameFit {
  year: number;
  words?: string;
  month?: MonthForm;
}

const YEAR = "(1[89]\\d\\d|20\\d\\d)";
const SEP = "[\\s_,.\\-]+";
const LETTER = /\p{L}/u;

function monthForm(word: string): MonthForm | null {
  const w = word.replace(/\.$/, "").toLowerCase();
  if (MONTH_NAMES.some((m) => m.toLowerCase() === w)) return "name";
  if (w.length >= 3 && MONTH_NAMES.some((m) => m.toLowerCase().startsWith(w))) return "short";
  return null;
}

const trimWords = (s: string) => s.replace(/^[\s_,.-]+|[\s_,.-]+$/g, "");

// Most specific first: when two fit as many siblings, the earlier wins ("Apr 2001" is a month).
const MATCHERS: [Template, (n: string) => NameFit | null][] = [
  [
    "{date}",
    (n) => {
      const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(n);
      return m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31 ? { year: +m[1] } : null;
    },
  ],
  [
    "{date} {words}",
    (n) => {
      const m = new RegExp(`^${YEAR}-(\\d\\d)-(\\d\\d)${SEP}(.+)$`, "u").exec(n);
      return m && +m[2] >= 1 && +m[2] <= 12 && LETTER.test(m[4]) ? { year: +m[1], words: trimWords(m[4]) } : null;
    },
  ],
  [
    "{month short} {year}",
    (n) => {
      const m = new RegExp(`^(\\p{L}+\\.?)${SEP}${YEAR}$`, "u").exec(n);
      const form = m && monthForm(m[1]);
      return form ? { year: +m[2], month: form } : null;
    },
  ],
  ["{year}", (n) => (new RegExp(`^${YEAR}$`).test(n) ? { year: +n } : null)],
  [
    "{year} {words}",
    (n) => {
      const m = new RegExp(`^${YEAR}${SEP}(.+)$`, "u").exec(n);
      return m && LETTER.test(m[2]) ? { year: +m[1], words: trimWords(m[2]) } : null;
    },
  ],
  [
    "{words} {year}",
    (n) => {
      const m = new RegExp(`^(.+?)${SEP}${YEAR}$`, "u").exec(n);
      return m && LETTER.test(m[1]) ? { year: +m[2], words: trimWords(m[1]) } : null;
    },
  ],
];

/** Folders filing never follows into: an archive, an "other" pile. */
const LEAVE_ALONE = /^(archives?|other|others|old|backups?|unsorted|misc|temp)$/i;

export interface LevelFit {
  /** The form most siblings take, such as "{words} {year}". */
  template: Template;
  /** The pattern-language form: "{words}" until the branch's kind is known, or the words when
   *  every sibling shares them ("{year} Miscellaneous"). */
  pattern: string;
  fit: number;
  total: number;
  confidence: number;
  /** Folders that don't take the form, from the picked folder, listed so the user sees them. */
  misfits: string[];
}

const escapeWords = (s: string) => s.replace(/[{}]/g, "$&$&");
const MAX_LISTED = 200;

/** The template most of `names` fit, or null when none fits any. */
export function bestLevel(names: string[]): (LevelFit & { fitting: Set<string>; fits: Map<string, NameFit> }) | null {
  let best: { template: Template; fits: Map<string, NameFit> } | null = null;
  for (const [template, match] of MATCHERS) {
    const fits = new Map<string, NameFit>();
    for (const n of names) {
      const f = match(n.normalize("NFC").trim());
      if (f) fits.set(n, f);
    }
    if (fits.size > (best?.fits.size ?? 0)) best = { template, fits };
  }
  if (!best) return null;
  const { template, fits } = best;
  const values = [...fits.values()];
  let pattern: string = template;
  if (template.includes("{words}")) {
    const all = new Set(values.map((v) => v.words!.toLowerCase()));
    if (all.size === 1 && values.length > 1) pattern = template.replace("{words}", escapeWords(values[0].words!));
  } else if (template === "{month short} {year}") {
    const full = values.filter((v) => v.month === "name").length;
    if (full > values.length / 2) pattern = "{month name} {year}";
  }
  return {
    template,
    pattern,
    fit: fits.size,
    total: names.length,
    confidence: names.length ? fits.size / names.length : 0,
    misfits: names.filter((n) => !fits.has(n)),
    fitting: new Set(fits.keys()),
    fits,
  };
}

// ---- Branches ----

export type BranchKind = TripKind | "date";

export interface NamedFolder {
  /** Path from the picked folder, "/" separated. */
  path: string;
  name: string;
  kind: TripKind;
  year: number | null;
}

export interface Branch {
  /** The top folder, or null when the picked folder itself holds the pattern. */
  category: string | null;
  kind: BranchKind;
  levels: LevelFit[];
  /** The levels filing writes, for `kind`. */
  ruleLevels: string[];
  /** Three paths a new photo would get, from the picked folder. */
  examples: string[];
  /** Folders of the first level, for trips and events: what "Make these folders trips and events"
   *  creates. Empty for a by-date branch. */
  named: NamedFolder[];
}

export interface Proposal {
  found: boolean;
  branches: Branch[];
  /** Folders filing won't follow into, from the picked folder. */
  leftAlone: string[];
  /** Folders seen at each depth below the picked folder: what Lifer saw. */
  foldersPerLevel: number[];
  sampled: boolean;
}

const FIT_SHARE = 0.7;
const MIN_REPEATS = 3;

const EVENT_CATEGORY = /\b(events?|parties|party|celebrations?|occasions?)\b/i;
const TRIP_CATEGORY = /\b(trips?|travels?|travel|vacations?|holidays|journeys?|adventures?)\b/i;
const EVENT_WORDS =
  /\b(birthday|bday|christmas|xmas|wedding|reunion|graduation|grad|thanksgiving|easter|halloween|anniversary|party|recital|concert|play|shower|baptism|christening|funeral|prom|eve|ceremony|game|holiday)\b/i;

/** Lowercased names that are a place: before " - " or ",", or the whole name. */
export function placeHeads(words: string): string[] {
  const whole = words.toLowerCase().normalize("NFC").trim();
  const head = whole.split(/\s+-\s+|,|:|\s&\s/)[0].trim();
  return [...new Set([whole, head])].filter(Boolean);
}

export type PlaceLookup = (heads: string[]) => Promise<Set<string>>;

/** Countries and provinces Lifer knows, and big towns from the offline town list. Never the network. */
export const lookupPlaces: PlaceLookup = async (heads) => {
  if (heads.length === 0) return new Set();
  const { rows } = await pool.query<{ n: string }>(
    `SELECT n FROM unnest($1::text[]) n
      WHERE n IN (SELECT lower(name) FROM regions UNION SELECT lower(a) FROM regions, unnest(aliases) a)
         OR n IN (SELECT lower(name) FROM gazetteer_places WHERE population >= 100000
                  UNION SELECT lower(ascii_name) FROM gazetteer_places WHERE population >= 100000)`,
    [heads],
  );
  return new Set(rows.map((r) => r.n));
};

/** A branch's levels for `kind`: the category word, then each level's pattern, with the free words
 *  filled by the event, the trip, or the trip or place. */
export function ruleLevelsFor(branch: Pick<Branch, "category" | "levels">, kind: BranchKind): string[] {
  const words = kind === "event" ? "{event}" : kind === "trip" ? "{trip}" : "{trip or place}";
  return [
    ...(branch.category ? [`fixed:${branch.category}`] : []),
    ...branch.levels.map((l) => `name:${l.pattern.replace("{words}", words)}`),
  ];
}

function examplesFor(branch: Branch, firstLevel: Map<string, NameFit>): string[] {
  return [...firstLevel.entries()].slice(0, 3).flatMap(([name, f], i) => {
    const day = `${f.year}-${String(3 + i * 4).padStart(2, "0")}-14`;
    const trip = branch.kind === "date" ? null : { name, kind: branch.kind };
    const parts = branch.ruleLevels.map((l) =>
      l.startsWith("fixed:") ? l.slice(6) : renderFolderName(l.slice(5), { day, trip }),
    );
    return parts.every((p) => p) ? [parts.join("/")] : [];
  });
}

const join = (...parts: (string | null)[]) => parts.filter((p) => p !== null).join("/");

async function branchOf(
  node: FolderNode,
  category: string | null,
  places: PlaceLookup,
  leftAlone: string[],
): Promise<Branch | null> {
  const levels: LevelFit[] = [];
  let firstFits = new Map<string, NameFit>();
  let current: { node: FolderNode; path: string | null }[] = [{ node, path: category }];
  for (let depth = 1; depth < MAX_DEPTH; depth++) {
    const siblings = current.flatMap((c) => c.node.children.map((n) => ({ node: n, path: join(c.path, n.name) })));
    if (siblings.length === 0) break;
    const keep = siblings.filter((s) => !LEAVE_ALONE.test(s.node.name.trim()));
    const level = bestLevel(keep.map((s) => s.node.name));
    const repeated = !!level && level.fit >= MIN_REPEATS && level.confidence >= FIT_SHARE;
    // The user's own subfolders (a trip's "Landscapes"), or free words below the first level, which
    // no fact of a photo fills: left as they are. A day's folder ("2019-06-20 Lake") is filled by
    // the photo's date, as the "By year and date" preset writes it.
    const freeWords = level?.pattern.includes("{words}") && !level.template.startsWith("{date}");
    if (!level || !repeated || (freeWords && depth > 1)) {
      if (depth === 1) return null;
      leftAlone.push(...siblings.map((s) => s.path));
      break;
    }
    leftAlone.push(...siblings.filter((s) => LEAVE_ALONE.test(s.node.name.trim())).map((s) => s.path));
    const { fitting, fits, ...fit } = level;
    levels.push({
      ...fit,
      misfits: keep
        .filter((s) => !fitting.has(s.node.name))
        .map((s) => s.path!)
        .slice(0, MAX_LISTED),
    });
    if (depth === 1) firstFits = fits;
    current = keep.filter((s) => fitting.has(s.node.name));
  }
  if (levels.length === 0) return null;
  const kind = await kindOf(category, levels[0], firstFits, places);
  const branch: Branch = { category, kind, levels, ruleLevels: [], examples: [], named: [] };
  branch.ruleLevels = ruleLevelsFor(branch, kind);
  branch.examples = examplesFor(branch, firstFits);
  if (kind !== "date")
    branch.named = [...firstFits.entries()].map(([name, f]) => ({
      path: join(category, name),
      name,
      kind,
      year: f.year,
    }));
  return branch;
}

async function kindOf(
  category: string | null,
  first: LevelFit,
  fits: Map<string, NameFit>,
  places: PlaceLookup,
): Promise<BranchKind> {
  if (!first.pattern.includes("{words}") || first.template.startsWith("{date}")) return "date";
  if (category && EVENT_CATEGORY.test(category)) return "event";
  if (category && TRIP_CATEGORY.test(category)) return "trip";
  const words = [...fits.values()].map((f) => f.words ?? "");
  const known = await places(words.flatMap(placeHeads));
  const placeCount = words.filter((w) => placeHeads(w).some((h) => known.has(h))).length;
  const eventCount = words.filter((w) => EVENT_WORDS.test(w)).length;
  return eventCount > placeCount ? "event" : "trip";
}

function countPerLevel(tree: FolderNode): number[] {
  const counts: number[] = [];
  const visit = (n: FolderNode, depth: number) => {
    if (n.total) counts[depth] = (counts[depth] ?? 0) + n.total;
    for (const c of n.children) visit(c, depth + 1);
  };
  visit(tree, 0);
  return Array.from(counts, (c) => c ?? 0);
}

/** The layout a folder tree follows: the picked folder's own subfolders as one pattern, else one
 *  branch per top folder that holds a repeated pattern. Found only when some branch is. */
export async function proposeLayout(
  tree: FolderNode,
  sampled: boolean,
  places: PlaceLookup = lookupPlaces,
): Promise<Proposal> {
  const leftAlone: string[] = [];
  const branches: Branch[] = [];
  const whole = await branchOf(tree, null, places, leftAlone);
  if (whole) branches.push(whole);
  else {
    for (const child of tree.children) {
      const branch = LEAVE_ALONE.test(child.name.trim()) ? null : await branchOf(child, child.name, places, leftAlone);
      if (branch) branches.push(branch);
      else leftAlone.push(child.name);
    }
  }
  return {
    found: branches.length > 0,
    branches,
    leftAlone: branches.length > 0 ? leftAlone.slice(0, MAX_LISTED) : [],
    foldersPerLevel: countPerLevel(tree),
    sampled,
  };
}
