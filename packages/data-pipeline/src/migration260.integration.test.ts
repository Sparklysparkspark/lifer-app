// Runs only with TEST_DATABASE_URL pointing at a disposable server: it creates and drops its own
// database there (named lifer_migrate260_test_*), and runs `npm run migrate`'s script against it.
// Migrations 260 to 262 add the vehicle tables, the starter catalog and the Add as Vehicles batch.
// Every existing photo and account must read exactly as before.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const pkgDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = ["260_vehicles.sql", "261_vehicle_starter_catalog.sql", "262_set_aside_batch_vehicles.sql"];

const USER = "26026000-0000-4000-8000-000000000001";
const OTHER = "26026000-0000-4000-8000-000000000002";
const SPECIES = "26026000-0000-4000-8000-0000000000b1";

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

describe.skipIf(!url)("migrations 260 to 262: vehicle tables and catalog", () => {
  const admin = new pg.Pool({ connectionString: url }).on("error", droppedIdle);
  const name = `lifer_migrate260_test_${process.pid}`;
  let db: pg.Pool;
  let output = "";
  let before: { captures: string; all: unknown[]; users: unknown[] };

  const snapshot = async () => ({
    captures: (
      await db.query(`SELECT md5(coalesce(string_agg(to_jsonb(c)::text, '' ORDER BY id), '')) AS h FROM captures c`)
    ).rows[0].h as string,
    all: (await db.query(`SELECT id, domain, species_id FROM captures_all ORDER BY id`)).rows,
    users: (await db.query(`SELECT id, email, modes FROM users ORDER BY id`)).rows,
  });

  beforeAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    const first = await migrate(name);
    expect(first.code, first.output).toBe(0);
    db = new pg.Pool({ connectionString: databaseUrl(name) }).on("error", droppedIdle);

    // Back to the schema before 260.
    await db.query(`DROP TABLE capture_vehicle_subjects, vehicle_subjects`);
    await db.query(`DROP INDEX captures_all_vehicles`);
    await db.query(`ALTER TABLE users DROP COLUMN vehicle_kinds, DROP COLUMN vehicle_preset`);
    await db.query(`ALTER TABLE set_aside_import_batches DROP CONSTRAINT set_aside_import_batches_mode_check`);
    await db.query(
      `ALTER TABLE set_aside_import_batches ADD CONSTRAINT set_aside_import_batches_mode_check CHECK (mode IN ('general'))`,
    );
    await db.query(`DELETE FROM schema_migrations WHERE filename = ANY($1)`, [MIGRATIONS]);

    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES
         ($1, 'mig260@test', 'x', '{wildlife}'), ($2, 'mig260b@test', 'x', '{general,vehicles}')`,
      [USER, OTHER],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, 926001, 'Migratus vehiculus', 'aves')`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO captures_all (user_id, species_id, fingerprint, domain) VALUES
         ($1, $3, 'mig260-a', 'wildlife'), ($1, $3, 'mig260-b', 'wildlife'),
         ($2, NULL, 'mig260-c', 'general'), ($2, NULL, 'mig260-d', 'vehicles')`,
      [USER, OTHER, SPECIES],
    );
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

  it("applies 260 to 262", () => {
    for (const m of MIGRATIONS) expect(output).toContain(`apply ${m}`);
    expect(output).toContain("Done. 3 migration(s) applied");
  });

  it("leaves photos and accounts exactly as before, with the default kinds and preset", async () => {
    expect(await snapshot()).toEqual(before);
    const users = await db.query(`SELECT DISTINCT vehicle_kinds, vehicle_preset FROM users`);
    expect(users.rows).toEqual([{ vehicle_kinds: ["car", "aircraft", "boat", "train"], vehicle_preset: "spotter" }]);
  });

  it("seeds the starter catalog", async () => {
    const counts = await db.query(
      `SELECT kind, level, count(*)::int AS n FROM vehicle_subjects
        WHERE owner_user_id IS NULL GROUP BY kind, level ORDER BY kind, level`,
    );
    expect(counts.rows).toEqual([
      { kind: "aircraft", level: "family", n: 57 },
      { kind: "aircraft", level: "manufacturer", n: 20 },
      { kind: "aircraft", level: "variant", n: 33 },
      { kind: "boat", level: "type", n: 18 },
      { kind: "car", level: "make", n: 26 },
      { kind: "car", level: "model", n: 113 },
      { kind: "train", level: "family", n: 29 },
      { kind: "train", level: "manufacturer", n: 12 },
      { kind: "train", level: "type", n: 10 },
    ]);
    // A bare number is never a train synonym, so "66" alone can't file a photo.
    const bare = await db.query(
      `SELECT name FROM vehicle_subjects, unnest(synonyms) s WHERE kind = 'train' AND s ~ '^[0-9 ]+$'`,
    );
    expect(bare.rows).toEqual([]);
  });

  it("refuses unknown kinds and presets", async () => {
    await expect(
      db.query(`INSERT INTO vehicle_subjects (kind, level, name) VALUES ('bike', 'make', 'Ducati')`),
    ).rejects.toThrow(/check/);
    await expect(db.query(`UPDATE users SET vehicle_kinds = '{bike}' WHERE id = $1`, [USER])).rejects.toThrow(/check/);
    await expect(db.query(`UPDATE users SET vehicle_preset = 'bikeSpotter' WHERE id = $1`, [USER])).rejects.toThrow(
      /check/,
    );
  });

  it("takes an Add as Vehicles batch and still refuses other modes", async () => {
    await db.query(`INSERT INTO set_aside_import_batches (user_id, mode) VALUES ($1, 'vehicles'), ($1, NULL)`, [OTHER]);
    await expect(
      db.query(`INSERT INTO set_aside_import_batches (user_id, mode) VALUES ($1, 'sports')`, [OTHER]),
    ).rejects.toThrow(/check/);
  });
});
