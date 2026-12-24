// Runs only with TEST_DATABASE_URL pointing at a disposable server: it creates and drops its own
// database there (named lifer_migrate248_test_*), and runs `npm run migrate`'s script against it.
// Migration 248 adds when the person last chose their modes. Every existing account must read as
// never chosen, with its modes and photos exactly as before.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const pkgDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "248_user_modes_stamp.sql";

const USER = "24824800-0000-4000-8000-000000000001";
const OTHER = "24824800-0000-4000-8000-000000000002";
const SPECIES = "24824800-0000-4000-8000-0000000000b1";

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

describe.skipIf(!url)("migration 248: the modes chosen stamp", () => {
  const admin = new pg.Pool({ connectionString: url }).on("error", droppedIdle);
  const name = `lifer_migrate248_test_${process.pid}`;
  let db: pg.Pool;
  let output = "";
  let before: { captures: string; users: unknown[] };

  const snapshot = async () => ({
    captures: (
      await db.query(`SELECT md5(coalesce(string_agg(to_jsonb(c)::text, '' ORDER BY id), '')) AS h FROM captures c`)
    ).rows[0].h as string,
    users: (await db.query(`SELECT id, modes FROM users ORDER BY id`)).rows,
  });

  beforeAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    const first = await migrate(name);
    expect(first.code, first.output).toBe(0);
    db = new pg.Pool({ connectionString: databaseUrl(name) }).on("error", droppedIdle);

    // Back to the schema migration 247 left.
    await db.query(`ALTER TABLE users DROP COLUMN modes_changed_at`);
    await db.query(`DELETE FROM schema_migrations WHERE filename = $1`, [MIGRATION]);

    await db.query(
      `INSERT INTO users (id, email, password_hash) VALUES ($1, 'mig248@test', 'x'), ($2, 'mig248b@test', 'x')`,
      [USER, OTHER],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, 924801, 'Migratus stampus', 'aves')`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO captures_all (user_id, species_id, fingerprint, domain) VALUES
         ($1, $2, 'mig248-a', 'wildlife'), ($1, $2, 'mig248-b', 'wildlife')`,
      [USER, SPECIES],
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

  it("applies 248", () => {
    expect(output).toContain(`apply ${MIGRATION}`);
    expect(output).toContain("Done. 1 migration(s) applied");
  });

  it("leaves photos and every account's modes exactly as before", async () => {
    expect(before.users).toEqual([
      { id: USER, modes: ["wildlife"] },
      { id: OTHER, modes: ["wildlife"] },
    ]);
    expect(await snapshot()).toEqual(before);
  });

  it("marks every existing and new account as never having chosen", async () => {
    await db.query(`INSERT INTO users (email, password_hash) VALUES ('mig248c@test', 'x')`);
    const stamps = await db.query(`SELECT DISTINCT modes_changed_at FROM users`);
    expect(stamps.rows).toEqual([{ modes_changed_at: null }]);
  });
});
