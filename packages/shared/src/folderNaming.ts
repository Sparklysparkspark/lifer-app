// How a filing rule names the folders of one taxon level: Lifer's own way, a preset style, or the
// way the person's existing folders do it ("14_Ducks_Geese_Swans", "Anatidae", "01 Ducks"),
// learned by folderLayoutDetect.ts. An existing folder is always reused by its exact name; a new
// one is written in the same pattern, numbered the way the person numbers.
import { BIRD_FAMILIES } from "./birdFamilies.gen.js";
import { NATGEO_BIRDS_7 } from "./fieldGuides.js";
import { BIRD_ORDER_SEQUENCE, TAXON_CLASS_SEQUENCE } from "./taxonomicOrder.js";

export const NAMED_LEVELS = ["group", "order", "family", "genus", "species"] as const;
export type NamedLevel = (typeof NAMED_LEVELS)[number];

export interface NamingPattern {
  /** The English name where Lifer has one (bird families), else the scientific name. */
  name: "common" | "scientific";
  /** Joins the words, leaving out commas and "and"; null writes the name as it is. */
  separator: "_" | "-" | "." | " " | null;
  /** A leading number: none, the place in eBird order, fitted between the person's own, or the page
   *  a bird family starts on in the National Geographic guide, 7th edition (with the guide's name). */
  number: "none" | "taxonomic" | "asFolders" | "natgeo7";
  /** Between the number and the name. */
  numberSeparator: string;
  /** Zero-padded to this many digits; 0 for none. */
  numberWidth: number;
}

export const NAMING_STYLES = ["mine", "common", "scientific", "numbered", "natgeo"] as const;
export type NamingStyle = (typeof NAMING_STYLES)[number];

export interface LevelNaming {
  /** "mine" follows the learned pattern and reuses existing folders; the others are presets. */
  style: NamingStyle;
  /** Learned from the person's folders; null when picked as a preset. */
  pattern: NamingPattern | null;
  /** Existing folders by the catalog name they stand for ("Anatidae": "14_Ducks_Geese_Swans"). */
  folders: Record<string, string>;
}

export type FolderNaming = Partial<Record<NamedLevel, LevelNaming>>;

const PRESETS: Record<Exclude<NamingStyle, "mine">, NamingPattern> = {
  common: { name: "common", separator: null, number: "none", numberSeparator: "", numberWidth: 0 },
  scientific: { name: "scientific", separator: null, number: "none", numberSeparator: "", numberWidth: 0 },
  numbered: { name: "common", separator: null, number: "taxonomic", numberSeparator: " ", numberWidth: 2 },
  natgeo: { name: "common", separator: null, number: "natgeo7", numberSeparator: " ", numberWidth: 0 },
};

const natgeoPage = (level: NamedLevel, key: string) => (level === "family" ? NATGEO_BIRDS_7[key] : undefined);

const FAMILY_COMMON = new Map(BIRD_FAMILIES.map(([sci, com]) => [sci, com]));
const FAMILY_RANK = new Map(BIRD_FAMILIES.map(([sci], i) => [sci, i]));
const ORDER_RANK = new Map(BIRD_ORDER_SEQUENCE.map((o, i) => [o, i]));
const GROUP_RANK = new Map(TAXON_CLASS_SEQUENCE.map((g, i) => [g, i]));

export const birdFamilyCommonName = (family: string | null | undefined) =>
  (family && FAMILY_COMMON.get(family)) || null;

/** Where a catalog name sits in eBird (field-guide) order, or null when Lifer doesn't know. */
export function taxonomicRank(level: NamedLevel, key: string): number | null {
  const rank =
    level === "family"
      ? FAMILY_RANK.get(key)
      : level === "order"
        ? ORDER_RANK.get(key)
        : level === "group"
          ? GROUP_RANK.get(key)
          : undefined;
  return rank ?? null;
}

const LEADING_NUMBER = /^(\d{1,4})([\s._)-]+)(?=\S)/;

/** The number a folder starts with, or null. */
export function folderNumber(folder: string): number | null {
  const m = LEADING_NUMBER.exec(folder);
  return m ? Number(m[1]) : null;
}

