// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The desktop-only routes (drives, migrating to a server, deleting the local library), run in
// desktop mode: each checks its input against its schema before the handler runs.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const LOCAL_EMAIL = "local@lifer.app";
const PLATFORM_ID = "lifer-test-volume-741";
const MISSING = "eeeeeeee-0000-4000-8000-0000000007ff";
const invalid = (pattern: RegExp) => ({ error: expect.stringMatching(pattern), code: "invalid_request" });

// Desktop mode answers only the app's own window, which presents the per-launch secret.
const LAUNCH_TOKEN = "storage-test-launch-token";
const DESKTOP_HEADERS = { "x-lifer-launch-token": LAUNCH_TOKEN };

describe.skipIf(!url)("desktop-only storage and migration routes", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let createdLocalUser = false;
  let volumeId: string;

  const call = (method: "POST" | "PUT" | "DELETE", route: string, payload?: unknown) =>
    app.inject({ method, url: route, headers: DESKTOP_HEADERS, payload: payload as object });
  const label = async () =>
    (await db.query(`SELECT label FROM storage_volumes WHERE id = $1`, [volumeId])).rows[0]?.label;

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-desktop-routes-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_LAUNCH_TOKEN = LAUNCH_TOKEN;
    // A developer's .env may switch the launch secret off; these tests check the real path.
    process.env.LIFER_ALLOW_UNTOKENED_DESKTOP = "0";
    db = new pg.Pool({ connectionString: url });
    createdLocalUser = (await db.query(`SELECT 1 FROM users WHERE email = $1`, [LOCAL_EMAIL])).rowCount === 0;
    const { storageVolumesRoutes } = await import("./routes.js");
    const { deleteLocalLibraryRoutes } = await import("../settings/deleteLocalLibrary.js");

    app = Fastify();
    await app.register(storageVolumesRoutes, { prefix: "/api" });
    await app.register(deleteLocalLibraryRoutes, { prefix: "/api" });
    await app.ready();

    // Desktop mode signs every request in as the local user, created on first use.
    expect(
      (await app.inject({ method: "GET", url: "/api/storage-volumes", headers: DESKTOP_HEADERS })).statusCode,
    ).toBe(200);
    const user = await db.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [LOCAL_EMAIL]);
    await db.query(`DELETE FROM storage_volumes WHERE platform_volume_id = $1`, [PLATFORM_ID]);
    volumeId = (
      await db.query<{ id: string }>(
        `INSERT INTO storage_volumes (user_id, label, platform_volume_id, last_known_mount_path)
         VALUES ($1, 'Field drive', $2, '/Volumes/LiferTest741') RETURNING id`,
        [user.rows[0].id, PLATFORM_ID],
      )
    ).rows[0].id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await db.query(`DELETE FROM storage_volumes WHERE platform_volume_id = $1`, [PLATFORM_ID]);
    if (createdLocalUser) await db.query(`DELETE FROM users WHERE email = $1`, [LOCAL_EMAIL]);
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("lists a connected drive without invalidating Collection's cache", async () => {
    const { listMountedVolumes } = await import("./volumeIdentity.js");
    const [mounted] = await listMountedVolumes();
    if (!mounted) return;
    const { user_id } = (await db.query(`SELECT user_id FROM storage_volumes WHERE id = $1`, [volumeId])).rows[0];
    const connectedId = (
      await db.query<{ id: string }>(
        `INSERT INTO storage_volumes (user_id, label, platform_volume_id, last_known_mount_path)
         VALUES ($1, 'Connected drive', $2, $3) ON CONFLICT DO NOTHING RETURNING id`,
        [user_id, mounted.platformVolumeId, mounted.mountPath],
      )
    ).rows[0]?.id;
    if (!connectedId) return;
    const version = async () => (await db.query(`SELECT last_value::text AS v FROM collection_data_version`)).rows[0].v;
    try {
      const before = await version();
      const res = await app.inject({ method: "GET", url: "/api/storage-volumes", headers: DESKTOP_HEADERS });
      expect(res.json().volumes.find((v: { id: string }) => v.id === connectedId)?.connected).toBe(true);
      expect(await version()).toBe(before);
    } finally {
      await db.query(`DELETE FROM storage_volumes WHERE id = $1`, [connectedId]);
    }
  });

  it("renames a drive, trimming the label", async () => {
    const res = await call("PUT", `/api/storage-volumes/${volumeId}`, { label: "  Card 2  " });
    expect([res.statusCode, res.json()]).toEqual([200, { ok: true }]);
    expect(await label()).toBe("Card 2");
  });

  it.each([
    ["a blank label", { label: "   " }, /^Invalid body: label must match pattern/],
    ["a number for a label", { label: 7 }, /^Invalid body: label must be string$/],
    ["no label", {}, /^Invalid body: label is required$/],
    ["an unknown field", { label: "x", path: "/y" }, /^Invalid body: unexpected field path$/],
  ])("refuses %s when renaming a drive", async (_name, payload, error) => {
    const res = await call("PUT", `/api/storage-volumes/${volumeId}`, payload);
    expect([res.statusCode, res.json()]).toEqual([400, invalid(error)]);
    expect(await label()).toBe("Card 2");
  });

  it("answers a malformed drive id like an unknown one", async () => {
    for (const [method, suffix, payload] of [
      ["PUT", "", { label: "x" }],
      ["PUT", "/default", {}],
      ["DELETE", "", undefined],
    ] as const) {
      for (const id of ["nope", MISSING]) {
        const res = await call(method, `/api/storage-volumes/${id}${suffix}`, payload);
        // DELETE answers ok for an unknown well-formed id: unregistering is idempotent.
        if (method === "DELETE" && id === MISSING) expect(res.statusCode).toBe(200);
        else
          expect([method, suffix, id, res.statusCode, res.json()]).toEqual([
            method,
            suffix,
            id,
            404,
            { error: "Drive not found" },
          ]);
      }
    }
  });

  it.each([
    ["no path", { label: "x" }, /^Invalid body: path is required$/],
    ["a path that isn't text", { path: ["/Volumes/x"], label: "x" }, /^Invalid body: path must be string$/],
    ["a blank label", { path: "/Volumes/x", label: "" }, /^Invalid body: label must match pattern/],
  ])("refuses %s when registering a drive", async (_name, payload, error) => {
    const res = await call("POST", "/api/storage-volumes", payload);
    expect([res.statusCode, res.json()]).toEqual([400, invalid(error)]);
  });

  it("keeps the absolute-path check for a new drive in the handler", async () => {
    const res = await call("POST", "/api/storage-volumes", { path: "relative/folder", label: "x" });
    expect([res.statusCode, res.json()]).toEqual([400, { error: "path must be an absolute folder path" }]);
  });

  it("connects only a share Lifer remembers, never an address from the request", async () => {
    const unknown = await call("POST", "/api/storage-volumes/library-locations/connect", {
      mountPath: "/Volumes/lifer-test-never-seen-741",
    });
    expect([unknown.statusCode, unknown.json()]).toEqual([404, { error: "Lifer doesn't know which share that is" }]);
    const withUrl = await call("POST", "/api/storage-volumes/library-locations/connect", {
      mountPath: "/Volumes/x",
      url: "smb://evil/share",
    });
    expect([withUrl.statusCode, withUrl.json()]).toEqual([400, invalid(/^Invalid body: unexpected field url$/)]);
  });

  it("needs confirm: true to delete the local library, and then still the push gate", async () => {
    for (const payload of [{}, { confirm: false }, { confirm: "true" }, { confirm: true, all: true }]) {
      const res = await call("POST", "/api/settings/delete-local-library", payload);
      expect([payload, res.statusCode, res.json().code]).toEqual([payload, 400, "invalid_request"]);
    }
    const gated = await call("POST", "/api/settings/delete-local-library", { confirm: true });
    expect([gated.statusCode, gated.json()]).toEqual([
      409,
      { error: "Local files can only be deleted once this library is linked to a server." },
    ]);
  });
});
