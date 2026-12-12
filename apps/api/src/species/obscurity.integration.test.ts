// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Obscure and Ghost by occurrence count: a 0 count is no data, and a species on many country
// checklists is never rare by count, since stale GBIF keys leave common species with tiny counts.

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { obscureSpeciesSql, WIDELY_LISTED_COLUMN_SQL, WIDELY_LISTED_MIN_COUNTRIES } from "./obscurity.js";

const url = process.env.TEST_DATABASE_URL;
const USER = "ffffffff-0000-4000-8000-0000000002a1";
const PREFIX = "ffffffff-0000-4000-8000-0000000002";
const CONTINENT = `${PREFIX}a0`;
const COUNTRIES = Array.from({ length: WIDELY_LISTED_MIN_COUNTRIES }, (_, i) => `${PREFIX}b${i}`);
// Province of the first country, so province rows don't count as countries.
const PROVINCES = Array.from({ length: WIDELY_LISTED_MIN_COUNTRIES }, (_, i) => `${PREFIX}d${i}`);
const WIDE = `${PREFIX}c1`; // count 5, on every country
const RARE = `${PREFIX}c2`; // count 5, on one country and many of its provinces
const ZERO = `${PREFIX}c3`; // count 0, on one country
const VAGRANT = `${PREFIX}c4`; // count 5, a vagrant everywhere
const UNPHOTOGRAPHED = `${PREFIX}c5`; // count 5000, no catalog photo
const THUMB_ONLY = `${PREFIX}c6`; // count 50, a pack thumbnail but no catalog photo
const BARE = `${PREFIX}c7`; // count 50, no photo of any kind
const PHOTO_RULE = [UNPHOTOGRAPHED, THUMB_ONLY, BARE];

