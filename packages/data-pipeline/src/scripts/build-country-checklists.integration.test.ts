// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database:
//   TEST_DATABASE_URL=postgres://lifer@127.0.0.1:54329/lifer_test npx vitest run build-country-checklists
// A country's list is its provinces' lists together, plus its own records outside every province.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
});

vi.mock("../regions/inatChecklist.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  matchedSpeciesIdsForRegion: async () => null,
}));

const url = process.env.TEST_DATABASE_URL;

afterAll(async () => {
  if (!url) return;
  const { pool } = await import("@lifer/core/db.js");
  await pool.end();
});

const id = (n: number) => `99000200-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [WORLD, CONTINENT, COUNTRY, PROVINCE] = [1, 2, 3, 4].map(id);
// One the province still has, one every province dropped, one only the country's own records have.
const [KEPT, DROPPED, OWN] = [11, 12, 13].map(id);

describe.skipIf(!url)("build-country-checklists", () => {
  const db = new pg.Pool({ connectionString: url });
  const cleanup = async () => {
    await db.query(`DELETE FROM regions WHERE id = ANY($1)`, [[PROVINCE, COUNTRY, CONTINENT, WORLD]]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [[KEPT, DROPPED, OWN]]);
  };

  beforeAll(async () => {
    await cleanup();
    await db.query(`INSERT INTO regions (id, name) VALUES ($1, 'Checkworld')`, [WORLD]);
    await db.query(`INSERT INTO regions (id, name, parent_id) VALUES ($1, 'Checkcontinent', $2)`, [CONTINENT, WORLD]);
    await db.query(`INSERT INTO regions (id, name, parent_id) VALUES ($1, 'Checkland', $2)`, [COUNTRY, CONTINENT]);
    await db.query(
      `INSERT INTO regions (id, name, parent_id, occurrence_computed_at) VALUES ($1, 'Checkprovince', $2, now())`,
      [PROVINCE, COUNTRY],
    );
    for (const [i, sid] of [KEPT, DROPPED, OWN].entries())
      await db.query(`INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, $2, $3, 'aves')`, [
        sid,
        990200 + i,
        `Checkia ${i}`,
      ]);
    await db.query(
      `INSERT INTO region_species (region_id, species_id, local_frequency, evidence_source) VALUES ($1, $2, 50, NULL)`,
      [PROVINCE, KEPT],
    );
    await db.query(
      `INSERT INTO region_species (region_id, species_id, local_frequency, evidence_source) VALUES
         ($1, $2, 50, 'provinces'), ($1, $3, 300, 'provinces'), ($1, $4, 40, 'country')`,
      [COUNTRY, KEPT, DROPPED, OWN],
    );
  });

  afterAll(async () => {
    await cleanup();
    await db.end();
  });

  it("drops a species every province dropped, and keeps the country's own records", async () => {
    const { buildCountryChecklist } = await import("./build-country-checklists.js");
    const r = await buildCountryChecklist({ id: COUNTRY, name: "Checkland" }, true);
    expect(r).toMatchObject({ fromProvinces: 1, keptOwn: 1, after: 2 });
    const rows = await db.query<{ species_id: string; evidence_source: string }>(
      `SELECT species_id, evidence_source FROM region_species WHERE region_id = $1 ORDER BY species_id`,
      [COUNTRY],
    );
    expect(rows.rows).toEqual([
      { species_id: KEPT, evidence_source: "provinces" },
      { species_id: OWN, evidence_source: "country" },
    ]);
  });
});
