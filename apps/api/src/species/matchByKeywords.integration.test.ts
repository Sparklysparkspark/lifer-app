// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { matchSpeciesByKeywords } from "./matchByKeywords.js";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("matchSpeciesByKeywords", () => {
  let db: pg.Pool;
  const cleanup = () => db.query(`DELETE FROM species WHERE scientific_name LIKE 'Zzkw %'`);

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO species (gbif_key, scientific_name, common_name, common_name_aliases, taxon_class) VALUES
         (-9101, 'Zzkw americana', 'Zzkw American Red Squirrel', '{}', 'mammalia'),
         (-9102, 'Zzkw vulgaris', 'Zzkw Eurasian Red Squirrel', '{"Zzkw Red Squirrel"}', 'mammalia'),
         (-9103, 'Zzkw palliatus', 'Zzkw Red Bush Squirrel', '{"Zzkw Red Squirrel"}', 'mammalia')`,
    );
  });

  afterAll(async () => {
    await cleanup();
    await db.end();
  });

  const names = async (keywords: string[]) =>
    (await matchSpeciesByKeywords(db, keywords)).map((r) => r.scientific_name).sort();

  it("lets a scientific name settle a loose common name beside it", async () => {
    expect(await names(["Zzkw Red Squirrel", "Zzkw americana"])).toEqual(["Zzkw americana"]);
  });

  it("still lists every species a common name alone could be", async () => {
    expect(await names(["Zzkw Red Squirrel"])).toEqual(["Zzkw palliatus", "Zzkw vulgaris"]);
  });
});
