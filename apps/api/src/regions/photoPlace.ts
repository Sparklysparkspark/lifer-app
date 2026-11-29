// The province or state and country a photo's region sits in, as names for its file's location
// fields (exif.ts), and back again when a library is read. The country is the region with codes
// whose parent has none (a continent), as the checklists find it, preferring one with a two-letter
// eBird code ("CA"); many countries ("Belize", {BLZ}) have only their three-letter code. A
// first-level subdivision's eBird code adds one part ("CA-BC"), and anything deeper (a county,
// "US-NY-061") adds more, so the nearest match is the province. A province shown under its
// continent (home_country_id) is still in its country.
import type { Pool, PoolClient } from "pg";
import type { PhotoPlace } from "../uploads/exif.js";

export async function photoPlaceForRegion(db: Pool | PoolClient, regionId: string | null): Promise<PhotoPlace | null> {
  if (!regionId) return null;
  const res = await db.query<{
    state: string | null;
    country: string | null;
    country_code: string | null;
    country_codes: string[] | null;
  }>(
    `WITH RECURSIVE up AS (
       SELECT id, name, COALESCE(home_country_id, parent_id) AS up_id, ebird_region_code, external_codes, 0 AS depth
         FROM regions WHERE id = $1
       UNION ALL
       SELECT r.id, r.name, COALESCE(r.home_country_id, r.parent_id), r.ebird_region_code, r.external_codes, up.depth + 1
         FROM regions r JOIN up ON r.id = up.up_id WHERE up.depth < 12
     ),
     country AS (
       SELECT up.id, up.name, up.ebird_region_code, up.external_codes, up.depth FROM up
         LEFT JOIN regions p ON p.id = up.up_id
        WHERE COALESCE(up.ebird_region_code ~ '^[A-Z]{2}$', false)
           OR (COALESCE(array_length(up.external_codes, 1), 0) > 0 AND COALESCE(array_length(p.external_codes, 1), 0) = 0)
        ORDER BY COALESCE(up.ebird_region_code ~ '^[A-Z]{2}$', false) DESC, up.depth DESC LIMIT 1
     ),
     state AS (
       SELECT name FROM up WHERE ebird_region_code ~ '^[A-Z]{2}-[A-Z0-9]+$'
          AND depth < COALESCE((SELECT depth FROM country), 99) ORDER BY depth LIMIT 1
     )
     SELECT (SELECT name FROM state) AS state, c.name AS country, c.external_codes AS country_codes,
            CASE WHEN c.ebird_region_code ~ '^[A-Z]{2}$' THEN c.ebird_region_code
                 -- Its provinces' codes start with it: "BZ-CY" is in BZ.
                 ELSE (SELECT left(k.ebird_region_code, 2) FROM regions k
                        WHERE (k.parent_id = c.id OR k.home_country_id = c.id) AND k.ebird_region_code ~ '^[A-Z]{2}-'
                        LIMIT 1) END AS country_code
       FROM (SELECT 1) one LEFT JOIN country c ON true`,
    [regionId],
  );
  const row = res.rows[0];
  if (!row || (!row.state && !row.country)) return null;
  return {
    state: row.state,
    country: row.country,
    countryCode: row.country_code,
    countryCode3: row.country_codes?.find((c) => /^[A-Z]{3}$/.test(c)) ?? null,
  };
}

/** The region a file's location names: its province or state when one under that country has the
 *  name, else the country. The country is found by its code (two or three letters) or name. */
export async function regionForPhotoPlace(
  db: Pick<PoolClient, "query">,
  place: { country: string | null; countryCode: string | null; state: string | null },
): Promise<string | null> {
  const code = place.countryCode?.trim().toUpperCase() ?? "";
  if (!place.country?.trim() && !code) return null;
  const res = await db.query<{ id: string | null }>(
    `WITH RECURSIVE country AS (
       SELECT r.id FROM regions r LEFT JOIN regions p ON p.id = r.parent_id
        WHERE (COALESCE(r.ebird_region_code ~ '^[A-Z]{2}$', false)
               OR (COALESCE(array_length(r.external_codes, 1), 0) > 0 AND COALESCE(array_length(p.external_codes, 1), 0) = 0))
          AND (r.ebird_region_code = $1 OR r.external_codes @> ARRAY[$2]::text[] OR lower(r.name) = lower($3))
        ORDER BY COALESCE(r.ebird_region_code = $1 OR r.external_codes @> ARRAY[$2]::text[], false) DESC, r.id
        LIMIT 1
     ),
     down AS (
       SELECT r.id, r.name, r.ebird_region_code, 1 AS depth FROM regions r JOIN country c
           ON r.parent_id = c.id OR r.home_country_id = c.id
       UNION ALL
       SELECT r.id, r.name, r.ebird_region_code, down.depth + 1 FROM regions r JOIN down ON r.parent_id = down.id
        WHERE down.depth < 3
     )
     SELECT COALESCE(
       (SELECT id FROM down WHERE lower(name) = lower($4)
         ORDER BY COALESCE(ebird_region_code ~ '^[A-Z]{2}-[A-Z0-9]+$', false) DESC, depth LIMIT 1),
       (SELECT id FROM country)) AS id`,
    [
      code.length === 2 ? code : null,
      code.length === 3 ? code : null,
      place.country?.trim() || null,
      place.state?.trim() || null,
    ],
  );
  return res.rows[0]?.id ?? null;
}
