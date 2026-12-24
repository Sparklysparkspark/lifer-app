import type { FilingRule } from "./folderLayout.js";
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
}

const DATE_TOKENS = ["year", "month", "month name", "month short", "day", "date"] as const;
export const PATTERN_TOKENS = [
  ...DATE_TOKENS,
  "trip",
  "event",
  "trip or place",
  "place",
  "country",
  "province",
  "camera",
] as const;
export type PatternToken = (typeof PATTERN_TOKENS)[number];
const KNOWN_TOKENS = new Set<string>(PATTERN_TOKENS);

/** An undated photo's date tokens, so undated photos get one folder of their own. */
export const UNDATED = "Undated";

function tokenValue(token: string, f: PhotoFacts): string | null {
  if ((DATE_TOKENS as readonly string[]).includes(token)) {
    if (!f.day) return UNDATED;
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
    return byToken[token];
  }
  const trip = f.trip?.name.trim() ? f.trip : null;
  switch (token) {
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
    default:
      return null;
  }
}

const TOKEN = /\{([^{}]*)\}/g;

/** A valid pattern: at most 120 characters, no path separators, only known tokens, and braces
 *  only around a token. */
export function isNamePattern(pattern: string): boolean {
  if (!pattern.trim() || pattern.length > 120 || /[/\\]|^\.\.?$/.test(pattern.trim())) return false;
  for (const m of pattern.matchAll(TOKEN)) if (!KNOWN_TOKENS.has(m[1])) return false;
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
  const parts = pattern.split(TOKEN);
  // split with a capture group: odd entries are token names, even ones the words between.
  const values = parts.map((p, i) => (i % 2 ? (tokenValue(p, facts)?.trim() ?? "") : null));
  const tokens = values.flatMap((v, i) => (v === null ? [] : [{ i, w: words(v) }]));
  for (const a of tokens) {
    // Dropped when an earlier token says the same, or another says it and more.
    const repeated = tokens.some(
      (b) => b !== a && values[b.i] && inside(a.w, b.w) && (b.w.length > a.w.length || b.i < a.i),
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

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
const MAX_BYTES = 240;

/** `name` as a folder name every system accepts: no characters Windows or macOS refuse (each
 *  becomes a space, so "Lisbon:Sintra" stays two words), no leading or trailing dots and spaces, no
 *  Windows device name, and short enough for any filesystem. Null when nothing is left. */
export function safeFolderName(name: string): string | null {
  // eslint-disable-next-line no-control-regex
  let s = name.replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ");
  s = trimChars(s, ". ");
  const chars = Array.from(s).slice(0, 120);
  const encoder = new TextEncoder();
  while (chars.length && encoder.encode(chars.join("")).length > MAX_BYTES) chars.pop();
  s = trimChars(chars.join(""), ". ");
  if (!s) return null;
  return RESERVED.test(s) ? `${s}_` : s;
}

/** The levels a photo files under: the branch for its trip's kind, else the "other" branch,
 *  else the rule's layout. */
export function levelsForPhoto(rule: FilingRule, facts: PhotoFacts): string[] {
  const when = facts.trip?.name.trim() ? facts.trip.kind : "other";
  const branch = rule.branches?.find((b) => b.when === when) ?? rule.branches?.find((b) => b.when === "other");
  return branch?.levels ?? rule.layout;
}

const DATE_PART: Record<string, string> = {
  YYYY: "{year}",
  MMMM: "{month name}",
  MMM: "{month short}",
  MM: "{month}",
  DD: "{day}",
};
const PLAIN_LEVEL: Record<string, string> = {
  year: "{year}",
  month: "{year}-{month}",
  date: "{date}",
  country: "{country}",
  province: "{province}",
  place: "{place}",
};

/** A stored level as the editor shows it, in the pattern language; null for a level the
 *  language can't write (taxon levels, "Wildlife <year>", the "Trips/<trip>" pair). */
export function patternOf(level: string): string | null {
  if (level.startsWith("name:")) return level.slice(5);
  if (level.startsWith("fixed:")) return level.slice(6);
  const date = (p: string) => p.replace(/YYYY|MMMM|MMM|MM|DD/g, (t) => DATE_PART[t]);
  if (level.startsWith("date:")) return date(level.slice(5));
  if (level.startsWith("dateLabel:")) return `${date(level.slice(10))} {trip or place}`;
  return PLAIN_LEVEL[level] ?? null;
}
