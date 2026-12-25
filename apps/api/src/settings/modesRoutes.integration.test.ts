// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// PUT /settings/modes on a server install: Beaver changes an account's modes and stamps the change;
// Lifer answers 404 unless the account already has a mode other than Wildlife.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ build: "beaver", started: 0 }));
vi.mock("../lib/appBuild.js", () => ({ appBuild: () => h.build }));
vi.mock("../lib/wildlifeWork.js", () => ({
  startWildlifeWork: () => {
    h.started++;
    return true;
  },
  wildlifeLoad: { status: { running: false } },
}));

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000248";
const TOKEN = "lifer_test_modes_routes_248";

describe.skipIf(!url)("PUT /settings/modes", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let cookieName: string;

  const put = (payload: unknown) =>
    app.inject({
      method: "PUT",
      url: "/api/settings/modes",
      payload: payload as object,
      cookies: { [cookieName]: TOKEN },
    });
  const row = async () =>
    (await db.query(`SELECT modes, modes_changed_at FROM users WHERE id = $1`, [USER])).rows[0] as {
      modes: string[];
      modes_changed_at: Date | null;
    };

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-modes-routes-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { modesRoutes } = await import("./modesRoutes.js");

    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'modes-routes@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);

    app = Fastify();
    await app.register(cookie);
    await app.register(modesRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  beforeEach(async () => {
    h.build = "beaver";
    h.started = 0;
    await db.query(`UPDATE users SET modes = '{wildlife}', modes_changed_at = NULL WHERE id = $1`, [USER]);
    (await import("../lib/modes.js")).forgetModes();
  });

  afterAll(async () => {
    await app?.close();
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("saves the modes, stamps every change and starts Wildlife's work when it's on", async () => {
    const general = await put({ modes: ["general"] });
    expect(general.statusCode).toBe(200);
    expect(general.json()).toEqual({ modes: ["general"] });
    const first = await row();
    expect(first.modes).toEqual(["general"]);
    expect(first.modes_changed_at).not.toBeNull();
    expect(h.started).toBe(0);

    expect((await put({ modes: ["general", "wildlife"] })).statusCode).toBe(200);
    const second = await row();
    expect(second.modes).toEqual(["general", "wildlife"]);
    expect(second.modes_changed_at!.getTime()).toBeGreaterThan(first.modes_changed_at!.getTime());
    expect(h.started).toBe(1);
  });

  it.each([
    ["an empty list", { modes: [] }],
    ["an unknown mode", { modes: ["birds"] }],
    ["a repeated mode", { modes: ["general", "general"] }],
    ["no list", {}],
  ])("refuses %s and changes nothing", async (_, body) => {
    expect((await put(body)).statusCode).toBe(400);
    expect(await row()).toEqual({ modes: ["wildlife"], modes_changed_at: null });
  });

  it("turns Vehicles on now that it has its page", async () => {
    expect((await put({ modes: ["vehicles", "general"] })).statusCode).toBe(200);
    expect((await row()).modes).toEqual(["vehicles", "general"]);
  });

  it("turns Sports on without starting Wildlife's work", async () => {
    expect((await put({ modes: ["general", "sports"] })).statusCode).toBe(200);
    expect((await row()).modes).toEqual(["general", "sports"]);
    expect(h.started).toBe(0);
  });

  it("answers 404 in Lifer for a Wildlife-only account, and works once a server account has another mode", async () => {
    h.build = "lifer";
    expect((await put({ modes: ["general"] })).statusCode).toBe(404);
    expect(await row()).toEqual({ modes: ["wildlife"], modes_changed_at: null });

    await db.query(`UPDATE users SET modes = '{wildlife,general}' WHERE id = $1`, [USER]);
    (await import("../lib/modes.js")).forgetModes();
    expect((await put({ modes: ["general"] })).statusCode).toBe(200);
    expect((await row()).modes).toEqual(["general"]);
  });
});
