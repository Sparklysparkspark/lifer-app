// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The image model and detector a phone downloads to suggest species offline.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const cache = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? "/tmp"}/lifer-image-model-test-${process.pid}`;
  process.env.LIFER_CACHE_DIR = dir;
  // An overridden URL has no known checksum, so the hub hashes the file itself.
  process.env.EMBEDDING_MODEL_URL = "https://example.invalid/clip.onnx";
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.SINGLE_USER_MODE = "0";
  return dir;
});

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000b01";
const KEY = "lifer_test_image_model_b01";
const ENCODER = Buffer.from("image encoder bytes that must arrive intact".repeat(50));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

describe.skipIf(!url)("offline identification model", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  const get = (p: string, headers: Record<string, string> = {}) =>
    app.inject({ method: "GET", url: p, headers: { "x-api-key": KEY, ...headers } });

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    const { hashApiKey } = await import("../auth/apiKeys.js");
    const { installSchemas } = await import("../lib/schema.js");
    const { imageModelRoutes } = await import("./imageModel.js");
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'image-model@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO api_keys (user_id, name, key_hash, permissions) VALUES ($1, 'phone', $2, '{companion}')`,
      [USER, hashApiKey(KEY)],
    );
    app = Fastify();
    installSchemas(app);
    await app.register(cookie);
    await app.register(imageModelRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
      await db.end();
    }
    rmSync(cache, { recursive: true, force: true });
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  it("needs a key", async () => {
    expect((await app.inject({ method: "GET", url: "/api/companion/v1/model/image" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/companion/v1/model/image/encoder" })).statusCode).toBe(401);
  });

  it("has nothing to offer before the hub has a suggestion model", async () => {
    expect((await get("/api/companion/v1/model/image")).json()).toEqual({
      available: false,
      space: null,
      modelVersion: null,
      pipelineVersion: 2,
      dimension: 768,
      inputSize: 224,
      files: [],
    });
    expect((await get("/api/companion/v1/model/image/encoder")).statusCode).toBe(404);
  });

  it("lists the active model and the bundled detector, and serves them with Range", async () => {
    const { clipModel } = await import("@lifer/core/species/clipModel.js");
    const { BASIC_DETECTOR_MODEL_PATH } = await import("@lifer/core/species/inference.js");
    const { EMBEDDING_MODEL_VERSION } = await import("@lifer/core/config.js");
    mkdirSync(path.dirname(clipModel.path), { recursive: true });
    writeFileSync(clipModel.path, ENCODER);
    const detector = readFileSync(BASIC_DETECTOR_MODEL_PATH);

    const manifest = (await get("/api/companion/v1/model/image")).json();
    expect(manifest).toMatchObject({ available: true, space: "clip", modelVersion: EMBEDDING_MODEL_VERSION });
    expect(manifest.files).toEqual([
      { name: "encoder", size: ENCODER.length, sha256: sha(ENCODER), url: "/api/companion/v1/model/image/encoder" },
      { name: "detector", size: detector.length, sha256: sha(detector), url: "/api/companion/v1/model/image/detector" },
    ]);

    const whole = await get("/api/companion/v1/model/image/encoder");
    expect(whole.statusCode).toBe(200);
    expect(whole.rawPayload.equals(ENCODER)).toBe(true);
    expect(whole.headers["x-content-sha256"]).toBe(sha(ENCODER));
    const part = await get("/api/companion/v1/model/image/encoder", { range: "bytes=100-199" });
    expect(part.statusCode).toBe(206);
    expect(part.headers["content-range"]).toBe(`bytes 100-199/${ENCODER.length}`);
    expect(part.rawPayload.equals(ENCODER.subarray(100, 200))).toBe(true);
    const det = await get("/api/companion/v1/model/image/detector", { range: "bytes=0-9" });
    expect(det.statusCode).toBe(206);
    expect(det.headers["x-content-sha256"]).toBe(sha(detector));
    for (const bad of ["passwd", "constructor"])
      expect((await get(`/api/companion/v1/model/image/${bad}`)).statusCode).toBe(404);
  });
});
