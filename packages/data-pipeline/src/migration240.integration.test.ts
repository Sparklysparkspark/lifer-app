// Runs only with TEST_DATABASE_URL pointing at a disposable server: it creates and drops its own
// database there (named lifer_migrate240_test_*), and runs `npm run migrate`'s script against it.
// Migration 240 gives every capture a mode (`domain`). Existing photos are all wildlife, so the
// `captures` view must answer exactly as before, and `library_captures` the same rows.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const pkgDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "240_capture_domain.sql";
const LATER = "241_user_modes.sql";

const USER = "24024000-0000-4000-8000-000000000001";
const SPECIES = "24024000-0000-4000-8000-0000000000b1";
const LIVE = "24024000-0000-4000-8000-0000000000c1";
const TRASHED = "24024000-0000-4000-8000-0000000000c2";
const HIDDEN = "24024000-0000-4000-8000-0000000000c3";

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

describe.skipIf(!url)("migration 240: every capture gets a mode, and Lifer sees the same photos", () => {
  const admin = new pg.Pool({ connectionString: url }).on("error", droppedIdle);
  const name = `lifer_migrate240_test_${process.pid}`;
  let db: pg.Pool;
  let output = "";
  let before: Array<Record<string, unknown>> = [];
  // Each view's columns once every migration has run, before the rewind below re-creates them.
  const migrated: Record<string, string[]> = {};

  const rows = async (view: string) =>
    (await db.query(`SELECT to_jsonb(c) - 'domain' AS row FROM ${view} c ORDER BY id`)).rows.map((r) => r.row);
  const columns = async (relation: string) =>
    (
      await db.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position`,
        [relation],
      )
    ).rows.map((r) => r.column_name);
  const insert = (domain: string, speciesId: string | null) =>
    db.query(`INSERT INTO captures_all (user_id, species_id, fingerprint, domain) VALUES ($1, $2, $3, $4)`, [
      USER,
      speciesId,
      `mig240-${domain}-${speciesId ?? "none"}`,
      domain,
    ]);

  beforeAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    const first = await migrate(name);
    expect(first.code, first.output).toBe(0);
    db = new pg.Pool({ connectionString: databaseUrl(name) }).on("error", droppedIdle);
    for (const relation of ["captures_all", "captures", "library_captures"])
      migrated[relation] = await columns(relation);

    // Back to just before 240 (and 241, which follows it): the schema migration 239 left.
    await db.query(`ALTER TABLE users DROP COLUMN modes`);
    await db.query(`DROP VIEW library_captures`);
    await db.query(`DROP VIEW captures`);
    await db.query(`ALTER TABLE captures_all DROP CONSTRAINT captures_all_species_by_domain`);
    await db.query(`ALTER TABLE captures_all DROP COLUMN domain`);
    await db.query(`ALTER TABLE captures_all ALTER COLUMN species_id SET NOT NULL`);
    await db.query(`CREATE VIEW captures AS SELECT * FROM captures_all WHERE deleted_at IS NULL AND hidden_at IS NULL`);
    await db.query(`DELETE FROM schema_migrations WHERE filename IN ($1, $2)`, [MIGRATION, LATER]);

    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'mig240@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, 924001, 'Migratus domainus', 'aves')`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO captures_all (id, user_id, species_id, fingerprint, deleted_at, hidden_at) VALUES
         ($1, $4, $5, 'mig240-live', NULL, NULL),
         ($2, $4, $5, 'mig240-trashed', now(), NULL),
         ($3, $4, $5, 'mig240-hidden', NULL, now())`,
      [LIVE, TRASHED, HIDDEN, USER, SPECIES],
    );
    before = (await db.query(`SELECT to_jsonb(c) AS row FROM captures c ORDER BY id`)).rows.map((r) => r.row);

    const second = await migrate(name);
    output = second.output;
    expect(second.code, second.output).toBe(0);
  }, 240_000);

  afterAll(async () => {
    await db?.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  it("applies 240 and 241", () => {
    expect(output).toContain(`apply ${MIGRATION}`);
    expect(output).toContain("Done. 2 migration(s) applied");
  });

  it("leaves `captures` answering exactly as before, and `library_captures` the same", async () => {
    expect(before.map((r) => r.id)).toEqual([LIVE]);
    expect(await rows("captures")).toEqual(before);
    expect(await rows("library_captures")).toEqual(before);
  });

  it("makes every existing capture wildlife", async () => {
    const domains = await db.query(`SELECT DISTINCT domain FROM captures_all`);
    expect(domains.rows).toEqual([{ domain: "wildlife" }]);
  });

  // Guards that stay: they hold for every later migration too.
  it("keeps a photo without a species out of `captures` and in `library_captures`", async () => {
    await insert("general", null);
    const general = `SELECT 1 FROM %s WHERE fingerprint = 'mig240-general-none'`;
    expect((await db.query(general.replace("%s", "captures"))).rowCount).toBe(0);
    expect((await db.query(general.replace("%s", "library_captures"))).rowCount).toBe(1);
  });

  it("refuses a wildlife photo without a species, and a species on any other mode", async () => {
    await expect(insert("wildlife", null)).rejects.toThrow(/captures_all_species_by_domain/);
    await expect(insert("general", SPECIES)).rejects.toThrow(/captures_all_species_by_domain/);
    await expect(insert("sports", SPECIES)).rejects.toThrow(/captures_all_species_by_domain/);
    await expect(insert("birds", null)).rejects.toThrow(/check constraint/);
  });

  it("gives both views exactly the table's columns after every migration", () => {
    const table = migrated.captures_all;
    expect(table).toContain("domain");
    expect(migrated.captures).toEqual(table);
    expect(migrated.library_captures).toEqual(table);
  });
});
