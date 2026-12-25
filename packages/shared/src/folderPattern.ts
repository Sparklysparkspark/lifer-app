import type { FilingRule } from "./folderLayout.js";
import type { Mode } from "./modes.js";
import type { VehicleKind } from "./vehicles.js";
import { trimChars } from "./trimChars.js";

// "name:<pattern>" folder levels: a folder name built from tokens and the user's own words,
// such as "name:{trip} {year}". Pure, so the server files by it and the web app previews it.

export const MONTH_NAMES = [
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

export type TripKind = "trip" | "event";

/** What a folder name can say about one photo. */
export interface PhotoFacts {
  /** The camera's wall-clock day, YYYY-MM-DD; null for an undated photo. */
  day: string | null;
  trip?: { name: string; kind: TripKind } | null;
  place?: string | null;
  country?: string | null;
  province?: string | null;
  camera?: string | null;
  /** A Vehicles photo's confirmed catalog entry (outermost make or maker, deepest model) and its
   *  facet tags by key ("Registration", "Car"). */
  vehicle?: { kind: VehicleKind | null; make: string | null; model: string | null; facets: Record<string, string> };
  /** A Sports photo's event's season and sport. */
  season?: string | null;
  sport?: string | null;
}

const DATE_TOKENS = ["year", "month", "month name", "month short", "day", "date"] as const;
const VEHICLE_TOKENS = ["kind", "make", "model", "registration", "fleet number", "car number", "vessel name"] as const;
const SPORTS_TOKENS = ["season", "sport"] as const;
export const PATTERN_TOKENS = [
  ...DATE_TOKENS,
  "trip",
  "event",
  "trip or place",
  "place",
  "country",
  "province",
  "camera",
  ...VEHICLE_TOKENS,
  ...SPORTS_TOKENS,
] as const;
export type PatternToken = (typeof PATTERN_TOKENS)[number];
const KNOWN_TOKENS = new Set<string>(PATTERN_TOKENS);
const DATE_SET = new Set<string>(DATE_TOKENS);
// Values compared for repeats: a date never drops another date ("2026-03-03" keeps its "03"s).
const FREE_TEXT = new Set([
  "trip",
  "event",
  "trip or place",
  "place",
  "country",
  "province",
  "make",
  "model",
  "vessel name",
  "season",
  "sport",
]);

/** The tokens a mode's folder names may use: the vehicle ones are Vehicles' alone, season and
 *  sport Sports'. */
export function tokensAllowedFor(mode: Mode): readonly PatternToken[] {
  const other = new Set<string>([
    ...(mode === "vehicles" ? [] : VEHICLE_TOKENS),
    ...(mode === "sports" ? [] : SPORTS_TOKENS),
  ]);
  return PATTERN_TOKENS.filter((t) => !other.has(t));
}

/** The token names `pattern` uses, "?" kept ("{year?}" is "year?"). */
export const tokensIn = (pattern: string): string[] => parse(pattern).filter((_, i) => i % 2 === 1);

// A kind's folder name: the car kind covers every road vehicle.
const KIND_FOLDER: Record<VehicleKind, string> = {
  car: "Road vehicles",
  aircraft: "Aircraft",
  boat: "Boats",
  train: "Trains",
};
// The facet key each token reads (vehicles.ts).
const FACET_TOKEN: Record<string, string> = {
  registration: "Registration",
  "fleet number": "Fleet number",
  "car number": "Car",
  "vessel name": "Vessel name",
};

/** An undated photo's date tokens, so undated photos get one folder of their own. A date token
 *  ending in "?", such as "{year?}", is empty instead, as today's date levels are. */
export const UNDATED = "Undated";

function tokenValue(token: string, f: PhotoFacts): string | null {
  const name = token.replace(/\?$/, "");
  if (DATE_SET.has(name)) {
    if (!f.day) return name === token ? UNDATED : null;
    const [y, m, d] = f.day.split("-");
    const month = MONTH_NAMES[Number(m) - 1] ?? m;
    const byToken: Record<string, string> = {
      year: y,
      month: m,
      "month name": month,
      "month short": month.slice(0, 3),
      day: d,
      date: f.day,
    };
    return byToken[name];
  }
  const trip = f.trip?.name.trim() ? f.trip : null;
  switch (name) {
    case "trip":
      return trip?.kind === "trip" ? trip.name : null;
    case "event":
      return trip?.kind === "event" ? trip.name : null;
    case "trip or place":
      return trip?.name ?? f.place ?? null;
    case "place":
      return f.place ?? null;
    case "country":
      return f.country ?? null;
    case "province":
      return f.province ?? null;
    case "camera":
      return f.camera ?? null;
    case "kind":
      return f.vehicle?.kind ? KIND_FOLDER[f.vehicle.kind] : null;
    case "make":
      return f.vehicle?.make ?? null;
    case "model":
      return f.vehicle?.model ?? null;
    case "season":
      return f.season ?? null;
    case "sport":
      return f.sport ?? null;
    default:
      return f.vehicle?.facets[FACET_TOKEN[name]] ?? null;
  }
}

// "{{" and "}}" are literal braces; anything else in braces is a token.
const TOKEN = /\{\{|\}\}|\{([^{}]*)\}/g;
// "?" on a date token means empty, not Undated; "{season?}" reads the same as "{season}".
const isToken = (t: string) =>
  KNOWN_TOKENS.has(t) || (t.endsWith("?") && (DATE_SET.has(t.slice(0, -1)) || t === "season?"));

/** `pattern` split into words and token names, alternating: even entries are words (escapes
 *  resolved), odd ones token names. */
function parse(pattern: string): string[] {
  const parts = [""];
  let last = 0;
  for (const m of pattern.matchAll(TOKEN)) {
    parts[parts.length - 1] += pattern.slice(last, m.index) + (m[1] === undefined ? m[0][0] : "");
    if (m[1] !== undefined) parts.push(m[1], "");
    last = m.index + m[0].length;
  }
  parts[parts.length - 1] += pattern.slice(last);
  return parts;
}

/** A valid pattern: at most 120 characters, no path separators, only known tokens, and braces
 *  only around a token or doubled. */
export function isNamePattern(pattern: string): boolean {
  if (!pattern.trim() || pattern.length > 120 || /[/\\]|^\.\.?$/.test(pattern.trim())) return false;
  for (const m of pattern.matchAll(TOKEN)) if (m[1] !== undefined && !isToken(m[1])) return false;
  return !/[{}]/.test(pattern.replace(TOKEN, ""));
}

const SEPARATORS = " -_.,";
const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
const inside = (needle: string[], hay: string[]) =>
  needle.length > 0 && hay.some((_, i) => needle.length <= hay.length - i && needle.every((w, j) => hay[i + j] === w));

/** A pattern written for one photo, made safe as a folder name; null when every token in it is
 *  empty. An empty token drops with the separator beside it, and a value already in the name
 *  isn't repeated ("{trip} {year}" for the trip "Canada 2007" is "Canada 2007"). */
export function renderFolderName(pattern: string, facts: PhotoFacts): string | null {
  const parts = parse(pattern);
  // NFC: macOS file APIs can hand back decomposed names, which would never match composed ones.
  const values = parts.map((p, i) => (i % 2 ? (tokenValue(p, facts)?.normalize("NFC").trim() ?? "") : null));
  const tokens = values.flatMap((v, i) =>
    v === null ? [] : [{ i, w: words(v), free: FREE_TEXT.has(parts[i].replace(/\?$/, "")) || v === UNDATED }],
  );
  for (const a of tokens) {
    // Dropped when an earlier token says the same, or another says it and more.
    const repeated = tokens.some(
      (b) => b !== a && (a.free || b.free) && values[b.i] && inside(a.w, b.w) && (b.w.length > a.w.length || b.i < a.i),
    );
    if (repeated) values[a.i] = "";
  }
  if (tokens.length > 0 && tokens.every((t) => !values[t.i])) return null;
  let out = "";
  let dropNext = false;
  parts.forEach((p, i) => {
    if (i % 2) {
      // Cut so a very long trip name still leaves room for the rest of the pattern.
      if (values[i]) out += trimChars(Array.from(values[i]!).slice(0, 80).join(""), SEPARATORS);
      else dropNext = true;
    } else {
      out += dropNext ? p.replace(/^[ \-_.,]+/, "") : p;
      dropNext = false;
    }
  });
  return safeFolderName(trimChars(out, SEPARATORS));
}

// Windows refuses a device name even with spaces or an extension after it ("nul.txt").
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\s*\..*)?$/i;
const MAX_BYTES = 240;

