// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// A photo restored while the Trash is being emptied stays, with its file.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000b01";
const SPECIES = "eeeeeeee-0000-4000-8000-000000000b0a";

const hook = vi.hoisted(() => ({ beforeResolve: null as null | (() => Promise<void>) }));

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: USER, email: "purge-race@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});

// Paths are resolved after the purge lists the trashed photos and before it deletes them.
vi.mock("../storageVolumes/resolve.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../storageVolumes/resolve.js")>();
  return {
    ...real,
    resolveOriginalPaths: async (...args: Parameters<typeof real.resolveOriginalPaths>) => {
      const run = hook.beforeResolve;
      hook.beforeResolve = null;
      await run?.();
      return real.resolveOriginalPaths(...args);
    },
  };
});

describe.skipIf(!url)("emptying the Trash while a photo is restored", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;

  async function cleanup() {
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-purge-race-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dir;
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'purge-race@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, 970801, 'Testus racus', 'Race Rail', 'aves')`,
      [SPECIES],
    );
    const { captureRoutes } = await import("./routes.js");
    app = Fastify();
    await app.register(captureRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await cleanup();
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("purges only what is still in the Trash", async () => {
    mkdirSync(path.join(dir, "lib"), { recursive: true });
    const ids: string[] = [];
    const files: string[] = [];
    for (let i = 0; i < 2; i++) {
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at, deleted_at)
         VALUES ($1, $2, $3, now(), now()) RETURNING id`,
        [USER, SPECIES, `purge-race-${i}`],
      );
      const file = path.join(dir, "lib", `p${i}.jpg`);
      writeFileSync(file, "x");
      await db.query(
        `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size)
         VALUES ($1, 'jpeg', 'path', $2, true, $3, $4, 1)`,
        [c.rows[0].id, file, USER, `purge-race-${i}`],
      );
      ids.push(c.rows[0].id);
      files.push(file);
    }
    const { restoreCaptures } = await import("./trash.js");
    hook.beforeResolve = async () => {
      expect(await restoreCaptures(USER, [ids[1]!])).toEqual([ids[1]]);
    };
    const res = await app.inject({ method: "POST", url: "/api/trash/empty", payload: {} });
    expect(res.json()).toEqual({ purged: 1 });
    const left = await db.query(`SELECT id, deleted_at FROM captures_all WHERE user_id = $1`, [USER]);
    expect(left.rows).toEqual([{ id: ids[1], deleted_at: null }]);
    expect([existsSync(files[0]!), existsSync(files[1]!)]).toEqual([false, true]);
  });
});
