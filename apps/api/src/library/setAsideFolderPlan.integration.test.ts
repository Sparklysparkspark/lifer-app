// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Hundreds of ignored folders against thousands of waiting photos: each photo's folders are listed
// once and looked up through the rules' index, never tried against every rule.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000239";
const VOLUME = "eeeeeeee-0000-4000-8000-0000000002fa";

describe.skipIf(!url)("ignored folder matching at scale", () => {
  let db: pg.Pool;
  let setAside: typeof import("./setAside.js");

  async function cleanup() {
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM storage_volumes WHERE id = $1`, [VOLUME]);
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = new pg.Pool({ connectionString: url });
    setAside = await import("./setAside.js");
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'ignored-plan@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO storage_volumes (id, user_id, kind, label, platform_volume_id, last_known_mount_path)
       VALUES ($1, $2, 'drive', 'Plan', 'test-239', '/Volumes/Plan')`,
      [VOLUME, USER],
    );
    await db.query(
      `INSERT INTO ignored_library_folders (user_id, path, volume_id, volume_relative_path)
       SELECT $1, '/Volumes/Plan/Shoots/F' || i, $2, '/Shoots/F' || i FROM generate_series(1, 400) i`,
      [USER, VOLUME],
    );
    await db.query(
      `INSERT INTO set_aside_files (user_id, path, root, volume_id, volume_relative_path, content_hash, status,
         organize, foreign_folder, cull_option, matcher_version)
       SELECT $1, '/Volumes/Plan/Shoots/F' || (i % 800) || '/Day/x' || i || '.jpg', '/Volumes/Plan', $2,
         '/Shoots/F' || (i % 800) || '/Day/x' || i || '.jpg', 'plan-' || i, 'unrecognized', false, true, 'ignore', 1
       FROM generate_series(1, 5000) i`,
      [USER, VOLUME],
    );
    await db.query(`ANALYZE ignored_library_folders`);
    await db.query(`ANALYZE set_aside_files`);
  }, 60_000);

  afterAll(async () => {
    if (db) {
      await cleanup();
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  it("lists each photo's folders once, not once per rule", async () => {
    const sql = `SELECT count(*)::int AS n FROM set_aside_files f WHERE f.user_id = $1 AND ${setAside.inIgnoredFolder("f")}`;
    const plan = JSON.stringify((await db.query(`EXPLAIN (FORMAT JSON) ${sql}`, [USER])).rows[0]);
    // A join of rules against photos would re-list a photo's folders for every rule.
    expect(plan).not.toMatch(/Join/);
    const started = Date.now();
    expect((await db.query<{ n: number }>(sql, [USER])).rows[0].n).toBe(2600);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("reads the rules once per query, not once per photo", async () => {
    const sql = `SELECT count(*)::int AS n FROM set_aside_files f WHERE f.user_id = $1 AND NOT ${setAside.inIgnoredFolder("f")}`;
    const plan = (await db.query(`EXPLAIN (ANALYZE, COSTS OFF) ${sql}`, [USER])).rows.map((r) => r["QUERY PLAN"]);
    const reads = plan.filter((l: string) => / on ignored_library_folders/.test(l));
    expect(reads.length).toBeGreaterThan(0);
    for (const line of reads) expect(line).toMatch(/loops=1\)|never executed/);
  });

  it("counts Review and its folders quickly", async () => {
    const started = Date.now();
    expect(await setAside.setAsideCount(USER)).toBe(2400);
    expect((await setAside.waitingFolders(USER)).length).toBe(400);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("tests 100,000 photo folders against hundreds of rules without holding up the server", async () => {
    const { ignoredFolderTest } = await import("./reimport.js");
    const ignored = await ignoredFolderTest(USER, null);
    const started = Date.now();
    let hits = 0;
    for (let i = 0; i < 100_000; i++) if (ignored(`/Volumes/Plan/Shoots/F${i % 800}/Day`)) hits++;
    expect(hits).toBe(50_000);
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
