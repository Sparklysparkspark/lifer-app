// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Runs lifer-admin as a shell user would, with the answers piped in.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const OWNER = "eeeeeeee-0000-4000-8000-000000000644";
const EMAIL = "lifer-admin-keys@test";
const API_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe.skipIf(!url)("lifer-admin reset-password and API keys", () => {
  let db: pg.Pool;

  const run = (input: string, ...flags: string[]) =>
    spawnSync("npx", ["tsx", "src/admin/liferAdmin.ts", "reset-password", EMAIL, ...flags], {
      cwd: API_DIR,
      input,
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: url },
    });
  const keyCount = async () =>
    (await db.query(`SELECT count(*)::int AS n FROM api_keys WHERE user_id = $1`, [OWNER])).rows[0].n;

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    await db.query(`DELETE FROM users WHERE id = $1`, [OWNER]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, $2, 'x')`, [OWNER, EMAIL]);
  });

  beforeEach(async () => {
    await db.query(`DELETE FROM api_keys WHERE user_id = $1`, [OWNER]);
    await db.query(
      `INSERT INTO api_keys (user_id, name, key_hash, permissions)
       VALUES ($1, 'Phone', 'lifer-admin-test-1', '{}'), ($1, 'Desktop', 'lifer-admin-test-2', '{}')`,
      [OWNER],
    );
  });

  afterAll(async () => {
    await db.query(`DELETE FROM users WHERE id = $1`, [OWNER]);
    await db.end();
  });

  it("removes the keys when the answer is yes", async () => {
    const res = run("password123\npassword123\ny\n");
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("Also remove 2 connected app keys?");
    expect(res.stdout).toContain("need connecting again");
    expect(await keyCount()).toBe(0);
  });

  it("keeps the keys on no and says they stay connected", async () => {
    const res = run("password123\npassword123\n\n");
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("stay connected");
    expect(await keyCount()).toBe(2);
  });

  it("removes the keys without asking with --revoke-keys", async () => {
    const res = run("password123\npassword123\n", "--revoke-keys");
    expect(res.status).toBe(0);
    expect(res.stdout).not.toContain("Also remove");
    expect(await keyCount()).toBe(0);
  });
});
