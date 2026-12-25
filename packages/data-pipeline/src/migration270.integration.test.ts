// Runs only with TEST_DATABASE_URL pointing at a disposable server: it creates and drops its own
// database there (named lifer_migrate248_test_*), and runs `npm run migrate`'s script against it.
// Migration 270 adds who put a tag on a photo. Photos stay exactly as before, and a change to a
// photo's source rows (even a suggestion only) moves the photo's updated_at, so it syncs.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const pkgDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "270_capture_tag_sources.sql";

const USER = "27027000-0000-4000-8000-000000000001";
const SPECIES = "27027000-0000-4000-8000-0000000000b1";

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

describe.skipIf(!url)("migration 270: capture tag sources", () => {
  const admin = new pg.Pool({ connectionString: url }).on("error", droppedIdle);
  const name = `lifer_migrate270_test_${process.pid}`;
  let db: pg.Pool;
  let output = "";
  let before = "";

  const capturesHash = async () =>
    (await db.query(`SELECT md5(coalesce(string_agg(to_jsonb(c)::text, '' ORDER BY id), '')) AS h FROM captures c`))
      .rows[0].h as string;

  beforeAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    const first = await migrate(name);
    expect(first.code, first.output).toBe(0);
    db = new pg.Pool({ connectionString: databaseUrl(name) }).on("error", droppedIdle);

    // Back to the schema before 270.
    await db.query(`DROP TABLE capture_tag_sources`);
    await db.query(`DROP FUNCTION capture_tag_sources_touch_captures()`);
    await db.query(`DELETE FROM schema_migrations WHERE filename = $1`, [MIGRATION]);

    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'mig270@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, 927001, 'Migratus fontis', 'aves')`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO captures_all (user_id, species_id, fingerprint, domain, tags) VALUES
         ($1, $2, 'mig270-a', 'wildlife', '{flight}'), ($1, $2, 'mig270-b', 'wildlife', '{}')`,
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

  it("applies 270 and leaves photos exactly as before", async () => {
    expect(output).toContain(`apply ${MIGRATION}`);
    expect(await capturesHash()).toBe(before);
  });

  it("moves a photo's updated_at when a suggestion is added or removed, but not while applying sync", async () => {
    const id = (await db.query(`SELECT id FROM captures_all WHERE fingerprint = 'mig270-a'`)).rows[0].id as string;
    const stamp = async () =>
      (await db.query(`SELECT updated_at FROM captures_all WHERE id = $1`, [id])).rows[0].updated_at as Date;
    const age = () => db.query(`UPDATE captures_all SET updated_at = '2020-01-01' WHERE id = $1`, [id]);

    await age();
    await db.query(
      `INSERT INTO capture_tag_sources (capture_id, user_id, tag, source, state) VALUES ($1, $2, 'Team|Lions', 'app:x', 'suggested')`,
      [id, USER],
    );
    expect((await stamp()).getUTCFullYear()).toBeGreaterThan(2020);

    await age();
    await db.query(`DELETE FROM capture_tag_sources WHERE capture_id = $1`, [id]);
    expect((await stamp()).getUTCFullYear()).toBeGreaterThan(2020);

    await age();
    const client = await db.connect();
    try {
      await client.query(`BEGIN`);
      await client.query(`SET LOCAL lifer.sync_apply = 'on'`);
      await client.query(
        `INSERT INTO capture_tag_sources (capture_id, user_id, tag, source, state) VALUES ($1, $2, 'Team|Lions', 'app:x', 'suggested')`,
        [id, USER],
      );
      await client.query(`COMMIT`);
    } finally {
      client.release();
    }
    expect((await stamp()).getUTCFullYear()).toBe(2020);
  });

  it("checks state and region, and goes with its photo", async () => {
    const id = (await db.query(`SELECT id FROM captures_all WHERE fingerprint = 'mig270-b'`)).rows[0].id as string;
    const add = (state: string, region: string | null) =>
      db.query(
        `INSERT INTO capture_tag_sources (capture_id, user_id, tag, source, state, region) VALUES ($1, $2, $3, 'app:x', $4, $5::real[])`,
        [id, USER, `Team|${state}${region}`, state, region],
      );
    await expect(add("maybe", null)).rejects.toThrow(/check/);
    await expect(add("confirmed", "{0.1,0.2,0.3}")).rejects.toThrow(/check/);
    await add("confirmed", "{0.1,0.2,0.3,0.4}");
    await db.query(`DELETE FROM captures_all WHERE id = $1`, [id]);
    expect((await db.query(`SELECT 1 FROM capture_tag_sources WHERE capture_id = $1`, [id])).rowCount).toBe(0);
  });
});