// A new folder's number among the person's: between the highest number of a folder before it in
// eBird order and the lowest after it, so it holds even where their order differs from eBird's.
function fittedNumber(level: NamedLevel, key: string, folders: Record<string, string>): number | null {
  const rank = taxonomicRank(level, key);
  if (rank == null) return null;
  const anchors = Object.entries(folders)
    .map(([k, f]) => ({ rank: taxonomicRank(level, k), n: folderNumber(f) }))
    .filter((a): a is { rank: number; n: number } => a.rank != null && a.n != null);
  if (anchors.length === 0) return rank + 1;
  const after = anchors.filter((a) => a.rank > rank).map((a) => a.n);
  const next = after.length > 0 ? Math.min(...after) : Infinity;
  const before = anchors.filter((a) => a.rank < rank && a.n <= next).map((a) => a.n);
  if (before.length === 0) return Math.max(0, next - 1);
  const prev = Math.max(...before);
  return prev + 1 < next ? prev + 1 : prev;
}

function words(name: string, separator: string): string {
  return name
    .split(/[\s,;/&]+/)
    .filter((w) => w && w.toLowerCase() !== "and")
    .join(separator);
}

/** The folder name for one catalog value at a level: the existing folder when there is one, else
 *  the name written in the level's pattern. `base` is what Lifer would call it without a pattern. */
export function namedFolder(
  level: NamedLevel,
  key: string,
  base: { common: string | null; scientific: string },
  naming: LevelNaming | undefined,
): string {
  if (!naming) return base.common ?? base.scientific;
  if (naming.style === "mine" && naming.folders[key]) return naming.folders[key];
  const p = naming.style === "mine" ? naming.pattern : PRESETS[naming.style];
  if (!p) return base.common ?? base.scientific;
  const guide = p.number === "natgeo7" ? natgeoPage(level, key) : undefined;
  const name = p.name === "scientific" ? base.scientific : (guide?.[1] ?? base.common ?? base.scientific);
  const text = p.separator == null ? name : words(name, p.separator);
  const n =
    p.number === "none"
      ? null
      : guide
        ? guide[0]
        : p.number === "natgeo7" && naming.style !== "mine"
          ? null // Not in the guide: no page to give it, and an eBird number would read as one.
          : p.number === "taxonomic" || naming.style !== "mine"
            ? (() => {
                const rank = taxonomicRank(level, key);
                return rank == null ? null : rank + 1;
              })()
            : fittedNumber(level, key, naming.folders);
  return n == null ? text : `${String(n).padStart(p.numberWidth, "0")}${p.numberSeparator}${text}`;
}

/** The pattern a level's existing folders follow, from each folder and the catalog name it stands
 *  for. Numbers that match the National Geographic guide's pages or eBird order are read as those,
 *  other numbers as the person's own. */
export function learnNaming(level: NamedLevel, folders: Record<string, string>): LevelNaming {
  const entries = Object.entries(folders);
  const numbered = entries.map(([k, f]) => ({ k, f, m: LEADING_NUMBER.exec(f) })).filter((e) => e.m);
  const isNumbered = numbered.length > 0 && numbered.length >= entries.length / 2;
  const rests = entries.map(([, f]) => (isNumbered ? f.replace(LEADING_NUMBER, "") : f));
  const tally = (xs: string[]) =>
    [...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())].sort(
      (a, b) => b[1] - a[1],
    )[0]?.[0];
  const multi = rests.filter((r) => /[\p{L}\d][\s_.,-]+\p{L}/u.test(r));
  const separator: NamingPattern["separator"] = multi.some((r) => r.includes(","))
    ? null
    : ((tally(multi.map((r) => (r.includes("_") ? "_" : / /.test(r) ? " " : r.includes(".") ? "." : "-"))) ??
        null) as NamingPattern["separator"]);
  const scientific = entries.filter(([k, f]) => f.toLowerCase().includes(k.toLowerCase())).length;
  let number: NamingPattern["number"] = "none";
  if (isNumbered) {
    const ranked = numbered.filter((e) => taxonomicRank(level, e.k) != null);
    const exact = ranked.filter((e) => Number(e.m![1]) === taxonomicRank(level, e.k)! + 1).length;
    const inGuide = numbered.filter((e) => natgeoPage(level, e.k));
    const onPage = inGuide.filter((e) => Number(e.m![1]) === natgeoPage(level, e.k)![0]).length;
    number =
      inGuide.length >= 2 && onPage >= inGuide.length * 0.8
        ? "natgeo7"
        : ranked.length > 0 && exact >= ranked.length * 0.8
          ? "taxonomic"
          : "asFolders";
  }
  const digits = numbered.map((e) => e.m![1]);
  const padded =
    digits.some((d) => d.length > 1 && d.startsWith("0")) && new Set(digits.map((d) => d.length)).size === 1;
  return {
    style: "mine",
    pattern: {
      name: scientific > entries.length / 2 ? "scientific" : "common",
      separator,
      number,
      numberSeparator: isNumbered ? (tally(numbered.map((e) => e.m![2])) ?? " ") : "",
      numberWidth: padded ? digits[0].length : 0,
    },
    folders,
  };
}

