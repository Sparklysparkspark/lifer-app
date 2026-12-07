// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Connect an assistant on a server: the file to download, and one key however often it's set up.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000a51";
const TOKEN = "lifer_test_assistant_setup_a51";

describe.skipIf(!url)("assistant setup routes", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let cookieName: string;
  const argv1 = process.argv[1];

  const call = (method: "GET" | "POST", route: string, payload?: unknown) =>
    app.inject({ method, url: `/api${route}`, payload: payload as object, cookies: { [cookieName]: TOKEN } });

  beforeAll(async () => {
    // The built server's entry sits beside the assistant file, as in apps/api/dist.
    dir = mkdtempSync(path.join(tmpdir(), "lifer-assistant-"));
    writeFileSync(path.join(dir, "lifer-mcp.mjs"), "// the assistant server\n");
    process.argv[1] = path.join(dir, "index.js");
    process.env.DATABASE_URL = url;
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { assistantSetupRoutes } = await import("./assistantSetup.js");
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'assistant@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    app = Fastify();
    await app.register(cookie);
    await app.register(assistantSetupRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    process.argv[1] = argv1;
    await app?.close();
    await db?.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db?.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("a server offers the assistant file as a download", async () => {
    expect((await call("GET", "/assistant/setup")).json()).toMatchObject({ available: false, download: true });
    const res = await call("GET", "/assistant/script");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toContain("lifer-mcp.mjs");
    expect(res.body).toBe("// the assistant server\n");
  });

  it("refuses the download without a session", async () => {
    expect((await app.inject({ method: "GET", url: "/api/assistant/script" })).statusCode).toBe(401);
  });

  it("setting up again replaces the assistant's key instead of adding one", async () => {
    const first = (await call("POST", "/assistant/key", { name: "Assistant, 1 Dec" })).json().token;
    const second = (await call("POST", "/assistant/key", { name: "Assistant, 2 Dec" })).json().token;
    expect(first).not.toBe(second);
    const keys = await db.query(`SELECT name, permissions FROM api_keys WHERE user_id = $1`, [USER]);
    expect(keys.rows).toEqual([
      {
        name: "Assistant, 2 Dec",
        permissions: expect.arrayContaining(["gallery.read", "album.write", "collection.read"]),
      },
    ]);
  });
});
