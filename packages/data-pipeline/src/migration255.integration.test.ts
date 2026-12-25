// Runs only with TEST_DATABASE_URL pointing at a disposable server: it creates and drops its own
// database there (named lifer_migrate255_test_*), and runs `npm run migrate`'s script against it.
// Migrations 255 and 256 add Publish's destinations and ledger. Photos must stay exactly as
// before, and deleting an account or a moment must take its rows with it.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const pkgDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = ["255_publish_destinations.sql", "256_publish_ledger.sql"];

const USER = "25525500-0000-4000-8000-000000000001";
const OTHER = "25525500-0000-4000-8000-000000000002";
const SPECIES = "25525500-0000-4000-8000-0000000000b1";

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

describe.skipIf(!url)("migrations 255 and 256: publish destinations and ledger", () => {
  const admin = new pg.Pool({ connectionString: url }).on("error", droppedIdle);
  const name = `lifer_migrate255_test_${process.pid}`;
  let db: pg.Pool;
  let output = "";
  let before: string;

  const capturesHash = async () =>
    (await db.query(`SELECT md5(coalesce(string_agg(to_jsonb(c)::text, '' ORDER BY id), '')) AS h FROM captures_all c`))
      .rows[0].h as string;
  const count = async (table: string) => Number((await db.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);

  async function destinationWithRow(userId: string, fingerprint: string): Promise<string> {
    const capture = await db.query(
      `INSERT INTO captures_all (user_id, species_id, fingerprint, domain) VALUES ($1, $2, $3, 'wildlife') RETURNING id`,
      [userId, SPECIES, fingerprint],
    );
    const dest = await db.query(
      `INSERT INTO publish_destinations (user_id, kind, name, config) VALUES ($1, 'folder', 'Archive A', '{"path":"/Volumes/Archive A","layout":"library"}') RETURNING id`,
      [userId],
    );
    await db.query(
      `INSERT INTO publish_ledger (destination_id, capture_id, original_id, source_sha256, sent_sha1, metadata_hash, remote_ref)
       VALUES ($1, $2, gen_random_uuid(), 'a', 'b', 'c', 'Family Trips/one.jpg')`,
      [dest.rows[0].id, capture.rows[0].id],
    );
    return capture.rows[0].id as string;
  }

  beforeAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    const first = await migrate(name);
    expect(first.code, first.output).toBe(0);
    db = new pg.Pool({ connectionString: databaseUrl(name) }).on("error", droppedIdle);

    // Back to the schema before 255.
    await db.query(`DROP TABLE publish_ledger, publish_destinations`);
    await db.query(`DELETE FROM schema_migrations WHERE filename = ANY($1)`, [MIGRATIONS]);

    await db.query(
      `INSERT INTO users (id, email, password_hash) VALUES ($1, 'mig255@test', 'x'), ($2, 'mig255b@test', 'x')`,
      [USER, OTHER],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, 925501, 'Migratus publicus', 'aves')`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO captures_all (user_id, species_id, fingerprint, domain) VALUES
         ($1, $2, 'mig255-a', 'wildlife'), ($1, $2, 'mig255-b', 'wildlife')`,
      [USER, SPECIES],
    );
    before = await capturesHash();

    const second = await migrate(name);
    output = second.output;
    expect(second.code, second.output).toBe(0);
  }, 240_000);

  afterAll(async () => {
    await db?.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  it("applies both, leaving photos as they were and both tables empty", async () => {
    for (const m of MIGRATIONS) expect(output).toContain(`apply ${m}`);
    expect(output).toContain("Done. 2 migration(s) applied");
    expect(await capturesHash()).toBe(before);
    expect(await count("publish_destinations")).toBe(0);
    expect(await count("publish_ledger")).toBe(0);
  });

  it("starts a destination unconfirmed, idle, hiding sensitive locations and never retiring", async () => {
    const row = (
      await db.query(
        `INSERT INTO publish_destinations (user_id, kind, name) VALUES ($1, 'immich', 'Home Immich')
         RETURNING hide_sensitive, retire_replaced, paused, confirmed_at, last_state`,
        [OTHER],
      )
    ).rows[0];
    expect(row).toEqual({
      hide_sensitive: true,
      retire_replaced: false,
      paused: false,
      confirmed_at: null,
      last_state: "idle",
    });
    await expect(
      db.query(`INSERT INTO publish_destinations (user_id, kind, name) VALUES ($1, 'googlePhotos', 'x')`, [OTHER]),
    ).rejects.toThrow(/check constraint/);
    await db.query(`DELETE FROM publish_destinations WHERE user_id = $1`, [OTHER]);
  });

  it("drops a moment's ledger row when the moment is deleted", async () => {
    const capture = await destinationWithRow(USER, "mig255-c");
    await db.query(`DELETE FROM captures_all WHERE id = $1`, [capture]);
    expect(await count("publish_ledger")).toBe(0);
    expect(await count("publish_destinations")).toBe(1);
  });

  it("drops destinations and their ledger when the account is deleted", async () => {
    await destinationWithRow(USER, "mig255-d");
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    expect(await count("publish_destinations")).toBe(0);
    expect(await count("publish_ledger")).toBe(0);
  });
});
