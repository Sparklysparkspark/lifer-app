// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000891";
const SPECIES = "abcdabcd-0000-4000-8000-000000005ec1";

describe.skipIf(!url)("RAW catch-up folders", () => {
  let db: pg.Pool;
  let root: string;
  let library: string;

  const cleanup = async () => {
    await db.query(`DELETE FROM trips WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM photo_places WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
  };

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "lifer-catchup-")));
    library = path.join(root, "library");
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = library;
    process.env.APP_DATA_DIR = path.join(root, "app-data");
    // Server mode allows only DATA_DIR and these roots; the desktop allows any folder.
    process.env.LIFER_LIBRARY_ROOTS = root;
    db = new pg.Pool({ connectionString: url });
    // Its own species: a fresh database has none.
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, 915940, 'Fixturia communis', 'aves')
       ON CONFLICT DO NOTHING`,
      [SPECIES],
    );
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'catchup@test', 'x')`, [USER]);
    for (const dir of [
      "Birds/Kiskadee/Adjusted",
      "Birds/Kiskadee/RAW",
      "Flat",
      "Trip/Wildlife",
      "library/Birds",
      "Card",
      "NAS/Photos",
    ])
      mkdirSync(path.join(root, dir), { recursive: true });
    const add = async (file: string, managed: boolean) => {
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures (user_id, species_id, fingerprint) VALUES ($1, $3, $2)
         RETURNING id`,
        [USER, `catchup-${file}`, SPECIES],
      );
      await db.query(
        `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size)
         VALUES ($1, 'jpeg', 'path', $2, $3, $4, $5, 1)`,
        [c.rows[0].id, path.join(root, file), managed, USER, `catchup-hash-${file}`],
      );
    };
    await add("Birds/Kiskadee/Adjusted/a.jpg", false);
    await add("Flat/b.jpg", false);
    await add("Trip/Wildlife/c.jpg", false);
    await add("library/Birds/d.jpg", true);
    await add("Gone/e.jpg", false);
    await db.query(`INSERT INTO trips (user_id, name, source_folder, destination_folder) VALUES ($1, 'T', $2, $2)`, [
      USER,
      path.join(root, "Trip"),
    ]);
    // Copied in from a card: its photos are filed in the library, so the card isn't looked at.
    await db.query(`INSERT INTO trips (user_id, name, source_folder, destination_folder) VALUES ($1, 'C', $2, $3)`, [
      USER,
      path.join(root, "Card"),
      path.join(root, "library/Birds"),
    ]);
    // A place to look for moved photos isn't a folder photos were imported from.
    await db.query(`INSERT INTO photo_places (user_id, path) VALUES ($1, $2)`, [USER, path.join(root, "NAS")]);
  });

  afterAll(async () => {
    await cleanup();
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(root, { recursive: true, force: true });
  });

  it("looks again at in-place folders and their trips, the species folder around an Adjusted one, never the library", async () => {
    const { catchUpFolders } = await import("./rawCatchUp.js");
    // Gone is not plugged in now: it's queued anyway, and waits in the queue until it's back.
    expect((await catchUpFolders(USER)).sort()).toEqual(
      ["Birds/Kiskadee", "Flat", "Trip", "Gone"].map((f) => path.join(root, f)).sort(),
    );
  });
});
