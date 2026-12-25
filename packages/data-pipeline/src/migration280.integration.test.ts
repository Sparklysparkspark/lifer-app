// Runs only with TEST_DATABASE_URL pointing at a disposable server: it creates and drops its own
// database there (named lifer_migrate280_test_*), and runs `npm run migrate`'s script against it.
// Migration 280 adds the Lightroom sync tables. Existing photos and trips stay exactly as they
// were; links follow a deleted event or photo, and a keyword renamed in Lightroom stays one row.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const pkgDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "280_lightroom_sync.sql";

const USER = "28028000-0000-4000-8000-000000000001";
const SPECIES = "28028000-0000-4000-8000-0000000000b1";

const droppedIdle = () => {};

function databaseUrl(name: string): string {
  const u = new URL(url!);
  u.pathname = `/${name}`;
  return u.toString();
}

function migrate(dbName: string): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", "src/migrate.ts"],
      { cwd: pkgDir, env: { ...process.env, DATABASE_URL: databaseUrl(dbName) }, timeout: 180_000 },
      (err, stdout, stderr) =>
        resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, output: stdout + stderr }),
    );
  });
}

describe.skipIf(!url)("migration 280: Lightroom sync tables", () => {
  const admin = new pg.Pool({ connectionString: url }).on("error", droppedIdle);
  const name = `lifer_migrate280_test_${process.pid}`;
  let db: pg.Pool;
  let output = "";
  let before: string;
  let event: string;
  let trip: string;
  let photo: string;

  const snapshot = async () =>
    (
      await db.query(
        `SELECT md5(coalesce((SELECT string_agg(to_jsonb(c)::text, '' ORDER BY id) FROM captures_all c), '')
                 || coalesce((SELECT string_agg(to_jsonb(t)::text, '' ORDER BY id) FROM trips t), '')) AS h`,
      )
    ).rows[0].h as string;

  beforeAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    const first = await migrate(name);
    expect(first.code, first.output).toBe(0);
    db = new pg.Pool({ connectionString: databaseUrl(name) }).on("error", droppedIdle);

    // Back to the schema before 280.
    await db.query(`DROP TRIGGER trips_lightroom_links_delete ON trips`);
    await db.query(`DROP FUNCTION lightroom_trip_links_delete()`);
    await db.query(`DROP TABLE lightroom_sync_ledger, lightroom_keyword_links, lightroom_photos, lightroom_catalogs`);
    await db.query(`DELETE FROM schema_migrations WHERE filename = $1`, [MIGRATION]);

    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'mig280@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, 928001, 'Migratus lucis', 'aves')`,
      [SPECIES],
    );
    photo = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, domain, tags)
         VALUES ($1, $2, 'mig280-a', 'wildlife', '{dawn}') RETURNING id`,
        [USER, SPECIES],
      )
    ).rows[0].id;
    const addTrip = async (title: string, kind: string) =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind)
           VALUES ($1, $2, '/nowhere', '/nowhere', $3) RETURNING id`,
          [USER, title, kind],
        )
      ).rows[0].id;
    event = await addTrip("Spring Fair", "event");
    trip = await addTrip("Coast", "trip");
    before = await snapshot();

    const second = await migrate(name);
    output = second.output;
    expect(second.code, second.output).toBe(0);
  }, 240_000);

  afterAll(async () => {
    await db?.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  it("applies 280 and leaves photos and trips exactly as before", async () => {
    expect(output).toContain(`apply ${MIGRATION}`);
    expect(output).toContain("Done. 1 migration(s) applied");
    expect(await snapshot()).toBe(before);
  });

  it("makes a catalogue row with the default roots, off until turned on", async () => {
    await db.query(`INSERT INTO lightroom_catalogs (user_id, catalog_uuid, path) VALUES ($1, 'CAT-1', '/c/a.lrcat')`, [
      USER,
    ]);
    const row = (await db.query(`SELECT roots, ignored, keep_in_step FROM lightroom_catalogs`)).rows[0];
    expect(row).toEqual({
      roots: { species: "Species", event: "Events", team: "Teams", player: "Players", place: "Places" },
      ignored: [],
      keep_in_step: false,
    });
  });

  it("keeps one link row through a Lightroom rename, and drops an event's links with the event only", async () => {
    const link = (keyword: string, kind: string, entity: string | null, seen: string) =>
      db.query(
        `INSERT INTO lightroom_keyword_links (user_id, catalog_uuid, keyword_uuid, kind, entity_id, name_seen)
         VALUES ($1, 'CAT-1', $2, $3, $4, $5)
         ON CONFLICT (user_id, catalog_uuid, keyword_uuid) DO UPDATE SET name_seen = EXCLUDED.name_seen`,
        [USER, keyword, kind, entity, seen],
      );
    await link("KW-1", "event", event, "Spring Fair");
    await link("KW-1", "event", event, "Spring Fair 2026");
    await link("KW-2", "event", trip, "Coast");
    await link("KW-3", "species", SPECIES, "Migratus lucis");
    const links = async () =>
      (await db.query(`SELECT keyword_uuid, name_seen FROM lightroom_keyword_links ORDER BY keyword_uuid`)).rows;
    expect(await links()).toEqual([
      { keyword_uuid: "KW-1", name_seen: "Spring Fair 2026" },
      { keyword_uuid: "KW-2", name_seen: "Coast" },
      { keyword_uuid: "KW-3", name_seen: "Migratus lucis" },
    ]);
    await expect(link("KW-4", "album", null, "x")).rejects.toThrow(/check constraint/);

    await db.query(`DELETE FROM trips WHERE id = $1`, [event]);
    expect((await links()).map((r) => r.keyword_uuid)).toEqual(["KW-2", "KW-3"]);
  });

  it("drops a deleted photo's link and ledger rows, and everything with its catalogue", async () => {
    await db.query(
      `INSERT INTO lightroom_photos (user_id, catalog_uuid, capture_id, image_uuid, path)
       VALUES ($1, 'CAT-1', $2, 'IMG-1', '/p/1.CR3')`,
      [USER, photo],
    );
    await db.query(
      `INSERT INTO lightroom_sync_ledger (user_id, catalog_uuid, batch, capture_id, field, op, value, source)
       VALUES ($1, 'CAT-1', gen_random_uuid(), $2, 'rating', 'set', '4', 'lightroom')`,
      [USER, photo],
    );
    await expect(
      db.query(
        `INSERT INTO lightroom_photos (user_id, catalog_uuid, capture_id, image_uuid, path)
         VALUES ($1, 'CAT-unknown', $2, 'IMG-1', '/p/1.CR3')`,
        [USER, photo],
      ),
    ).rejects.toThrow(/foreign key/);
    await db.query(`DELETE FROM captures_all WHERE id = $1`, [photo]);
    const count = async (table: string) => Number((await db.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
    expect(await count("lightroom_photos")).toBe(0);
    expect(await count("lightroom_sync_ledger")).toBe(0);
    await db.query(`DELETE FROM lightroom_catalogs WHERE user_id = $1`, [USER]);
    expect(await count("lightroom_keyword_links")).toBe(0);
  });
});
