// Which GBIF backbone key each catalog species should have, from GBIF's name match. Backbone
// rebuilds leave some stored keys on another taxon (Aegithalos caudatus kept 10495715, now
// "Pipra europaea" with no records), which empties occurrence counts. Only a match that is
// unambiguous replaces a key; everything else is left as it is and listed for review.

/** The fields of GBIF's /v1/species/match answer this reads. */
export interface GbifMatch {
  usageKey?: number;
  canonicalName?: string;
  scientificName?: string;
  rank?: string;
  status?: string;
  matchType?: string;
  confidence?: number;
  kingdom?: string;
  phylum?: string;
  class?: string;
  /** For a synonym: the accepted species it belongs to. */
  speciesKey?: number;
  species?: string;
}

const FISH_CLASSES = [
  "Actinopterygii",
  "Elasmobranchii",
  "Holocephali",
  "Myxini",
  "Petromyzonti",
  "Cephalaspidomorphi",
  "Sarcopterygii",
  "Dipneusti",
  "Coelacanthi",
  "Cladistii",
  "Chondrostei",
  "Holostei",
  "Teleostei",
];

// Per catalog group, the GBIF phyla (and for vertebrates classes) a match may land in, so a
// homonym in another group is never taken. Null: any animal.
const EXPECTED: Record<string, { phyla: string[]; classes?: string[] } | null> = {
  aves: { phyla: ["Chordata"], classes: ["Aves"] },
  mammalia: { phyla: ["Chordata"], classes: ["Mammalia"] },
  amphibia: { phyla: ["Chordata"], classes: ["Amphibia"] },
  squamata: { phyla: ["Chordata"], classes: ["Squamata", "Reptilia"] },
  testudines: { phyla: ["Chordata"], classes: ["Testudines", "Reptilia"] },
  actinopterygii: { phyla: ["Chordata"], classes: FISH_CLASSES },
  marine_mollusks: { phyla: ["Mollusca"] },
  nudibranchs: { phyla: ["Mollusca"] },
  cephalopoda: { phyla: ["Mollusca"] },
  crustacea: { phyla: ["Arthropoda"] },
  echinodermata: { phyla: ["Echinodermata"] },
  corals: { phyla: ["Cnidaria"] },
  jellies_and_anemones: { phyla: ["Cnidaria", "Ctenophora"] },
  sponges_tunicates_other: null,
};

/** The one phylum to hint the match with, when the group has exactly one. */
export function phylumHint(group: string | null): string | null {
  const e = group ? EXPECTED[group] : null;
  return e && e.phyla.length === 1 ? e.phyla[0] : null;
}

/** The match's key when it is certain, else why not. A synonym is never taken: GBIF may have
 *  lumped it into a species the catalog keeps apart. */
export function readMatch(name: string, group: string | null, m: GbifMatch): { key: number } | { reason: string } {
  if (m.matchType !== "EXACT") return { reason: `match ${m.matchType ?? "missing"}` };
  if (m.usageKey == null || m.rank !== "SPECIES") return { reason: `rank ${m.rank ?? "missing"}` };
  if (m.canonicalName !== name) return { reason: `matched ${m.canonicalName}` };
  if (m.kingdom !== "Animalia") return { reason: `kingdom ${m.kingdom}` };
  const e = group ? EXPECTED[group] : null;
  if (e && !e.phyla.includes(m.phylum ?? "")) return { reason: `phylum ${m.phylum}` };
  // GBIF's backbone leaves some fish with no class; the phylum check above still holds then.
  if (e?.classes && m.class != null && !e.classes.includes(m.class)) return { reason: `class ${m.class}` };
  if (m.status !== "ACCEPTED" && m.status !== "DOUBTFUL") return { reason: `status ${m.status}` };
  if ((m.confidence ?? 0) < 90) return { reason: `confidence ${m.confidence}` };
  return { key: m.usageKey };
}

export interface RematchRow {
  id: string;
  name: string;
  group: string | null;
  gbifKey: number;
}

export interface KeyChange {
  id: string;
  oldKey: number;
  newKey: number;
}