describe.skipIf(!url)("obscure and Ghost by occurrence count", () => {
  let db: pg.Pool;

  async function cleanup() {
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [[WIDE, RARE, ZERO, VAGRANT, ...PHOTO_RULE]]);
    await db.query(`DELETE FROM regions WHERE id = ANY($1)`, [[...PROVINCES, ...COUNTRIES]]);
    await db.query(`DELETE FROM regions WHERE id = $1`, [CONTINENT]);
  }

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'obscurity@test', 'x')`, [USER]);
    await db.query(`INSERT INTO regions (id, name) VALUES ($1, 'Zzcontinent Obscurity')`, [CONTINENT]);
    for (const [i, id] of COUNTRIES.entries())
      await db.query(`INSERT INTO regions (id, name, parent_id, external_codes) VALUES ($1, $2, $3, $4)`, [
        id,
        `Zzcountry Obscurity ${i}`,
        CONTINENT,
        [`ZO${i}`],
      ]);
    for (const [i, id] of PROVINCES.entries())
      await db.query(`INSERT INTO regions (id, name, parent_id, external_codes) VALUES ($1, $2, $3, $4)`, [
        id,
        `Zzprovince Obscurity ${i}`,
        COUNTRIES[0],
        [`ZO0-${i}`],
      ]);
    for (const [i, [id, count]] of (
      [
        [WIDE, 5],
        [RARE, 5],
        [ZERO, 0],
        [VAGRANT, 5],
      ] as const
    ).entries()) {
      await db.query(
        `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class, reference_photo, reference_credit, reference_license, sort_order)
         VALUES ($1, $2, $3, $4, 'aves', 'http://x/y.jpg', 'Test', 'cc0', $5)`,
        [id, 913000 + i, `Obscurus species${i}`, `Obscurity Bird ${i}`, 913000 + i],
      );
      await db.query(
        `INSERT INTO species_traits (species_id, occurrence_count, source_attribution) VALUES ($1, $2, 'test')`,
        [id, count],
      );
    }
    for (const c of COUNTRIES) {
      await db.query(`INSERT INTO region_species (region_id, species_id) VALUES ($1, $2)`, [c, WIDE]);
      await db.query(`INSERT INTO region_species (region_id, species_id, is_vagrant) VALUES ($1, $2, true)`, [
        c,
        VAGRANT,
      ]);
    }
    for (const r of [COUNTRIES[0], ...PROVINCES])
      await db.query(`INSERT INTO region_species (region_id, species_id) VALUES ($1, $2)`, [r, RARE]);
    await db.query(`INSERT INTO region_species (region_id, species_id) VALUES ($1, $2)`, [COUNTRIES[0], ZERO]);
  });

  afterAll(async () => {
    await cleanup();
    await db.end();
  });

  it("hides only the genuinely rare species, and flags only it as widely unlisted", async () => {
    const res = await db.query<{ id: string; obscure: boolean; widely_listed: boolean }>(
      `SELECT s.id, ${obscureSpeciesSql(60)} AS obscure, ${WIDELY_LISTED_COLUMN_SQL} AS widely_listed
       FROM species s LEFT JOIN species_traits t ON t.species_id = s.id WHERE s.id = ANY($1)`,
      [[WIDE, RARE, ZERO, VAGRANT]],
    );
    const byId = new Map(res.rows.map((r) => [r.id, r]));
    expect(byId.get(WIDE)).toMatchObject({ obscure: false, widely_listed: true });
    expect(byId.get(RARE)).toMatchObject({ obscure: true, widely_listed: false });
    expect(byId.get(ZERO)).toMatchObject({ obscure: false, widely_listed: false });
    expect(byId.get(VAGRANT)).toMatchObject({ obscure: true, widely_listed: false });
  });

  it("snapshots Ghost on collect with the same rule", async () => {
    await db.query(
      `INSERT INTO user_species (user_id, species_id, state, first_collected)
       SELECT $1, unnest($2::uuid[]), 'collected', now()`,
      [USER, [WIDE, RARE, ZERO]],
    );
    const res = await db.query<{ species_id: string; was_ghost_when_collected: boolean }>(
      `SELECT species_id, was_ghost_when_collected FROM user_species WHERE user_id = $1`,
      [USER],
    );
    const byId = new Map(res.rows.map((r) => [r.species_id, r.was_ghost_when_collected]));
    expect(byId.get(RARE)).toBe(true);
    expect(byId.get(WIDE)).toBe(false);
    expect(byId.get(ZERO)).toBe(false);
  });

  it("snapshots a species without a catalog photo as Ghost only by the app's rule", async () => {
    for (const [i, [id, count, thumb]] of (
      [
        [UNPHOTOGRAPHED, 5000, null],
        [THUMB_ONLY, 50, "/thumbs/x.webp"],
        [BARE, 50, null],
      ] as const
    ).entries()) {
      await db.query(
        `INSERT INTO species (id, gbif_key, scientific_name, taxon_class, reference_thumb_path) VALUES ($1, $2, $3, 'aves', $4)`,
        [id, 913100 + i, `Obscurus nudus${i}`, thumb],
      );
      await db.query(
        `INSERT INTO species_traits (species_id, occurrence_count, source_attribution) VALUES ($1, $2, 'test')`,
        [id, count],
      );
    }
    await db.query(
      `INSERT INTO user_species (user_id, species_id, state, first_collected)
       SELECT $1, unnest($2::uuid[]), 'collected', now()`,
      [USER, PHOTO_RULE],
    );
    const res = await db.query<{ species_id: string; was_ghost_when_collected: boolean }>(
      `SELECT species_id, was_ghost_when_collected FROM user_species WHERE user_id = $1 AND species_id = ANY($2)`,
      [USER, PHOTO_RULE],
    );
    const byId = new Map(res.rows.map((r) => [r.species_id, r.was_ghost_when_collected]));
    expect(byId.get(UNPHOTOGRAPHED)).toBe(false);
    expect(byId.get(THUMB_ONLY)).toBe(false);
    expect(byId.get(BARE)).toBe(true);
  });
});
