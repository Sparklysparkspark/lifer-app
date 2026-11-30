// Runs only with TEST_DATABASE_URL pointing at a migrated database:
//   TEST_DATABASE_URL=postgres://lifer@127.0.0.1:55432/lifer npx vitest run captiveSuggestions
// Pets, and animals kept in zoos and aquariums, are possible matches in any region, even one whose
// checklist doesn't list them.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "ffffffff-0000-4000-8000-000000000130";
const COUNTRY = "ffffffff-0000-4000-8000-0000000000e1";
const WILD = "ffffffff-0000-4000-8000-0000000000e2";
const NEW_PET = "ffffffff-0000-4000-8000-0000000000e3";
const NEW_ZOO = "ffffffff-0000-4000-8000-0000000000e4";

describe.skipIf(!url)("pet, zoo and aquarium suggestions", () => {
  let db: pg.Pool;
  let petId: string;
  let zooId: string;
  const one = (axis: number) => Array.from({ length: 768 }, (_, i) => (i === axis ? 1 : 0));
  const created: string[] = [];

  async function species(name: string, common: string, newId: string, inatTaxonId: number | null, gbif: number) {
    const existing = await db.query<{ id: string }>(`SELECT id FROM species WHERE scientific_name = $1`, [name]);
    if (existing.rows[0]) return existing.rows[0].id;
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class, inat_taxon_id, reference_photo, reference_credit, reference_license)
       VALUES ($1, $2, $3, $4, 'mammalia', $5, 'https://example.com/x.jpg', 'Test', 'CC0')`,
      [newId, gbif, name, common, inatTaxonId],
    );
    created.push(newId);
    return newId;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = new pg.Pool({ connectionString: url });
    const { EMBEDDING_MODEL_VERSION } = await import("@lifer/core/config.js");
    await species("Testus feralis", "Captive Test Wildcat", WILD, null, 910901);
    petId = await species("Felis catus", "Domestic Cat", NEW_PET, 118552, 910902);
    zooId = await species("Panthera tigris", "Tiger", NEW_ZOO, 41967, 910903);
    for (const [id, axis] of [
      [WILD, 0],
      [petId, 1],
      [zooId, 2],
    ] as const)
      await db.query(
        `INSERT INTO species_reference_embeddings (species_id, embedding, model_version) VALUES ($1, $2, $3)
         ON CONFLICT (species_id) DO UPDATE SET embedding = EXCLUDED.embedding, model_version = EXCLUDED.model_version`,
        [id, one(axis), EMBEDDING_MODEL_VERSION],
      );
    await db.query(
      `INSERT INTO users (id, email, password_hash) VALUES ($1, 'kept@test', 'x') ON CONFLICT DO NOTHING`,
      [USER],
    );
    await db.query(`INSERT INTO regions (id, name, external_codes) VALUES ($1, 'Captivetestland', '{ZZ-CT}')`, [
      COUNTRY,
    ]);
    await db.query(`INSERT INTO region_species (region_id, species_id) VALUES ($1, $2)`, [COUNTRY, WILD]);
  });

  afterAll(async () => {
    await db.query(`DELETE FROM region_species WHERE region_id = $1`, [COUNTRY]);
    await db.query(`DELETE FROM regions WHERE id = $1`, [COUNTRY]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [created]);
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  it("offers a pet and a zoo animal the region's checklist doesn't list", async () => {
    const { rankSpeciesByEmbeddings, CLIP_SPACE, invalidateSuggestionCache } =
      await import("@lifer/core/species/embeddings.js");
    invalidateSuggestionCache();
    const { pool } = await import("@lifer/core/db.js");
    const top = async (axis: number) =>
      (await rankSpeciesByEmbeddings(pool, USER, [one(axis)], COUNTRY, 5, null, CLIP_SPACE))[0]?.id;
    expect(await top(1)).toBe(petId);
    expect(await top(2)).toBe(zooId);
  });
});