/** Key changes for the certain matches, minus any whose new key stays with another species
 *  (the key is unique: that is a duplicate to merge, not a rename). */
export function planKeyChanges(
  rows: RematchRow[],
  certain: Map<string, number>,
): { changes: KeyChange[]; conflicts: Array<KeyChange & { heldBy: string }> } {
  const wanted = rows
    .filter((r) => certain.has(r.id) && certain.get(r.id) !== r.gbifKey)
    .map((r) => ({ id: r.id, oldKey: r.gbifKey, newKey: certain.get(r.id)! }));
  const holder = new Map(rows.map((r) => [r.gbifKey, r.id]));
  const claims = new Map<number, number>();
  for (const c of wanted) claims.set(c.newKey, (claims.get(c.newKey) ?? 0) + 1);
  let changes = wanted.filter((c) => claims.get(c.newKey) === 1);
  // A key frees up only if its holder really moves, and a held-back move can hold back another.
  for (;;) {
    const moving = new Set(changes.map((c) => c.id));
    const next = changes.filter((c) => !holder.has(c.newKey) || moving.has(holder.get(c.newKey)!));
    if (next.length === changes.length) break;
    changes = next;
  }
  const kept = new Set(changes);
  const conflicts = wanted
    .filter((c) => !kept.has(c))
    .map((c) => ({ ...c, heldBy: holder.get(c.newKey) ?? "another species matching the same key" }));
  return { changes, conflicts };
}

/** Another name GBIF may file a species' records under, with what GBIF holds there. */
export interface NameCandidate {
  name: string;
  /** Where the name came from: "own name", "eBird", "iNaturalist" or "GBIF accepted name". */
  source: string;
  /** GBIF's certain key for the name (readMatch), or null when GBIF has none. */
  key: number | null;
  count: number | null;
  /** Another catalog species that has this key or name: the records are that species'. */
  heldBy: string | null;
}

export interface NameFacts {
  storedKey: number;
  storedCount: number | null;
  /** eBird's or iNaturalist's extinct mark, with who said it. */
  extinctBy: string | null;
  /** Hidden by the catalog's extinct rule (6b) though neither source says extinct. */
  catalogHidden: boolean;
  /** eBird or iNaturalist knows it as a living species. */
  living: boolean;
  candidates: NameCandidate[];
}

export type Resolution =
  | { action: "fix"; key: number; kind: "name mismatch"; note: string }
  | { action: "keep"; kind: "has records" | "extinct" | "fossil or old name" | "lumped" | "unrecorded"; note: string };

/** Which key a species with no or suspect records should have. Candidates are only its own
 *  name, eBird's name for its code and iNaturalist's name for its taxon, so a fix stays the same
 *  species concept. The key with the most records wins unless another catalog species holds it
 *  (then GBIF lumps the two, and the records are that species'). */
export function resolveNoRecords(f: NameFacts): Resolution {
  if (f.extinctBy) return { action: "keep", kind: "extinct", note: f.extinctBy };
  const stored = f.storedCount ?? 0;
  const usable = f.candidates.filter((c) => c.key != null && (c.count ?? 0) > stored);
  const best = usable.filter((c) => !c.heldBy).sort((a, b) => b.count! - a.count!)[0];
  if (best && best.key !== f.storedKey)
    return {
      action: "fix",
      key: best.key!,
      kind: "name mismatch",
      note: `GBIF files its records under ${best.name} (${best.source})`,
    };
  const lump = usable.filter((c) => c.heldBy).sort((a, b) => b.count! - a.count!)[0];
  if (!best && lump)
    return { action: "keep", kind: "lumped", note: `GBIF counts it with ${lump.heldBy} (${lump.count} records)` };
  if (best || stored > 0) return { action: "keep", kind: "has records", note: "" };
  if (!f.living) return { action: "keep", kind: "fossil or old name", note: "unknown to eBird and iNaturalist" };
  if (f.catalogHidden)
    return { action: "keep", kind: "fossil or old name", note: "hidden by the catalog's extinct rule" };
  return { action: "keep", kind: "unrecorded", note: "no GBIF records under any of its names" };
}
