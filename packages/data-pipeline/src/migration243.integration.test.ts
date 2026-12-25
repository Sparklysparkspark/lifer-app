// Runs only with TEST_DATABASE_URL pointing at a disposable server: it creates and drops its own
// database there (named lifer_migrate243_test_*), and runs `npm run migrate`'s script against it.
// Migrations 243 and 244 add per-mode filing rules, trip kinds and the kept wildlife species. A
// Lifer user's photos, filing rules and trips must read exactly as before.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const pkgDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = ["243_mode_filing_rules.sql", "244_capture_wildlife_species.sql"];

const USER = "24324300-0000-4000-8000-000000000001";
const OTHER = "24324300-0000-4000-8000-000000000002";
const SPECIES = "24324300-0000-4000-8000-0000000000b1";
const LIVE = "24324300-0000-4000-8000-0000000000c1";
const TRASHED = "24324300-0000-4000-8000-0000000000c2";
const GENERAL = "24324300-0000-4000-8000-0000000000c3";
const TRIP = "24324300-0000-4000-8000-0000000000d1";
const RULES = { edit: { layout: ["fixed:Edits", "date:year"] } };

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

describe.skipIf(!url)("migrations 243 and 244: per-mode filing, trip kinds, kept species", () => {
  const admin = new pg.Pool({ connectionString: url }).on("error", droppedIdle);
  const name = `lifer_migrate243_test_${process.pid}`;
  let db: pg.Pool;
  let output = "";
  let before: { captures: unknown[]; library: unknown[]; rules: unknown[]; trips: unknown[] };
  const migrated: Record<string, string[]> = {};

  const snapshot = async () => ({
    captures: (
      await db.query(`SELECT to_jsonb(c) - 'wildlife_species_id' AS row FROM captures c ORDER BY id`)
    ).rows.map((r) => r.row),
    library: (
      await db.query(`SELECT to_jsonb(c) - 'wildlife_species_id' AS row FROM library_captures c ORDER BY id`)
    ).rows.map((r) => r.row),
    rules: (await db.query(`SELECT id, filing_rules FROM users ORDER BY id`)).rows,
    trips: (await db.query(`SELECT to_jsonb(t) - 'kind' AS row FROM trips t ORDER BY id`)).rows.map((r) => r.row),
  });
  const columns = async (relation: string) =>
    (
      await db.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position`,
        [relation],
      )
    ).rows.map((r) => r.column_name);

  beforeAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    const first = await migrate(name);
    expect(first.code, first.output).toBe(0);
    db = new pg.Pool({ connectionString: databaseUrl(name) }).on("error", droppedIdle);
    for (const relation of ["captures_all", "captures", "library_captures"])
      migrated[relation] = await columns(relation);

    // Back to the schema migration 242 left.
    await db.query(`DROP VIEW library_captures`);
    await db.query(`DROP VIEW captures`);
    await db.query(`ALTER TABLE captures_all DROP COLUMN wildlife_species_id`);
    // CASCADE: later migrations (Sports) hang a trigger on trips.kind.
    await db.query(`ALTER TABLE trips DROP COLUMN kind CASCADE`);
    await db.query(`ALTER TABLE users DROP COLUMN mode_filing_rules`);
    await db.query(
      `CREATE VIEW captures AS SELECT * FROM captures_all
         WHERE deleted_at IS NULL AND hidden_at IS NULL AND domain = 'wildlife'`,
    );
    await db.query(
      `CREATE VIEW library_captures AS SELECT * FROM captures_all WHERE deleted_at IS NULL AND hidden_at IS NULL`,
    );
    await db.query(`DELETE FROM schema_migrations WHERE filename = ANY($1)`, [MIGRATIONS]);

    await db.query(
      `INSERT INTO users (id, email, password_hash, filing_rules) VALUES ($1, 'mig243@test', 'x', $3),
         ($2, 'mig243b@test', 'x', DEFAULT)`,
      [USER, OTHER, RULES],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, 924301, 'Migratus kindus', 'aves')`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO trips (id, user_id, name, source_folder, destination_folder)
         VALUES ($1, $2, 'Kenya 2019', '/photos/Kenya 2019', '/photos/Kenya 2019')`,
      [TRIP, USER],
    );
    await db.query(
      `INSERT INTO captures_all (id, user_id, species_id, fingerprint, deleted_at, domain, trip_id) VALUES
         ($1, $4, $5, 'mig243-live', NULL, 'wildlife', $6),
         ($2, $4, $5, 'mig243-trashed', now(), 'wildlife', NULL),
         ($3, $4, NULL, 'mig243-general', NULL, 'general', NULL)`,
      [LIVE, TRASHED, GENERAL, USER, SPECIES, TRIP],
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

  it("applies 243 and 244", () => {
    for (const m of MIGRATIONS) expect(output).toContain(`apply ${m}`);
    expect(output).toContain("Done. 2 migration(s) applied");
  });

  it("leaves photos, filing rules and trips reading exactly as before", async () => {
    expect(before.captures.map((r) => (r as { id: string }).id)).toEqual([LIVE]);
    expect(before.library).toHaveLength(2);
    expect(await snapshot()).toEqual(before);
  });

  it("starts every account with no per-mode rules, every trip as a trip, and no kept species", async () => {
    const users = await db.query(`SELECT DISTINCT mode_filing_rules FROM users`);
    expect(users.rows).toEqual([{ mode_filing_rules: {} }]);
    expect((await db.query(`SELECT DISTINCT kind FROM trips`)).rows).toEqual([{ kind: "trip" }]);
    expect((await db.query(`SELECT 1 FROM captures_all WHERE wildlife_species_id IS NOT NULL`)).rowCount).toBe(0);
  });

  it("accepts an event and refuses any other kind", async () => {
    await db.query(`UPDATE trips SET kind = 'event' WHERE id = $1`, [TRIP]);
    await expect(db.query(`UPDATE trips SET kind = 'game' WHERE id = $1`, [TRIP])).rejects.toThrow(/check constraint/);
  });

  it("clears the kept species when that species is deleted", async () => {
    const index = await db.query(`SELECT indexdef FROM pg_indexes WHERE tablename = 'captures_all'`);
    expect(index.rows.map((r) => r.indexdef).join("\n")).toMatch(
      /\(wildlife_species_id\) WHERE \(wildlife_species_id IS NOT NULL\)/,
    );
    await db.query(`UPDATE captures_all SET wildlife_species_id = $1 WHERE id = $2`, [SPECIES, GENERAL]);
    await db.query(`DELETE FROM captures_all WHERE species_id = $1`, [SPECIES]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    const kept = await db.query(`SELECT wildlife_species_id FROM captures_all WHERE id = $1`, [GENERAL]);
    expect(kept.rows).toEqual([{ wildlife_species_id: null }]);
  });

  it("gives both views exactly the table's columns, the kept species included", () => {
    expect(migrated.captures_all).toContain("wildlife_species_id");
    expect(migrated.captures).toEqual(migrated.captures_all);
    expect(migrated.library_captures).toEqual(migrated.captures_all);
  });
});
