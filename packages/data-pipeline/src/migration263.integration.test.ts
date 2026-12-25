// Runs only with TEST_DATABASE_URL pointing at a disposable server: it creates and drops its own
// database there (named lifer_migrate263_test_*), and runs `npm run migrate`'s script against it.
// Migration 263 adds events' entry lists, owned through the event.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const pkgDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const USER = "26326300-0000-4000-8000-000000000001";
const EVENT = "26326300-0000-4000-8000-0000000000e1";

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

describe.skipIf(!url)("migration 263: event entry lists", () => {
  const admin = new pg.Pool({ connectionString: url }).on("error", droppedIdle);
  const name = `lifer_migrate263_test_${process.pid}`;
  let db: pg.Pool;
  let output = "";

  beforeAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    const first = await migrate(name);
    expect(first.code, first.output).toBe(0);
    db = new pg.Pool({ connectionString: databaseUrl(name) }).on("error", droppedIdle);
    // Back to the schema before 263.
    await db.query(`DROP TABLE event_entries`);
    await db.query(`DELETE FROM schema_migrations WHERE filename = '263_event_entry_lists.sql'`);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'mig263@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO trips (id, user_id, name, source_folder, destination_folder, kind) VALUES ($1, $2, 'Trackday', '', '', 'event')`,
      [EVENT, USER],
    );
    const second = await migrate(name);
    output = second.output;
    expect(second.code, second.output).toBe(0);
  }, 240_000);

  afterAll(async () => {
    await db?.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  it("applies 263 only", () => {
    expect(output).toContain("apply 263_event_entry_lists.sql");
    expect(output).toContain("Done. 1 migration(s) applied");
  });

  it("keeps one row per number, checks lengths, and goes with its event", async () => {
    await db.query(
      `INSERT INTO event_entries (trip_id, number, player, team) VALUES ($1, '46', 'Sam Lee', 'Harbour')`,
      [EVENT],
    );
    await expect(db.query(`INSERT INTO event_entries (trip_id, number) VALUES ($1, '46')`, [EVENT])).rejects.toThrow(
      /duplicate/,
    );
    await expect(db.query(`INSERT INTO event_entries (trip_id, number) VALUES ($1, '')`, [EVENT])).rejects.toThrow(
      /check/,
    );
    await expect(
      db.query(`INSERT INTO event_entries (trip_id, number, player) VALUES ($1, '7', repeat('x', 201))`, [EVENT]),
    ).rejects.toThrow(/check/);
    await db.query(`DELETE FROM trips WHERE id = $1`, [EVENT]);
    expect((await db.query(`SELECT count(*)::int AS n FROM event_entries`)).rows[0].n).toBe(0);
  });
});
