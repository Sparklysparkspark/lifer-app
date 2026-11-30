// Runs only with TEST_DATABASE_URL pointing at a migrated database:
//   TEST_DATABASE_URL=postgres://lifer@127.0.0.1:55432/lifer npx vitest run petSuggestions
// A pet is a possible match in any region, even one whose checklist doesn't list it.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "ffffffff-0000-4000-8000-000000000130";
const COUNTRY = "ffffffff-0000-4000-8000-0000000000e1";
const WILD = "ffffffff-0000-4000-8000-0000000000e2";
const NEW_PET = "ffffffff-0000-4000-8000-0000000000e3";

describe.skipIf(!url)("pet suggestions", () => {
  let db: pg.Pool;
  let petId: string;
  const one = (axis: number) => Array.from({ length: 768 }, (_, i) => (i === axis ? 1 : 0));

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = new pg.Pool({ connectionString: url });
    const { EMBEDDING_MODEL_VERSION } = await import("@lifer/core/config.js");
    const existing = await db.query<{ id: string }>(`SELECT id FROM species WHERE scientific_name = 'Felis catus'`);
    petId = existing.rows[0]?.id ?? NEW_PET;
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class, reference_photo, reference_credit, reference_license)
       VALUES ($1, 910901, 'Testus feralis', 'Pet Test Wildcat', 'mammalia', 'https://example.com/w.jpg', 'Test', 'CC0'),
              ($2, 910902, 'Felis catus', 'Domestic Cat', 'mammalia', 'https://example.com/c.jpg', 'Test', 'CC0')
       ON CONFLICT DO NOTHING`,
      [WILD, petId],
    );
    for (const [id, axis] of [
      [WILD, 0],
      [petId, 1],
    ] as const)
      await db.query(
        `INSERT INTO species_reference_embeddings (species_id, embedding, model_version) VALUES ($1, $2, $3)
         ON CONFLICT (species_id) DO UPDATE SET embedding = EXCLUDED.embedding, model_version = EXCLUDED.model_version`,
        [id, one(axis), EMBEDDING_MODEL_VERSION],
      );
    await db.query(
      `INSERT INTO users (id, email, password_hash) VALUES ($1, 'pets@test', 'x') ON CONFLICT DO NOTHING`,
      [USER],
    );
    await db.query(`INSERT INTO regions (id, name, external_codes) VALUES ($1, 'Pettestland', '{ZZ-PT}')`, [COUNTRY]);
    await db.query(`INSERT INTO region_species (region_id, species_id) VALUES ($1, $2)`, [COUNTRY, WILD]);
  });

  afterAll(async () => {
    await db.query(`DELETE FROM region_species WHERE region_id = $1`, [COUNTRY]);
    await db.query(`DELETE FROM regions WHERE id = $1`, [COUNTRY]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [[WILD, NEW_PET]]);
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  it("offers a pet the region's checklist doesn't list", async () => {
    const { rankSpeciesByEmbeddings, CLIP_SPACE, invalidateSuggestionCache } =
      await import("@lifer/core/species/embeddings.js");
    invalidateSuggestionCache();
    const { pool } = await import("@lifer/core/db.js");
    const suggestions = await rankSpeciesByEmbeddings(pool, USER, [one(1)], COUNTRY, 5, null, CLIP_SPACE);
    expect(suggestions[0]?.id).toBe(petId);
  });
});
