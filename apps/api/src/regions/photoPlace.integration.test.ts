// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// A photo's region becomes province and country names for its file, and those names find the
// region again when the library is read, for countries with a two-letter eBird code and without.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { photoPlaceForRegion, regionForPhotoPlace } from "./photoPlace.js";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("photo place round trip", () => {
  let db: pg.Pool;
  const ids: Record<string, string> = {};
  const add = async (key: string, name: string, parent: string | null, ebird: string | null, codes: string[]) => {
    const res = await db.query<{ id: string }>(
      `INSERT INTO regions (name, parent_id, ebird_region_code, external_codes) VALUES ($1, $2, $3, $4) RETURNING id`,
      [name, parent ? ids[parent] : null, ebird, codes],
    );
    ids[key] = res.rows[0].id;
  };

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    await db.query(`DELETE FROM regions WHERE name LIKE 'Zzpp %'`);
    await add("continent", "Zzpp Continent", null, null, []);
    // Like Canada: a two-letter code, a province under a vernacular group.
    await add("canada", "Zzpp Canada", "continent", "QX", ["QXZ"]);
    await add("west", "Zzpp West", "canada", null, []);
    await add("bc", "Zzpp Columbia", "west", "QX-BC", ["QXZ.2_1"]);
    // Like Belize: only a three-letter code, and a district sharing the country's name.
    await add("belize", "Zzpp Belize", "continent", null, ["QYZ"]);
    await add("belizeDistrict", "Zzpp Belize", "belize", "QY-BZ", ["QY-BZ"]);
    await add("cayo", "Zzpp Cayo", "belize", "QY-CY", ["QY-CY"]);
  });

  afterAll(async () => {
    await db.query(`DELETE FROM regions WHERE name LIKE 'Zzpp %'`);
    await db.end();
  });

  it("names a province and its country, codes included", async () => {
    expect(await photoPlaceForRegion(db, ids.bc)).toEqual({
      state: "Zzpp Columbia",
      country: "Zzpp Canada",
      countryCode: "QX",
      countryCode3: "QXZ",
    });
  });

  it("names a country without a two-letter eBird code, taking it from its provinces", async () => {
    expect(await photoPlaceForRegion(db, ids.cayo)).toEqual({
      state: "Zzpp Cayo",
      country: "Zzpp Belize",
      countryCode: "QY",
      countryCode3: "QYZ",
    });
    expect((await photoPlaceForRegion(db, ids.belize))?.country).toBe("Zzpp Belize");
  });

  it("finds the region again from the names", async () => {
    for (const key of ["bc", "cayo", "canada", "belize"]) {
      const place = (await photoPlaceForRegion(db, ids[key]))!;
      expect(await regionForPhotoPlace(db, place), key).toBe(ids[key]);
    }
  });

  it("finds the country by name or a three-letter code, and ignores an unknown province", async () => {
    expect(await regionForPhotoPlace(db, { country: "zzpp belize", countryCode: null, state: null })).toBe(ids.belize);
    expect(await regionForPhotoPlace(db, { country: null, countryCode: "QYZ", state: "Zzpp Cayo" })).toBe(ids.cayo);
    expect(await regionForPhotoPlace(db, { country: "Zzpp Canada", countryCode: null, state: "Nowhere" })).toBe(
      ids.canada,
    );
    expect(await regionForPhotoPlace(db, { country: "Zzpp Atlantis", countryCode: null, state: null })).toBeNull();
  });
});