const STOP = new Set(["and", "allies", "the", "of", "family", "other", "others", "relatives", "etc"]);
// Words too common to name a family alone: "New Zealand" is not a family of New World birds.
const WEAK = new Set(["new", "old", "world", "true", "typical", "and"]);
const tokens = (s: string) =>
  s
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((w) => w && !STOP.has(w));
const FAMILY_TOKENS = BIRD_FAMILIES.map(([sci, com]) => ({ sci, words: new Set(tokens(com)) }));

/** The bird family a folder's words name, in any wording: "Ducks_Geese_Swans",
 *  "Hawks_Kites_Eagles_Allies", "Caracaras Falcons". Half the folder's words, one of them telling,
 *  must be in the family's English name; the closest family wins. */
export function birdFamilyByWords(name: string): string | null {
  const own = [...new Set(tokens(name))];
  if (own.length === 0) return null;
  let best: { sci: string; score: number } | null = null;
  for (const f of FAMILY_TOKENS) {
    const shared = own.filter((w) => f.words.has(w));
    if (shared.length < Math.ceil(own.length / 2) || !shared.some((w) => !WEAK.has(w))) continue;
    const score = shared.length / (own.length + f.words.size - shared.length);
    if (!best || score > best.score) best = { sci: f.sci, score };
  }
  return best?.sci ?? null;
}

const SEPARATORS = new Set(["_", "-", ".", " "]);
const safeFolder = (f: unknown): f is string =>
  typeof f === "string" && f.trim().length > 0 && f.length <= 120 && !/[/\\]|^\.\.?$/.test(f);

/** Stored or sent naming with anything unknown or unsafe dropped; undefined when none is left. */
export function parseFolderNaming(v: unknown): FolderNaming | undefined {
  if (!v || typeof v !== "object") return undefined;
  const out: FolderNaming = {};
  for (const level of NAMED_LEVELS) {
    const n = (v as Record<string, unknown>)[level] as Record<string, unknown> | undefined;
    if (!n || typeof n !== "object" || !(NAMING_STYLES as readonly unknown[]).includes(n.style)) continue;
    const p = n.pattern as Record<string, unknown> | null | undefined;
    const pattern: NamingPattern | null =
      p && typeof p === "object"
        ? {
            name: p.name === "scientific" ? "scientific" : "common",
            separator: SEPARATORS.has(p.separator as string) ? (p.separator as NamingPattern["separator"]) : null,
            number: p.number === "taxonomic" || p.number === "asFolders" || p.number === "natgeo7" ? p.number : "none",
            numberSeparator:
              typeof p.numberSeparator === "string" && /^[\s._)-]{0,3}$/.test(p.numberSeparator)
                ? p.numberSeparator
                : " ",
            numberWidth:
              Number.isInteger(p.numberWidth) && (p.numberWidth as number) >= 0 && (p.numberWidth as number) <= 6
                ? (p.numberWidth as number)
                : 0,
          }
        : null;
    const folders: Record<string, string> = {};
    const given = n.folders && typeof n.folders === "object" ? Object.entries(n.folders) : [];
    for (const [key, folder] of given.slice(0, 5000))
      if (key.length <= 200 && safeFolder(folder)) folders[key] = folder;
    out[level] = { style: n.style as NamingStyle, pattern, folders };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
