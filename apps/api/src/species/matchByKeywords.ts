import type { Pool } from "pg";
import { groupByScientificName, type KeywordMatchedSpecies } from "@lifer/shared";
import { PET_KEYWORD_NAMES } from "@lifer/core/species/pets.js";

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
  const res = await pool.query<KeywordMatchedSpecies & { by_scientific: boolean; by_name: boolean; by_code: boolean }>(
    `SELECT * FROM (
       SELECT DISTINCT s.id, s.scientific_name, s.common_name, s.taxon_class, s.family,
              lower(s.scientific_name) = ANY($1) AS by_scientific,
              (lower(s.scientific_name) = ANY($1)
                OR lower(s.common_name) = ANY($1)
                OR EXISTS (SELECT 1 FROM unnest(s.common_name_aliases) a WHERE NOT ${CODE_ALIAS_SQL} AND lower(a) = ANY($1))
                OR EXISTS (SELECT 1 FROM species_synonyms syn WHERE syn.species_id = s.id AND lower(syn.synonym_name) = ANY($1))
              ) AS by_name,
              (s.aba_code = ANY($2) OR s.ebird_code = ANY($2)
                OR EXISTS (SELECT 1 FROM unnest(s.common_name_aliases) a WHERE ${CODE_ALIAS_SQL} AND a = ANY($2))
              ) AS by_code,
              lower(s.scientific_name) = ANY($3) AS by_pet
       FROM species s) m
     WHERE by_name OR by_code OR by_pet`,
    [lower, raw, pets],
  );
  // A scientific name settles it: tagged "Red Squirrel, Tamiasciurus hudsonicus" (as Lifer and
  // most tools write a species), the loose common name doesn't add the other red squirrels. A name
  // likewise outranks a code.
  const scientific = res.rows.filter((r) => r.by_scientific);
  const named = res.rows.filter((r) => r.by_name);
  const coded = res.rows.filter((r) => r.by_code);
  const rows = [scientific, named, coded, res.rows].find((r) => r.length > 0) ?? [];
  return rows.map(({ id, scientific_name, common_name, taxon_class, family }) => ({
    id,
    scientific_name,
    common_name,
    taxon_class,
    family,
  }));
}
