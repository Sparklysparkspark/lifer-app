// The vehicle catalog (vehicle_subjects) and reading it from folder names and keywords.
import { CONTRACT_FACETS, LEGACY_FACETS, VEHICLE_FACETS, VEHICLE_KINDS, type VehicleKind } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";

export interface Subject {
  id: string;
  kind: VehicleKind;
  parentId: string | null;
  level: string;
  name: string;
  synonyms: string[];
  /** Set for the user's own entries. */
  ownerUserId: string | null;
}

/** The shipped catalog plus the user's own entries. */
export async function loadSubjects(userId: string): Promise<Subject[]> {
  const res = await pool.query<Subject>(
    `SELECT id, kind, parent_id AS "parentId", level, name, synonyms, owner_user_id AS "ownerUserId"
       FROM vehicle_subjects WHERE owner_user_id IS NULL OR owner_user_id = $1`,
    [userId],
  );
  return res.rows;
}

/** Root first: [Boeing, 737, 737-800]. */
export function lineage(subject: Subject, byId: ReadonlyMap<string, Subject>): Subject[] {
  const chain = [subject];
  for (let at = subject; at.parentId && byId.has(at.parentId);) chain.unshift((at = byId.get(at.parentId)!));
  return chain;
}

/** How people say it: the make or maker with the model or variant ("Boeing 737-800"), else the name. */
export function fullName(subject: Subject, byId: ReadonlyMap<string, Subject>): string {
  const chain = lineage(subject, byId);
  return chain.length > 1 ? `${chain[0].name} ${subject.name}` : subject.name;
}

// Lowercase words with every separator as one space, so "Ferrari_488-GTB" reads "ferrari 488 gtb".
export const normalize = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Alone, a model name needs letters and digits ("A380", "F40", "Class 66"): "911", "66", "GT" or
// "Mustang" alone (a year, a horse) needs its make beside it. Synonyms are picked to be specific,
// so any with a letter counts ("Miata", "E46"). A make alone is fine.
const atLeast3 = (phrase: string) => phrase.replace(/ /g, "").length >= 3;
const nameAlone = (phrase: string) => /[a-z]/.test(phrase) && /[0-9]/.test(phrase) && atLeast3(phrase);
const synonymAlone = (phrase: string) => /[a-z]/.test(phrase) && atLeast3(phrase);

export interface TextMatch {
  subjectId: string;
  source: "folder" | "keyword";
}

/** The catalog entries keywords and folder names name, most specific only: a matched model drops
 *  its make. Keywords outrank folders for the same entry. */
export function matchSubjects(
  subjects: readonly Subject[],
  keywords: readonly string[],
  folders: readonly string[],
  kinds: readonly VehicleKind[] = VEHICLE_KINDS,
): TextMatch[] {
  const byId = new Map(subjects.map((s) => [s.id, s]));
  const texts: Array<[string, TextMatch["source"]]> = [
    ...keywords.map((k) => [` ${normalize(k)} `, "keyword"] as [string, TextMatch["source"]]),
    ...folders.map((f) => [` ${normalize(f)} `, "folder"] as [string, TextMatch["source"]]),
  ];
  const found = new Map<string, TextMatch["source"]>();
  for (const s of subjects) {
    if (!kinds.includes(s.kind)) continue;
    const name = normalize(s.name);
    const synonyms = s.synonyms.map(normalize).filter(Boolean);
    const own = [name, ...synonyms];
    const chain = lineage(s, byId);
    const phrases =
      chain.length === 1
        ? own
        : [
            ...[chain[0].name, ...chain[0].synonyms].flatMap((root) => own.map((o) => `${normalize(root)} ${o}`)),
            ...(nameAlone(name) ? [name] : []),
            ...synonyms.filter(synonymAlone),
          ];
    for (const [text, source] of texts) {
      if (!phrases.some((p) => text.includes(` ${p} `))) continue;
      if (found.get(s.id) !== "keyword") found.set(s.id, source);
    }
  }
  const ancestors = new Set(
    [...found.keys()].flatMap((id) =>
      lineage(byId.get(id)!, byId)
        .slice(0, -1)
        .map((a) => a.id),
    ),
  );
  return [...found].filter(([id]) => !ancestors.has(id)).map(([subjectId, source]) => ({ subjectId, source }));
}

// Facet keys read from hierarchical keywords, by lowercase key; older spellings map to the contract's.
const FACET_BY_LOWER = new Map<string, string>([
  ...[...CONTRACT_FACETS, ...VEHICLE_FACETS].map((f): [string, string] => [f.toLowerCase(), f]),
  ...Object.entries(LEGACY_FACETS).map(([old, now]): [string, string] => [old.toLowerCase(), now]),
]);

// Civil aircraft registrations as written on the airframe: N-numbers, and prefix-dash marks whose
// mark has a letter (so a type like F-150 or C-130 isn't one).
const REGISTRATION = /^(N[1-9][0-9]{0,4}[A-Z]{0,2}|[A-Z0-9]{1,2}-(?=[A-Z0-9]*[A-Z])[A-Z0-9]{3,5})$/;

/** Facet tags a file's own keywords carry: hierarchical ones under a known facet ("Event|Le Mans"),
 *  and plain keywords shaped like an aircraft registration. A fleet number is too ambiguous to
 *  read from a plain keyword, so only "Fleet number|..." counts. */
export function facetTagsFromKeywords(hierarchical: readonly string[], flat: readonly string[]): string[] {
  const tags = new Set<string>();
  for (const h of hierarchical) {
    const [root, ...rest] = h.split(/[|/]/).map((p) => p.trim());
    const facet = FACET_BY_LOWER.get(root?.toLowerCase() ?? "");
    if (facet && rest.length > 0 && rest.join("").length > 0) tags.add(`${facet}|${rest.join("|")}`);
  }
  for (const k of flat) if (REGISTRATION.test(k.trim())) tags.add(`Registration|${k.trim()}`);
  return [...tags];
}
