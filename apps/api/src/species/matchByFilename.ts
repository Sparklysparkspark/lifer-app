import path from "node:path";
import type { Pool } from "pg";
import { PET_FILENAME_NAMES } from "@lifer/core/species/pets.js";
import { CODE_ALIAS_SQL, type KeywordMatchedSpecies } from "./matchByKeywords.js";

// Tools separate filename parts with underscores, hyphens, dots or parentheses, so all of that
// becomes plain spaces, e.g. "AMRO_CentralPark_2024-05-01.jpg" -> "AMRO CentralPark 2024 05 01 jpg".
// Padded with spaces so a plain substring check enforces word boundaries without a regex.
function normalizeAndPad(text: string): string {
  const normalized = text
    .replace(/[_\-.()]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized ? ` ${normalized} ` : "";
}

interface NameMatchRow {
  id: string;
  scientific_name: string;
  common_name: string | null;
  taxon_class: string | null;
  family: string | null;
  matched: string;
  matched_len: number;
}

// Best-effort species identification from a file's name and folder name, for files with no
// keyword tags. Deliberately conservative, since a wrong match silently misfiles a photo:
//   1. A standalone token that is an exact ABA or eBird code, in the code's own case: "CROW" is
//      Crested Owl, "Crow" and "crow" are words. A token that is a word of a longer name that also
//      matched isn't a code, so "AMERICAN_CROW" is American Crow.
//   2. A common name, alias or scientific name as a whole word or phrase. Only the longest
//      matching name wins, so "Robin" never beats "American Robin".
export async function matchSpeciesFromFilename(pool: Pool, rawText: string): Promise<KeywordMatchedSpecies[]> {
  const cased = normalizeAndPad(rawText);
  if (!cased.trim()) return [];
  const tokens = cased.trim().split(" ");
  let padded = cased.toLowerCase();
  for (const [name, catalogName] of Object.entries(PET_FILENAME_NAMES))
    padded = padded.replaceAll(` ${name} `, ` ${catalogName.toLowerCase()} `);

  const [commonRes, sciRes, aliasRes] = await Promise.all([
    pool.query<NameMatchRow>(
      `SELECT s.id, s.scientific_name, s.common_name, s.taxon_class, s.family, s.common_name AS matched, length(s.common_name) AS matched_len
       FROM species s
       WHERE s.common_name IS NOT NULL AND position((' ' || lower(s.common_name) || ' ') IN $1) > 0`,
      [padded],
    ),
    pool.query<NameMatchRow>(
      `SELECT s.id, s.scientific_name, s.common_name, s.taxon_class, s.family, s.scientific_name AS matched, length(s.scientific_name) AS matched_len
       FROM species s
       WHERE position((' ' || lower(s.scientific_name) || ' ') IN $1) > 0`,
      [padded],
    ),
    pool.query<NameMatchRow>(
      `SELECT s.id, s.scientific_name, s.common_name, s.taxon_class, s.family, a AS matched, length(a) AS matched_len
       FROM species s, unnest(s.common_name_aliases) a
       WHERE NOT ${CODE_ALIAS_SQL} AND position((' ' || lower(a) || ' ') IN $1) > 0`,
      [padded],
    ),
  ]);
  const allMatches = [...commonRes.rows, ...sciRes.rows, ...aliasRes.rows];

  // Only longer names: a one-word name spelled like a code ("Puma", Purple Martin's PUMA) leaves the code.
  const nameWords = new Set(
    allMatches.map((r) => r.matched.toLowerCase().split(" ")).flatMap((words) => (words.length > 1 ? words : [])),
  );
  const codeTokens = tokens.filter((t) => !nameWords.has(t.toLowerCase()));
  if (codeTokens.length > 0) {
    const codeMatches = await pool.query<KeywordMatchedSpecies>(
      `SELECT DISTINCT s.id, s.scientific_name, s.common_name, s.taxon_class, s.family
       FROM species s
       WHERE s.aba_code = ANY($1) OR s.ebird_code = ANY($1)
          OR EXISTS (SELECT 1 FROM unnest(s.common_name_aliases) a WHERE ${CODE_ALIAS_SQL} AND a = ANY($1))`,
      [codeTokens],
    );
    if (codeMatches.rows.length > 0) return codeMatches.rows;
  }
  if (allMatches.length === 0) return [];

  // One row per species with its longest matching name, then only the species whose match is
  // longest overall, so a shorter name inside a longer real match never wins.
  const bestPerSpecies = new Map<string, NameMatchRow>();
  for (const row of allMatches) {
    const existing = bestPerSpecies.get(row.id);
    if (!existing || row.matched_len > existing.matched_len) bestPerSpecies.set(row.id, row);
  }
  const candidates = [...bestPerSpecies.values()];
  const maxLen = Math.max(...candidates.map((r) => r.matched_len));
  return candidates
    .filter((r) => r.matched_len === maxLen)
    .map(({ id, scientific_name, common_name, taxon_class, family }) => ({
      id,
      scientific_name,
      common_name,
      taxon_class,
      family,
    }));
}

/** The species a photo file's own name and folder name. A RAW or Adjusted folder inside a species
 *  folder (Lifer's own layout) is named for the species above it. */
export function matchSpeciesFromPath(pool: Pool, absolutePath: string): Promise<KeywordMatchedSpecies[]> {
  const dir = path.dirname(absolutePath);
  const folder = path.basename(/^(raws?|adjusted)$/i.test(path.basename(dir)) ? path.dirname(dir) : dir);
  return matchSpeciesFromFilename(pool, `${path.basename(absolutePath, path.extname(absolutePath))} ${folder}`);
}
