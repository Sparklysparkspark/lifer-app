// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Publish routes on a server: 404 for an account Publish isn't offered to, album export's folder
// checks, no send before the preview is accepted, and nobody else's destinations.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const OWNER = "eeeeeeee-0000-4000-8000-000000000b01";
const OTHER = "eeeeeeee-0000-4000-8000-000000000b02";
const WILDLIFE_ONLY = "eeeeeeee-0000-4000-8000-000000000b03";
const TOKENS: Record<string, string> = {
  [OWNER]: "lifer_test_publish_owner_b01",
  [OTHER]: "lifer_test_publish_other_b02",
  [WILDLIFE_ONLY]: "lifer_test_publish_wild_b03",
};

describe.skipIf(!url)("publish routes", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let root: string;
  let originalsDir: string;
  let cookieName: string;
  let destId: string;

  const call = (user: string, method: "GET" | "POST" | "PATCH" | "DELETE", route: string, payload?: unknown) =>
    app.inject({ method, url: route, payload: payload as object, cookies: { [cookieName]: TOKENS[user] } });
  const create = (user: string, folder: string, extra: object = {}) =>
    call(user, "POST", "/api/publish/destinations", {
      kind: "folder",
      name: "Archive A",
      config: { path: folder },
      ...extra,
    });

  async function cleanup() {
    await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [Object.keys(TOKENS)]);
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-publish-routes-"));
    root = mkdtempSync(path.join(tmpdir(), "lifer-publish-root-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    process.env.LIFER_LIBRARY_ROOTS = root;
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName, ORIGINALS_DIR: originalsDir } = await import("@lifer/core/config.js"));
    const { publishRoutes } = await import("./routes.js");
    await cleanup();
    for (const [id, token] of Object.entries(TOKENS)) {
      await db.query(`INSERT INTO users (id, email, password_hash, modes) VALUES ($1, $2, 'x', $3)`, [
        id,
        `publish-routes-${id}@test`,
        id === WILDLIFE_ONLY ? "{wildlife}" : "{wildlife,general}",
      ]);
      await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
        hashToken(token),
        id,
      ]);
    }
    app = Fastify();
    await app.register(cookie);
    await app.register(publishRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await cleanup();
    await app?.close();
    await db.end();
    chmodSync(root, 0o700);
    rmSync(root, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("adds a folder destination, unconfirmed, with the default rule", async () => {
    const res = await create(OWNER, root);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      kind: "folder",
      config: { path: realpathSync(root), layout: "library" },
      rule: { modes: null, albumIds: [], minRating: null },
      hideSensitive: true,
      confirmedAt: null,
    });
    destId = body.id;
    expect((await call(OWNER, "GET", "/api/publish/destinations")).json().destinations).toHaveLength(1);
  });

  it("refuses a relative path, a folder in the library, or one it can't write to, as album export does", async () => {
    const relative = await create(OWNER, "Archive A");
    expect(relative.statusCode).toBe(400);
    expect(relative.json().error).toBe("destination must be an absolute folder path");
    mkdirSync(originalsDir, { recursive: true });
    const inLibrary = await create(OWNER, originalsDir);
    expect(inLibrary.statusCode).toBe(400);
    expect(inLibrary.json().error).toBe("Choose a folder outside your Lifer library");
    const locked = path.join(root, "Locked");
    mkdirSync(locked);
    chmodSync(locked, 0o500);
    const unwritable = await create(OWNER, locked);
    expect(unwritable.statusCode).toBe(400);
    expect(unwritable.json().error).toBe("Lifer can't write to that folder");
  });

  it("won't run before the preview is accepted", async () => {
    const res = await call(OWNER, "POST", `/api/publish/destinations/${destId}/run`);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("not_confirmed");
  });

  it("asks again when the rule widens", async () => {
    await db.query(`UPDATE publish_destinations SET confirmed_at = now(), paused = true, rule = $2 WHERE id = $1`, [
      destId,
      { modes: ["general"], albumIds: [], minRating: 3 },
    ]);
    const narrower = await call(OWNER, "PATCH", `/api/publish/destinations/${destId}`, {
      rule: { modes: ["general"], albumIds: [], minRating: 4 },
    });
    expect(narrower.json().confirmedAt).not.toBeNull();
    const wider = await call(OWNER, "PATCH", `/api/publish/destinations/${destId}`, {
      rule: { modes: null, albumIds: [], minRating: 4 },
    });
    expect(wider.json().confirmedAt).toBeNull();
  });

  it("another user's destination is a 404", async () => {
    for (const [method, route] of [
      ["GET", `/api/publish/destinations/${destId}/status`],
      ["PATCH", `/api/publish/destinations/${destId}`],
      ["POST", `/api/publish/destinations/${destId}/preview`],
      ["DELETE", `/api/publish/destinations/${destId}`],
    ] as const) {
      const res = await call(OTHER, method, route, method === "PATCH" ? { name: "Mine now" } : undefined);
      expect(res.statusCode, `${method} ${route}`).toBe(404);
    }
    expect((await call(OTHER, "GET", "/api/publish/destinations")).json().destinations).toEqual([]);
    const row = await db.query(`SELECT name FROM publish_destinations WHERE id = $1`, [destId]);
    expect(row.rows[0].name).toBe("Archive A");
  });

  it("answers 404 to every route where Publish isn't offered, and touches nothing", async () => {
    const before = await db.query(`SELECT * FROM publish_destinations WHERE id = $1`, [destId]);
    const id = `/api/publish/destinations/${destId}`;
    for (const [method, route, payload] of [
      ["GET", "/api/publish/destinations"],
      ["POST", "/api/publish/destinations", { kind: "folder", name: "Archive A", config: { path: root } }],
      ["PATCH", id, { name: "Family Trips" }],
      ["DELETE", id],
      ["POST", `${id}/preview`],
      ["POST", `${id}/confirm`],
      ["POST", `${id}/run`],
      ["POST", `${id}/cancel`],
      ["POST", `${id}/pause`],
      ["POST", `${id}/resume`],
      ["GET", `${id}/status`],
    ] as const) {
      const res = await call(WILDLIFE_ONLY, method, route, payload);
      expect(res.statusCode, `${method} ${route}`).toBe(404);
      expect(res.json().code).toBe("publish_unavailable");
    }
    expect((await db.query(`SELECT * FROM publish_destinations WHERE id = $1`, [destId])).rows).toEqual(before.rows);
    expect((await db.query(`SELECT 1 FROM publish_destinations WHERE user_id = $1`, [WILDLIFE_ONLY])).rowCount).toBe(0);
  });

  it("an Apple Photos destination shows the space its kept copies take, and frees them only when asked", async () => {
    const ids: string[] = [];
    for (const name of ["Keep copies", "Free copies"]) {
      const id = (
        await db.query<{ id: string }>(
          `INSERT INTO publish_destinations (user_id, kind, name) VALUES ($1, 'applePhotos', $2) RETURNING id`,
          [OWNER, name],
        )
      ).rows[0].id;
      const dir = path.join(dataDir, "app-data", "publish-photos", id, "moment", "sha1");
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "IMG_0001.jpg"), Buffer.alloc(1234));
      ids.push(id);
    }
    const listed = (await call(OWNER, "GET", "/api/publish/destinations")).json().destinations;
    expect(listed.find((d: { id: string }) => d.id === ids[0]).keptBytes).toBe(1234);
    expect(listed.find((d: { id: string }) => d.id === destId).keptBytes).toBeNull();
    const kept = path.join(dataDir, "app-data", "publish-photos");
    expect((await call(OWNER, "DELETE", `/api/publish/destinations/${ids[0]}`)).statusCode).toBe(200);
    expect(existsSync(path.join(kept, ids[0]))).toBe(true);
    expect((await call(OWNER, "DELETE", `/api/publish/destinations/${ids[1]}?freeCopies=1`)).statusCode).toBe(200);
    expect(existsSync(path.join(kept, ids[1]))).toBe(false);
  });

  it("removes a destination and its ledger", async () => {
    expect((await call(OWNER, "DELETE", `/api/publish/destinations/${destId}`)).statusCode).toBe(200);
    expect((await db.query(`SELECT 1 FROM publish_destinations WHERE id = $1`, [destId])).rowCount).toBe(0);
  });
});
