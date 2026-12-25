// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Named face regions from files and from a Lightroom catalogue become a Sports photo's players.
// Names, teams and paths are invented; the images are synthetic.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000f06";

const sidecar = (name: string) => `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
 <rdf:Description rdf:about="" xmlns:mwg-rs="http://www.metadataworkinggroup.com/schemas/regions/"
  xmlns:stArea="http://ns.adobe.com/xmp/sType/Area#" xmlns:stDim="http://ns.adobe.com/xap/1.0/sType/Dimensions#">
  <mwg-rs:Regions rdf:parseType="Resource"><mwg-rs:AppliedToDimensions stDim:w="48" stDim:h="32" stDim:unit="pixel"/>
   <mwg-rs:RegionList><rdf:Bag>
    <rdf:li rdf:parseType="Resource"><mwg-rs:Area stArea:x="0.5" stArea:y="0.4" stArea:w="0.1" stArea:h="0.2" stArea:unit="normalized"/><mwg-rs:Name>${name}</mwg-rs:Name><mwg-rs:Type>Face</mwg-rs:Type></rdf:li>
    <rdf:li rdf:parseType="Resource"><mwg-rs:Area stArea:x="0.2" stArea:y="0.2" stArea:w="0.1" stArea:h="0.2" stArea:unit="normalized"/><mwg-rs:Type>Face</mwg-rs:Type></rdf:li>
   </rdf:Bag></mwg-rs:RegionList></mwg-rs:Regions>
 </rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

describe.skipIf(!url)("face regions as players", () => {
  let db: pg.Pool;
  let dir: string;
  let reimport: typeof import("../library/reimport.js");
  let sources: typeof import("../captures/tagSources.js");
  let catalog: typeof import("../integrations/lightroom/catalog.js");

  const tagsOf = async (id: string) =>
    (await db.query<{ tags: string[] }>(`SELECT tags FROM captures_all WHERE id = $1`, [id])).rows[0].tags;
  const rowsOf = async (id: string) =>
    (
      await db.query<{ tag: string; source: string; region: number[] | null }>(
        `SELECT tag, source, region FROM capture_tag_sources WHERE capture_id = $1 ORDER BY source, tag`,
        [id],
      )
    ).rows;

  async function cleanup() {
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
  }

  async function capture(domain: string, ref: string) {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at) VALUES ($1, $2, $3, '2026-03-14T10:00:00Z') RETURNING id`,
      [USER, domain, ref],
    );
    await db.query(
      `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, 'raw', 'path', $3, false, $3, 1)`,
      [USER, c.rows[0].id, ref],
    );
    return c.rows[0].id;
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-face-regions-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = path.join(dir, "library");
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    db = new pg.Pool({ connectionString: url });
    reimport = await import("../library/reimport.js");
    sources = await import("../captures/tagSources.js");
    catalog = await import("../integrations/lightroom/catalog.js");
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'faces@test', 'x', '{sports,general}')`,
      [USER],
    );
  }, 60_000);

  afterAll(async () => {
    if (db) {
      await cleanup();
      await db.end();
    }
    const { closeExiftool } = await import("../uploads/exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  async function photo(name: string, red: number, player: string) {
    const file = path.join(dir, "Card", name);
    mkdirSync(path.dirname(file), { recursive: true });
    await sharp({ create: { width: 48, height: 32, channels: 3, background: { r: red, g: 40, b: 40 } } })
      .jpeg()
      .toFile(file);
    writeFileSync(file.replace(/\.jpg$/, ".xmp"), sidecar(player));
    return file;
  }

  it("a Sports import takes named faces as confirmed players with their boxes; General keeps none", async () => {
    const sports = await reimport.recoverJpeg(
      USER,
      await photo("game.jpg", 10, "Sam Lee"),
      null,
      false,
      false,
      undefined,
      null,
      null,
      "sports",
    );
    const general = await reimport.recoverJpeg(
      USER,
      await photo("park.jpg", 90, "Sam Lee"),
      null,
      false,
      false,
      undefined,
      null,
      null,
      "general",
    );
    if (sports.status !== "recovered" || general.status !== "recovered") throw new Error("not imported");

    expect(await tagsOf(sports.captureId)).toEqual(["Player|Sam Lee"]);
    const [row] = await rowsOf(sports.captureId);
    expect(row).toMatchObject({ tag: "Player|Sam Lee", source: "file" });
    expect(row.region!.map((v) => Number(v.toFixed(3)))).toEqual([0.45, 0.3, 0.1, 0.2]);
    expect(await tagsOf(general.captureId)).toEqual([]);
    expect(await rowsOf(general.captureId)).toEqual([]);
  });

  it("a re-read after a rename replaces only the file's player and keeps the user's own", async () => {
    const id = await capture("sports", "/Volumes/Archive A/rename.jpg");
    await db.query(`INSERT INTO players (user_id, name) VALUES ($1, 'Riley Moss')`, [USER]);
    await sources.applyFaceNames(USER, id, sources.FILE_SOURCE, [{ name: "Sam Lee" }]);
    await db.query(`UPDATE captures_all SET tags = tags || '{Player|Jo Park}' WHERE id = $1`, [id]);
    // A typed name with other letter case takes the player's spelling; a name that can't be a tag is dropped.
    await sources.applyFaceNames(USER, id, sources.FILE_SOURCE, [{ name: "riley moss" }, { name: "A|B" }]);
    expect(await tagsOf(id)).toEqual(["Player|Jo Park", "Player|Riley Moss"]);
    expect((await rowsOf(id)).map((r) => r.tag)).toEqual(["Player|Riley Moss"]);
  });

  it("Lightroom's confirmed named faces become players, turned with the photo, and a re-read changes nothing", async () => {
    const sportsId = await capture("sports", "/Volumes/Archive A/2026/IMG_0001.CR3");
    const generalId = await capture("general", "/Volumes/Archive A/2026/IMG_0002.CR3");
    const file = path.join(dir, "faces.lrcat");
    const lr = new DatabaseSync(file);
    lr.exec(`
      CREATE TABLE AgLibraryRootFolder (id_local INTEGER PRIMARY KEY, absolutePath TEXT, name TEXT);
      CREATE TABLE AgLibraryFolder (id_local INTEGER PRIMARY KEY, pathFromRoot TEXT, rootFolder INTEGER);
      CREATE TABLE AgLibraryFile (id_local INTEGER PRIMARY KEY, baseName TEXT, extension TEXT, folder INTEGER);
      CREATE TABLE Adobe_images (id_local INTEGER PRIMARY KEY, rating REAL, pick REAL, colorLabels TEXT,
        captureTime TEXT, rootFile INTEGER, masterImage INTEGER, orientation TEXT);
      CREATE TABLE AgHarvestedExifMetadata (id_local INTEGER PRIMARY KEY, image INTEGER, gpsLatitude REAL, gpsLongitude REAL);
      CREATE TABLE AgLibraryIPTC (id_local INTEGER PRIMARY KEY, image INTEGER, caption TEXT);
      CREATE TABLE AgLibraryKeyword (id_local INTEGER PRIMARY KEY, name TEXT, parent INTEGER, keywordType TEXT);
      CREATE TABLE AgLibraryKeywordImage (id_local INTEGER PRIMARY KEY, image INTEGER, tag INTEGER);
      CREATE TABLE AgLibraryCollection (id_local INTEGER PRIMARY KEY, name TEXT, parent INTEGER, creationId TEXT);
      CREATE TABLE AgLibraryCollectionContent (id_local INTEGER PRIMARY KEY, collection INTEGER, content TEXT, owningModule TEXT);
      CREATE TABLE AgLibraryCollectionImage (id_local INTEGER PRIMARY KEY, collection INTEGER, image INTEGER);
      CREATE TABLE AgLibraryFace (id_local INTEGER PRIMARY KEY, image INTEGER, tl_x REAL, tl_y REAL, br_x REAL, br_y REAL,
        imageOrientation TEXT, ignored INTEGER);
      CREATE TABLE AgLibraryKeywordFace (id_local INTEGER PRIMARY KEY, face INTEGER, tag INTEGER, userPick INTEGER, userReject INTEGER);
      INSERT INTO AgLibraryRootFolder VALUES (1, '/Volumes/Archive A/', 'Archive A');
      INSERT INTO AgLibraryFolder VALUES (1, '2026/', 1);
      INSERT INTO AgLibraryFile VALUES (1, 'IMG_0001', 'CR3', 1), (2, 'IMG_0002', 'CR3', 1);
      -- Turned a quarter clockwise in Lightroom after its faces were found.
      INSERT INTO Adobe_images VALUES (1, NULL, 0, NULL, '2026-03-14T10:00:00', 1, NULL, 'BC'),
                                      (2, NULL, 0, NULL, '2026-03-14T10:00:00', 2, NULL, 'AB');
      INSERT INTO AgLibraryKeyword VALUES (1, NULL, NULL, NULL), (2, 'Sam Lee', 1, 'person'), (3, 'Pat Ito', 1, 'person'),
        (4, 'Guess Person', 1, 'person'), (5, 'Ignored Person', 1, 'person'), (6, 'Jo Park', 1, 'person'), (7, 'dusk', 1, NULL);
      INSERT INTO AgLibraryKeywordImage VALUES (1, 1, 2), (2, 1, 6), (3, 1, 7), (4, 2, 2);
      INSERT INTO AgLibraryFace VALUES (1, 1, 0.4, 0.3, 0.5, 0.5, 'AB', 0), (2, 1, 0.1, 0.1, 0.2, 0.2, 'AB', 0),
        (3, 1, 0.6, 0.6, 0.7, 0.7, 'AB', 1), (4, 2, 0.4, 0.3, 0.5, 0.5, 'AB', 0);
      -- Sam Lee confirmed; Lightroom's own guess for face 2 never was; face 3 is ignored; Pat Ito rejected.
      INSERT INTO AgLibraryKeywordFace VALUES (1, 1, 2, 1, 0), (2, 2, 4, NULL, NULL), (3, 3, 5, 1, 0), (4, 2, 3, 0, 1),
        (5, 4, 2, 1, 0);
    `);
    lr.close();

    const cs = await catalog.readCatalog(file, USER);
    const s = cs.photos.find((p) => p.captureId === sportsId)!;
    const g = cs.photos.find((p) => p.captureId === generalId)!;
    // People keywords are players on a Sports photo: Jo Park has no face box, so no region.
    expect(s.keywords).toEqual(["dusk"]);
    expect(s.faces!.map((f) => f.name)).toEqual(["Sam Lee", "Jo Park"]);
    expect(s.faces![1].region).toBeNull();
    for (const [k, v] of Object.entries({ x: 0.5, y: 0.4, w: 0.2, h: 0.1 }))
      expect(s.faces![0].region![k as "x"]).toBeCloseTo(v, 5);
    // Elsewhere the names stay plain keywords, as before.
    expect(g.keywords).toEqual(["Sam Lee"]);
    expect(g.faces).toBeUndefined();

    expect(await catalog.applyLightroomFaces(USER, cs.photos)).toEqual([{ id: sportsId, before: [] }]);
    expect(await tagsOf(sportsId)).toEqual(["Player|Sam Lee", "Player|Jo Park"]);
    expect((await rowsOf(sportsId)).every((r) => r.source === "lightroom")).toBe(true);
    expect(await tagsOf(generalId)).toEqual([]);
    expect(await catalog.applyLightroomFaces(USER, (await catalog.readCatalog(file, USER)).photos)).toEqual([]);

    // An import's Undo takes back the players it read, and only those.
    await sources.applySourceTags(USER, sportsId, "lightroom", []);
    const apply = await import("../integrations/lightroom/apply.js");
    const ctx = { signal: new AbortController().signal, update: () => {}, throwIfCancelled: () => {} };
    await apply.applyChangeSet(ctx, USER, file, cs, new Set(["keywords"] as const), false);
    expect(await tagsOf(sportsId)).toEqual(expect.arrayContaining(["Player|Sam Lee", "Player|Jo Park"]));
    expect(await apply.undoImport(USER, file)).toBe(true);
    expect((await tagsOf(sportsId)).filter((t) => t.startsWith("Player|"))).toEqual([]);
    expect(await rowsOf(sportsId)).toEqual([]);
  });
});
