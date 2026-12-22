import type { Pool } from "pg";
import { groupByScientificName, type KeywordMatchedSpecies } from "@lifer/shared";
import { PET_KEYWORD_NAMES, PET_SCIENTIFIC_NAMES } from "@lifer/core/species/pets.js";

export { groupByScientificName, type KeywordMatchedSpecies };

/** Bump whenever the rules for matching a photo to a species change (here, matchByFilename.ts, or
 *  recoverJpeg's tie-breaks): photos an import set aside are tried again with the new rules
 *  (library/setAside.ts). */
export const MATCHER_VERSION = 3;

/** An alias that is really a banding code ("CROW" on Crested Owl), not a name. */
export const CODE_ALIAS_SQL = `a ~ '^[A-Z0-9]{2,8}$'`;

// Shared by reimport.ts and /uploads/inspect. A keyword matches on the scientific name, the
// common name, an alias (common_name_aliases) or a superseded name (species_synonyms, migration
// 053). Exact, case-insensitive lower() equality rather than ILIKE, so a "%" or "_" in a keyword
// isn't a wildcard. Codes (ABA, eBird, and aliases that are codes) match only in their own case:
// "Crow" is a word, "CROW" is Crested Owl. Always returns the species' current names, never the
// matched alias.
export async function matchSpeciesByKeywords(pool: Pool, candidates: string[]): Promise<KeywordMatchedSpecies[]> {
  if (candidates.length === 0) return [];
  const raw = candidates.map((c) => c.trim());
  const lower = raw.map((c) => c.toLowerCase());
  // Pet words ("dog", "cats") only stand in when no keyword names a species itself.
  const pets = lower.flatMap((c) => (Object.hasOwn(PET_KEYWORD_NAMES, c) ? [PET_KEYWORD_NAMES[c].toLowerCase()] : []));
  const res = await pool.query<
    KeywordMatchedSpecies & { by_scientific: boolean; by_pet: boolean; names_hit: string[]; codes_hit: string[] }
  >(
    `SELECT * FROM (
       SELECT s.id, s.scientific_name, s.common_name, s.taxon_class, s.family,
              lower(s.scientific_name) = ANY($1) AS by_scientific,
              ARRAY(SELECT k FROM unnest($1::text[]) k WHERE k = lower(s.scientific_name) OR k = lower(s.common_name)
                OR EXISTS (SELECT 1 FROM unnest(s.common_name_aliases) a WHERE NOT ${CODE_ALIAS_SQL} AND lower(a) = k)
                OR EXISTS (SELECT 1 FROM species_synonyms syn WHERE syn.species_id = s.id AND lower(syn.synonym_name) = k)
              ) AS names_hit,
              ARRAY(SELECT k FROM unnest($2::text[]) k WHERE k = s.aba_code OR k = s.ebird_code
                OR EXISTS (SELECT 1 FROM unnest(s.common_name_aliases) a WHERE ${CODE_ALIAS_SQL} AND a = k)
              ) AS codes_hit,
              lower(s.scientific_name) = ANY($3) AS by_pet
       FROM species s
       -- Cheap candidates first, by primary key: building the arrays for every species is slow.
       WHERE s.id = ANY(ARRAY(
         SELECT c.id FROM species c
          WHERE lower(c.scientific_name) = ANY($1) OR lower(c.common_name) = ANY($1) OR lower(c.scientific_name) = ANY($3)
            OR c.aba_code = ANY($2) OR c.ebird_code = ANY($2)
            OR EXISTS (SELECT 1 FROM unnest(c.common_name_aliases) a WHERE lower(a) = ANY($1) OR a = ANY($2))
         UNION SELECT species_id FROM species_synonyms WHERE lower(synonym_name) = ANY($1)))) m
     WHERE cardinality(names_hit) > 0 OR cardinality(codes_hit) > 0 OR by_pet`,
    [lower, raw, pets],
  );
  // A scientific name settles it: tagged "Red Squirrel, Tamiasciurus hudsonicus" (as Lifer and
  // most tools write a species), the loose common name doesn't add the other red squirrels.
  const scientific = res.rows.filter((r) => r.by_scientific);
  const named = res.rows.filter((r) => r.names_hit.length > 0);
  // A code that is a word of a matched longer name ("CROW" beside "American Crow") is that name,
  // not Crested Owl. A one-word name doesn't count: "PUMA" stays Purple Martin's code beside a
  // Puma. Any other code is another species in the photo ("American Robin, BLJA").
  const nameWords = new Set(
    named.flatMap((r) =>
      r.names_hit.map((k) => k.split(/[^\p{L}\p{N}]+/u)).flatMap((words) => (words.length > 1 ? words : [])),
    ),
  );
  const coded = res.rows.filter(
    (r) => r.names_hit.length === 0 && r.codes_hit.some((c) => !nameWords.has(c.toLowerCase())),
  );
  const found = [...(scientific.length > 0 ? scientific : named), ...coded];
  // Pet words give way only to a wild species ("Gray Wolf, Dogs"), not to another pet ("Dog, Cat").
  const wild = found.some((r) => !PET_SCIENTIFIC_NAMES.includes(r.scientific_name));
  const rows = wild ? found : [...found, ...res.rows.filter((r) => r.by_pet && !found.some((f) => f.id === r.id))];
  return rows.map(({ id, scientific_name, common_name, taxon_class, family }) => ({
    id,
    scientific_name,
    common_name,
    taxon_class,
    family,
  }));
}