/** `name` as a folder name every system accepts: no characters Windows or macOS refuse (each
 *  becomes a space, so "Lisbon:Sintra" stays two words), no leading or trailing dots and spaces, no
 *  Windows device name, and short enough for any filesystem. Null when nothing is left. */
export function safeFolderName(name: string): string | null {
  let s = name
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex
    .replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ");
  s = trimChars(s, ". ");
  const chars = Array.from(s).slice(0, 120);
  const encoder = new TextEncoder();
  while (chars.length && encoder.encode(chars.join("")).length > MAX_BYTES) chars.pop();
  s = trimChars(chars.join(""), ". ");
  if (!s) return null;
  return s.replace(RESERVED, (_, device: string, rest = "") => `${device}_${rest}`);
}

const NAMES_VEHICLE = /\{(kind|make|model)\}/;
const NAMES_MAKE_OR_MODEL = /\{(make|model)\}/;
const usesPattern = (level: string, re: RegExp) => level.startsWith("name:") && re.test(level);

/** The levels a photo files under: the branch for its trip's kind, else the "other" branch,
 *  else the rule's layout. A vehicle whose make and model aren't confirmed yet files by date
 *  instead of its make and model levels, until a refile moves it. */
export function levelsForPhoto(rule: FilingRule, facts: PhotoFacts): string[] {
  const when = facts.trip?.name.trim() ? facts.trip.kind : "other";
  const branch = rule.branches?.find((b) => b.when === when) ?? rule.branches?.find((b) => b.when === "other");
  const levels = branch?.levels ?? rule.layout;
  if (facts.vehicle?.make || facts.vehicle?.model || !levels.some((l) => usesPattern(l, NAMES_MAKE_OR_MODEL)))
    return levels;
  const first = levels.findIndex((l) => usesPattern(l, NAMES_VEHICLE));
  return [...levels.slice(0, first), "name:{year}", "name:{date} {trip or place}"];
}

// "?" date tokens: today's date levels make no folder, and no date, for an undated photo.
const DATE_PART: Record<string, string> = {
  YYYY: "{year?}",
  MMMM: "{month name?}",
  MMM: "{month short?}",
  MM: "{month?}",
  DD: "{day?}",
};
const PLAIN_LEVEL: Record<string, string> = {
  year: "{year?}",
  month: "{year?}-{month?}",
  date: "{date?}",
  country: "{country}",
  province: "{province}",
  place: "{place}",
};

/** A stored level as the editor shows it, in the pattern language; null for a level the
 *  language can't write (taxon levels, "Wildlife <year>", the "Trips/<trip>" pair). */
export function patternOf(level: string): string | null {
  if (level.startsWith("name:")) return level.slice(5);
  if (level.startsWith("fixed:")) return level.slice(6).replace(/[{}]/g, "$&$&");
  const date = (p: string) => p.replace(/YYYY|MMMM|MMM|MM|DD/g, (t) => DATE_PART[t]);
  if (level.startsWith("date:")) return date(level.slice(5));
  if (level.startsWith("dateLabel:")) return `${date(level.slice(10))} {trip or place}`;
  return PLAIN_LEVEL[level] ?? null;
}
