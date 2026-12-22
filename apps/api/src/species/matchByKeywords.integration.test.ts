// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { matchSpeciesByKeywords } from "./matchByKeywords.js";
import { matchSpeciesFromFilename } from "./matchByFilename.js";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("matchSpeciesByKeywords", () => {
  let db: pg.Pool;
  const cleanup = () => db.query(`DELETE FROM species WHERE gbif_key BETWEEN -9114 AND -9101`);

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO species (gbif_key, scientific_name, common_name, common_name_aliases, taxon_class) VALUES
         (-9101, 'Zzkw americana', 'Zzkw American Red Squirrel', '{}', 'mammalia'),
         (-9102, 'Zzkw vulgaris', 'Zzkw Eurasian Red Squirrel', '{"Zzkw Red Squirrel"}', 'mammalia'),
         (-9103, 'Zzkw palliatus', 'Zzkw Red Bush Squirrel', '{"Zzkw Red Squirrel"}', 'mammalia')`,
    );
    // Real names, since the bugs were about real words: codes that are words ("CROW", "miller")
    // and an epithet shared across genera ("familiaris").
    await db.query(
      `INSERT INTO species (gbif_key, scientific_name, common_name, common_name_aliases, taxon_class, aba_code, ebird_code) VALUES
         (-9104, 'Lophostrix cristata', 'Crested Owl', '{CROW}', 'aves', 'CROW', 'creowl1'),
         (-9105, 'Corvus brachyrhynchos', 'American Crow', '{"Common Crow"}', 'aves', 'AMCR', 'amecro'),
         (-9106, 'Acrocephalus familiaris', 'Millerbird', '{"Nihoa Millerbird"}', 'aves', 'MILL', 'miller'),
         (-9107, 'Canis familiaris', 'Domestic Dog', '{}', 'mammalia', NULL, NULL),
         (-9108, 'Felis catus', 'Domestic Cat', '{Cat}', 'mammalia', NULL, NULL),
         (-9109, 'Panthera leo', 'Lion', '{}', 'mammalia', NULL, NULL),
         (-9110, 'Canis latrans', 'Coyote', '{}', 'mammalia', NULL, NULL),
         (-9111, 'Turdus migratorius', 'American Robin', '{}', 'aves', 'AMRO', 'amerob'),
         (-9112, 'Cyanocitta cristata', 'Blue Jay', '{}', 'aves', 'BLJA', 'blujay'),
         (-9113, 'Puma concolor', 'Mountain Lion', '{Puma}', 'mammalia', NULL, NULL),
         (-9114, 'Progne subis', 'Purple Martin', '{}', 'aves', 'PUMA', 'purmar')`,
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

  it("never matches a bare epithet, or a binomial whose genus differs, to another genus", async () => {
    expect(await names(["familiaris"])).toEqual([]);
    expect(await names(["Acrocephalus"])).toEqual([]);
    expect(await names(["German Shepherd", "Canis lupus familiaris"])).toEqual(["Canis familiaris"]);
    expect(await names(["Canis familiaris"])).toEqual(["Canis familiaris"]);
  });

  it("matches codes only in their own case", async () => {
    expect(await names(["Crow"])).toEqual([]);
    expect(await names(["Miller"])).toEqual([]);
    expect(await names(["CROW"])).toEqual(["Lophostrix cristata"]);
    expect(await names(["amecro"])).toEqual(["Corvus brachyrhynchos"]);
  });

  it("lets a name outrank a code", async () => {
    expect(await names(["American Crow", "CROW"])).toEqual(["Corvus brachyrhynchos"]);
    // A one-word name doesn't swallow a code spelled the same: both stay, as a clash.
    expect(await names(["PUMA"])).toEqual(["Progne subis", "Puma concolor"]);
    // Two pets in one photo keep both, though only Cat is a catalog alias.
    expect(await names(["Dog", "Cat"])).toEqual(["Canis familiaris", "Felis catus"]);
  });

  it("keeps a code for another species beside a name", async () => {
    expect(await names(["American Robin", "BLJA"])).toEqual(["Cyanocitta cristata", "Turdus migratorius"]);
  });

  it("files a photo tagged Dog under Domestic Dog", async () => {
    expect(await names(["Dog"])).toEqual(["Canis familiaris"]);
  });

  it("lets a real species outrank a pet word beside it", async () => {
    expect(await names(["Lion", "Cats"])).toEqual(["Panthera leo"]);
    expect(await names(["Dog", "Coyote"])).toEqual(["Canis latrans"]);
    expect(await names(["constructor", "__proto__"])).toEqual([]);
  });

  describe("file and folder names", () => {
    const fromName = async (text: string) =>
      (await matchSpeciesFromFilename(db, text)).map((r) => r.scientific_name).sort();

    it("names the crow, not the owl whose code is CROW", async () => {
      expect(await fromName("IMG_0412 American Crow")).toEqual(["Corvus brachyrhynchos"]);
      expect(await fromName("crow_01 Crow")).toEqual([]);
      expect(await fromName("CROW_2024-05-01")).toEqual(["Lophostrix cristata"]);
      // An all-caps name is still a name: CROW here is a word of American Crow, not a code.
      expect(await fromName("AMERICAN_CROW_0001")).toEqual(["Corvus brachyrhynchos"]);
      expect(await fromName("AMCR_0001")).toEqual(["Corvus brachyrhynchos"]);
      // A one-word name spelled like a code leaves the code: PUMA is Purple Martin.
      expect(await fromName("PUMA_0001")).toEqual(["Progne subis"]);
    });

    it("leaves a dog in a folder named for a person or place alone", async () => {
      expect(await fromName("DSC_1001 Miller Park")).toEqual([]);
      expect(await fromName("Rex German Shepherd familiaris")).toEqual([]);
      expect(await fromName("Rex Canis lupus familiaris")).toEqual(["Canis familiaris"]);
    });
  });
});
