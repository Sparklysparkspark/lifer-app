import { describe, expect, it } from "vitest";
import { memoryDb, migratedDb } from "./testDb";
import { MIGRATIONS } from "./migrations";
import { applyCaptureChanges, libraryPhotos, photoCount } from "./library";
import { libraryShapes, listCollection } from "./browse";
import { getPhotoModes, setPhotoModes } from "./photoModes";
import type { Db } from "./db";

const cap = (id: string, over = {}) => ({
  id,
  deletedAt: null,
  hiddenAt: null,
  scientificName: "Cygnus olor" as string | null,
  takenAt: "2026-05-01T00:00:00Z",
  tags: [],
  qualityRating: null,
  locationLabel: "Harbour Point",
  regionId: null,
  photo: { id: `p-${id}`, width: 100, height: 80, kind: "image" },
  ...over,
});

const ids = async (db: Db, from: string) =>
  (await db.all<{ id: string }>(`SELECT id FROM ${from} ORDER BY id`)).map((r) => r.id);

/** A store at the version before photo modes. */
async function storeBefore(): Promise<Db> {
  const db = memoryDb();
  for (let v = 0; v < MIGRATIONS.length - 1; v++) await db.exec(MIGRATIONS[v]);
  await db.exec(`PRAGMA user_version = ${MIGRATIONS.length - 1}`);
  return db;
}

async function migrateLast(db: Db) {
  await db.tx(async () => {
    await db.exec(MIGRATIONS[MIGRATIONS.length - 1]);
    await db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  });
}

describe("photo modes store", () => {
  it("keeps every Wildlife photo and every query's answer through the table rebuild", async () => {
    const db = await storeBefore();
    const names = ["Cygnus olor", "Anas acuta", "Grus grus"];
    await db.tx(async () => {
      for (const n of names) await db.run("INSERT INTO species (scientific_name, taxon_class) VALUES (?, 'aves')", [n]);
      for (let i = 0; i < 1000; i++)
        await db.run(
          "INSERT INTO captures (id, photo_id, scientific_name, taken_at, rating, raw, lat) VALUES (?, ?, ?, ?, ?, ?, ?)",
          [`c${i}`, `p${i}`, names[i % 3], `2026-0${1 + (i % 9)}-1${i % 9}T00:00:00Z`, i % 5, i % 7 ? null : "only", i],
        );
      await db.run("INSERT INTO marks (scientific_name, state, local_at) VALUES ('Anas acuta', 'collected', 'x')");
    });
    const read = async () => ({
      shapes: await libraryShapes(db, {}),
      rated: await libraryShapes(db, { sort: "rating", raw: "hide" }),
      collection: await listCollection(db, null),
      count: await photoCount(db),
      rows: await db.all("SELECT * FROM captures ORDER BY id"),
    });
    const before = await read();
    await migrateLast(db);
    const after = await read();
    expect(after.shapes).toEqual(before.shapes);
    expect(after.rated).toEqual(before.rated);
    expect(after.collection).toEqual(before.collection);
    expect(after.count).toBe(1000);
    expect(after.rows).toEqual(before.rows.map((r) => ({ ...(r as object), domain: "wildlife" })));
    expect((await db.get<{ user_version: number }>("PRAGMA user_version"))?.user_version).toBe(MIGRATIONS.length);
    expect(await getPhotoModes(db)).toEqual(["wildlife"]);
  });

  it("leaves the old table as it was when the rebuild fails part way", async () => {
    const db = await storeBefore();
    await db.run("INSERT INTO captures (id, scientific_name) VALUES ('c1', 'Cygnus olor')");
    await db.exec("CREATE TABLE library_captures (x)"); // makes the migration's view creation fail
    await expect(migrateLast(db)).rejects.toThrow();
    expect(await db.all("SELECT name FROM sqlite_master WHERE name = 'captures_all'")).toHaveLength(0);
    expect(await db.get("SELECT type FROM sqlite_master WHERE name = 'captures'")).toEqual({ type: "table" });
    expect(await ids(db, "captures")).toEqual(["c1"]);
  });

  it("stores a photo outside Wildlife with no species, shown only once its mode is on", async () => {
    const db = await migratedDb();
    await applyCaptureChanges(db, [cap("w1"), cap("g1", { scientificName: null, domain: "general" })], []);
    expect(await ids(db, "captures_all")).toEqual(["g1", "w1"]);
    expect(await ids(db, "captures")).toEqual(["w1"]);
    expect(await ids(db, "library_captures")).toEqual(["w1"]);
    expect(await db.all("SELECT scientific_name FROM species")).toEqual([{ scientific_name: "Cygnus olor" }]);
    expect((await libraryPhotos(db)).map((p) => p.photoId)).toEqual(["p-w1"]);

    await setPhotoModes(db, ["general", "wildlife"]);
    expect(await ids(db, "library_captures")).toEqual(["g1", "w1"]);
    await setPhotoModes(db, ["general"]);
    expect(await ids(db, "library_captures")).toEqual(["g1"]);
    expect(await ids(db, "captures")).toEqual(["w1"]);

    await applyCaptureChanges(db, [], ["g1"]);
    expect(await ids(db, "captures_all")).toEqual(["w1"]);
  });

  it("writes through the Wildlife view as before", async () => {
    const db = await migratedDb();
    await db.run(
      "INSERT INTO captures (id, photo_id, scientific_name, taken_at) VALUES ('c1', 'p1', 'Cygnus olor', NULL)",
    );
    expect(await db.get("SELECT domain, tags, hidden, kind FROM captures_all WHERE id = 'c1'")).toEqual({
      domain: "wildlife",
      tags: "[]",
      hidden: 0,
      kind: "image",
    });
    await db.run("UPDATE captures SET rating = 4 WHERE id = 'c1'");
    expect(await db.get("SELECT rating FROM captures_all WHERE id = 'c1'")).toEqual({ rating: 4 });
    await db.run("DELETE FROM captures WHERE id = 'c1'");
    expect(await ids(db, "captures_all")).toEqual([]);
  });

  it("keeps the modes it has when sent none it knows", async () => {
    const db = await migratedDb();
    await setPhotoModes(db, ["vehicles", "teleport"]);
    expect(await getPhotoModes(db)).toEqual(["vehicles"]);
    await setPhotoModes(db, ["teleport"]);
    await setPhotoModes(db, []);
    expect(await getPhotoModes(db)).toEqual(["vehicles"]);
  });
});
