// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The hub ranking vectors a phone computed with the hub's model.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const cache = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? "/tmp"}/lifer-phone-suggest-test-${process.pid}`;
  process.env.LIFER_CACHE_DIR = dir;
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.SINGLE_USER_MODE = "0";
  return dir;
});

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000d01";
const KEY = "lifer_test_phone_suggest_d01";
const SPECIES = ["eeeeeeee-0000-4000-8000-000000000d11", "eeeeeeee-0000-4000-8000-000000000d12"];
const oneHot = (i: number) => Array.from({ length: 768 }, (_, k) => (k === i ? 1 : 0));

describe.skipIf(!url)("phone suggestions checked by the hub", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let version: string;
  let encode: (v: number[]) => string;
  const suggest = (payload: object, key: string | null = KEY) =>
    app.inject({
      method: "POST",
      url: "/api/companion/v1/suggest",
      headers: key ? { "x-api-key": key } : {},
      payload,
    });

  const cleanup = async () => {
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [SPECIES]);
  };

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    const { hashApiKey } = await import("../auth/apiKeys.js");
    const { installSchemas } = await import("../lib/schema.js");
    const { phoneSuggestRoutes } = await import("./phoneSuggest.js");
    encode = (await import("./searchModel.js")).encodeVector;
    version = (await import("@lifer/core/config.js")).EMBEDDING_MODEL_VERSION;
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'phone-suggest@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO api_keys (user_id, name, key_hash, permissions) VALUES ($1, 'phone', $2, '{companion}')`,
      [USER, hashApiKey(KEY)],
    );
    for (const [i, id] of SPECIES.entries()) {
      await db.query(
        `INSERT INTO species (id, scientific_name, common_name, taxon_class, gbif_key, reference_display_path)
         VALUES ($1, $2, $3, 'aves', $4, '/nowhere/r.webp')`,
        [id, `Zzsuggest ${i}`, `Suggest Bird ${i}`, 980990 + i],
      );
      await db.query(`INSERT INTO user_species (user_id, species_id) VALUES ($1, $2)`, [USER, id]);
      await db.query(
        `INSERT INTO species_reference_embeddings (species_id, embedding, model_version) VALUES ($1, $2, $3)`,
        [id, oneHot(i), version],
      );
    }
    app = Fastify();
    installSchemas(app);
    await app.register(cookie);
    await app.register(phoneSuggestRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (db) {
      await cleanup();
      await db.end();
    }
    rmSync(cache, { recursive: true, force: true });
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  it("needs a key, and a model on the hub", async () => {
    expect((await suggest({ vectors: [encode(oneHot(0))], modelVersion: version }, null)).statusCode).toBe(401);
    expect((await suggest({ vectors: [encode(oneHot(0))], modelVersion: version })).statusCode).toBe(503);
    const { clipModel } = await import("@lifer/core/species/clipModel.js");
    mkdirSync(path.dirname(clipModel.path), { recursive: true });
    writeFileSync(clipModel.path, "model");
  });

  it("refuses vectors from another model, and ones that aren't 768 numbers", async () => {
    const other = await suggest({ vectors: [encode(oneHot(0))], modelVersion: "bioclip-2-v0" });
    expect(other.statusCode).toBe(409);
    expect(other.json().error).toBeTruthy();
    expect((await suggest({ vectors: [encode([1, 0, 0])], modelVersion: version })).statusCode).toBe(400);
    expect((await suggest({ vectors: [], modelVersion: version })).statusCode).toBe(400);
    const five = Array.from({ length: 5 }, () => encode(oneHot(0)));
    expect((await suggest({ vectors: five, modelVersion: version })).statusCode).toBe(400);
  });

  it("ranks the phone's vectors as the hub would", async () => {
    const res = await suggest({
      vectors: [encode(oneHot(1))],
      modelVersion: version,
      takenAt: "2026-05-01T08:00:00Z",
      lat: 0.01,
      lon: -150.01,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ modelVersion: version, regionId: null });
    expect(body.suggestions[0]).toMatchObject({ id: SPECIES[1], scientific_name: "Zzsuggest 1" });
    expect(body.suggestions.length).toBeLessThanOrEqual(5);
  });
});
