// Roster suggestions for the tag field in Sports: names, `#23` and the Photo Mechanic style `=23=`
// code, each giving a player's Player|, Number| and Team| tags. The event's teams come first.
import { facetTag } from "@lifer/shared";

export interface RosterEntry {
  name: string;
  number: string | null;
  team: string | null;
  /** On one of the event's teams, so offered first. */
  first: boolean;
}

export interface RosterSuggestion {
  key: string;
  label: string;
  tags: string[];
}

const NUMBER = /^[0-9A-Za-z-]{1,8}$/;

/** The number a typed `#23` or `=23=` names, or null. */
export function typedNumber(text: string): string | null {
  const m = /^#(.+)$/.exec(text.trim()) ?? /^=(.+)=$/.exec(text.trim());
  return m && NUMBER.test(m[1]!) ? m[1]! : null;
}

export function rosterTags(e: RosterEntry): string[] {
  return [
    facetTag("Player", e.name),
    ...(e.number ? [facetTag("Number", e.number)] : []),
    ...(e.team ? [facetTag("Team", e.team)] : []),
  ];
}

const byRank = (a: RosterEntry, b: RosterEntry) =>
  Number(b.first) - Number(a.first) ||
  (a.number ?? "").localeCompare(b.number ?? "", "en", { numeric: true }) ||
  a.name.localeCompare(b.name);

/** Every word typed starts a word of the name, so "sa le" finds Sam Lee. */
function nameMatches(name: string, draft: string): boolean {
  const words = name.toLowerCase().split(/\s+/);
  return draft
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((d) => words.some((w) => w.startsWith(d)));
}

/** Roster entries for a half-typed draft: `#2` lists numbers starting 2, else names by word prefix. */
export function rosterSuggestions(entries: RosterEntry[], draft: string, limit = 8): RosterSuggestion[] {
  const text = draft.trim();
  if (!text) return [];
  const num = /^[#=]([0-9A-Za-z-]*)=?$/.exec(text);
  const hits = num
    ? entries.filter((e) => e.number && e.number.toLowerCase().startsWith(num[1]!.toLowerCase()))
    : entries.filter((e) => nameMatches(e.name, text));
  return hits
    .sort(byRank)
    .slice(0, limit)
    .map((e) => ({
      key: `${e.name}\n${e.number ?? ""}\n${e.team ?? ""}`,
      label: [e.number ? `#${e.number}` : null, e.name, e.team ? `(${e.team})` : null].filter(Boolean).join(" "),
      tags: rosterTags(e),
    }));
}

/** What a typed tag becomes: `=23=` or `#23` the player who wears it (only the Number| tag when the
 *  first teams have none or several), a roster name its player's tags; null keeps the text. */
export function expandTyped(entries: RosterEntry[], typed: string): string[] | null {
  const number = typedNumber(typed);
  if (number) {
    const wearing = entries.filter((e) => e.number?.toLowerCase() === number.toLowerCase());
    const top = wearing.filter((e) => e.first);
    const pool = top.length > 0 ? top : wearing;
    return new Set(pool.map((e) => e.name.toLowerCase())).size === 1
      ? rosterTags(pool.sort(byRank)[0]!)
      : [facetTag("Number", number)];
  }
  const named = entries.filter((e) => e.name.toLowerCase() === typed.trim().toLowerCase()).sort(byRank);
  return named[0] ? rosterTags(named[0]) : null;
}

/** A file's format from its name and first line: CSV with its header, tabs for a code file, else lines. */
export function rosterFormat(fileName: string, text: string): "lines" | "photomechanic" | "csv" {
  const head = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/, 1)[0]!
    .toLowerCase();
  if (/\.csv$/i.test(fileName) || head.startsWith("number,")) return "csv";
  return head.includes("\t") ? "photomechanic" : "lines";
}
