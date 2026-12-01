// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The reference vectors a phone ranks against: which species, their hashes, and the batch.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const cache = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? "/tmp"}/lifer-references-test-${process.pid}`;
  process.env.LIFER_CACHE_DIR = dir;
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.SINGLE_USER_MODE = "0";
  return dir;
});

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000c01";
const OTHER = "eeeeeeee-0000-4000-8000-000000000c02";
const KEY = "lifer_test_references_c01";
const REGION = "eeeeeeee-0000-4000-8000-000000000c0f";
const PACK = "zz-test-references-c01";
const sp = (n: number) => `eeeeeeee-0000-4000-8000-000000000c1${n}`;
// MINE: your species. PACKED: a downloaded pack's. ADDED: your checklist addition. THEIRS: another
// user's species only. NO_PHOTO and NO_VECTOR: yours, but never a candidate.
const [MINE, PACKED, ADDED, THEIRS, NO_PHOTO, NO_VECTOR] = [1, 2, 3, 4, 5, 6].map(sp);
const NAMES: Record<string, string> = {
  [MINE]: "Zzref mine",
  [PACKED]: "Zzref packed",
  [ADDED]: "Zzref added",
  [THEIRS]: "Zzref theirs",
  [NO_PHOTO]: "Zzref nophoto",
  [NO_VECTOR]: "Zzref novector",
};
const oneHot = (i: number) => Array.from({ length: 768 }, (_, k) => (k === i ? 1 : 0));

describe.skipIf(!url)("offline identification reference vectors", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let version: string;
  const get = (p: string) => app.inject({ method: "GET", url: p, headers: { "x-api-key": KEY } });
  const post = (names: string[]) =>
    app.inject({
      method: "POST",
      url: "/api/companion/v1/model/references",
      headers: { "x-api-key": KEY },
      payload: { names },
    });
  const ours = (species: { name: string; hash: string }[]) => species.filter((s) => s.name.startsWith("Zzref "));

  const cleanup = async () => {
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM pack_species WHERE pack_id = $1`, [PACK]);
    await db.query(`DELETE FROM downloaded_packs WHERE pack_id = $1`, [PACK]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [Object.keys(NAMES)]);
    await db.query(`DELETE FROM regions WHERE id = $1`, [REGION]);
  };

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    const { hashApiKey } = await import("../auth/apiKeys.js");
    const { installSchemas } = await import("../lib/schema.js");
    const { referenceRoutes } = await import("./references.js");
    version = (await import("@lifer/core/config.js")).EMBEDDING_MODEL_VERSION;
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash) VALUES ($1, 'refs-a@test', 'x'), ($2, 'refs-b@test', 'x')`,
      [USER, OTHER],
    );
    await db.query(
      `INSERT INTO api_keys (user_id, name, key_hash, permissions) VALUES ($1, 'phone', $2, '{companion}')`,
      [USER, hashApiKey(KEY)],
    );
    for (const [i, [id, name]] of Object.entries(NAMES).entries())
      await db.query(
        `INSERT INTO species (id, scientific_name, common_name, taxon_class, gbif_key, family, taxon_order,
                              reference_display_path, reference_license)
         VALUES ($1, $2, $3, 'aves', $4, 'Zzrefidae', 'Zzrefiformes', $5, 'cc-by')`,
        [id, name, `${name} bird`, 980970 + i, id === NO_PHOTO ? null : "/nowhere/r.webp"],
      );
    for (const id of [MINE, NO_PHOTO, NO_VECTOR])
      await db.query(`INSERT INTO user_species (user_id, species_id) VALUES ($1, $2)`, [USER, id]);
    await db.query(`INSERT INTO user_species (user_id, species_id) VALUES ($1, $2)`, [OTHER, THEIRS]);
    await db.query(
      `INSERT INTO downloaded_packs (pack_id, region, species_count, bytes) VALUES ($1, 'Zzrefland', 1, 1)`,
      [PACK],
    );
    await db.query(`INSERT INTO pack_species (pack_id, species_id) VALUES ($1, $2)`, [PACK, PACKED]);
    await db.query(`INSERT INTO regions (id, name) VALUES ($1, 'Zzrefland')`, [REGION]);
    await db.query(`INSERT INTO region_species_user_added (user_id, region_id, species_id) VALUES ($1, $2, $3)`, [
      USER,
      REGION,
      ADDED,
    ]);
    // Every candidate has a vector of some kind: MINE a reference, PACKED two gallery photos, ADDED text.
    for (const [i, id] of [MINE, THEIRS, NO_PHOTO].entries())
      await db.query(
        `INSERT INTO species_reference_embeddings (species_id, embedding, model_version) VALUES ($1, $2, $3)`,
        [id, oneHot(i), version],
      );
    for (const [i, license] of ["cc-by", "cc-by-nc"].entries()) {
      const photo = await db.query<{ id: string }>(
        `INSERT INTO species_reference_photos (species_id, photo_url, credit, license) VALUES ($1, $3, 'x', $2) RETURNING id`,
        [PACKED, license, `https://example.org/p${i}.jpg`],
      );
      await db.query(
        `INSERT INTO species_reference_gallery_embeddings (reference_photo_id, species_id, embedding, model_version, license)
         VALUES ($1, $2, $3, $4, $5)`,
        [photo.rows[0].id, PACKED, oneHot(10 + i), version, license],
      );
    }
    const { TEXT_MODEL_VERSION } = await import("@lifer/core/species/textEmbedding.js");
    await db.query(`INSERT INTO species_text_embeddings (species_id, embedding, model_version) VALUES ($1, $2, $3)`, [
      ADDED,
      oneHot(20),
      TEXT_MODEL_VERSION,
    ]);
    app = Fastify();
    installSchemas(app);
    await app.register(cookie);
    await app.register(referenceRoutes, { prefix: "/api" });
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

  it("needs a key", async () => {
    expect((await app.inject({ method: "GET", url: "/api/companion/v1/model/references" })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "POST", url: "/api/companion/v1/model/references", payload: { names: ["a"] } }))
        .statusCode,
    ).toBe(401);
  });

  it("is empty until the hub has a suggestion model", async () => {
    expect((await get("/api/companion/v1/model/references")).json()).toEqual({
      space: null,
      modelVersion: null,
      species: [],
    });
    const { clipModel } = await import("@lifer/core/species/clipModel.js");
    mkdirSync(path.dirname(clipModel.path), { recursive: true });
    writeFileSync(clipModel.path, "model");
  });

  it("lists your species, downloaded packs' and your additions, each once with a vector and a photo", async () => {
    const index = (await get("/api/companion/v1/model/references")).json();
    expect(index).toMatchObject({ space: "clip", modelVersion: version });
    expect(ours(index.species).map((s) => s.name)).toEqual(["Zzref added", "Zzref mine", "Zzref packed"]);
    for (const s of ours(index.species)) expect(s.hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it("sends a batch with the index's hashes, float16 vectors and licences, leaving out unknown names", async () => {
    const index = ours((await get("/api/companion/v1/model/references")).json().species);
    const res = await post(["Zzref packed", "Zzref mine", "Zzref added", "Zzref theirs", "Nobody here"]);
    expect(res.statusCode).toBe(200);
    const batch = res.json();
    expect(batch).toMatchObject({ space: "clip", modelVersion: version });
    expect(batch.items.map((i: { name: string; hash: string }) => [i.name, i.hash])).toEqual(
      index.map((s) => [s.name, s.hash]),
    );
    const [added, mine, packed] = batch.items;
    expect(mine).toMatchObject({
      commonName: "Zzref mine bird",
      genus: "Zzref",
      family: "Zzrefidae",
      order: "Zzrefiformes",
      taxonClass: "aves",
      refLicense: "cc-by",
      gallery: [],
      galleryLicenses: [],
      text: null,
    });
    const { float16BitsToFloat32 } = await import("@lifer/core/species/galleryEmbeddingsFormat.js");
    const decode = (b64: string) => {
      const b = Buffer.from(b64, "base64");
      return Array.from({ length: b.length / 2 }, (_, k) => float16BitsToFloat32(b.readUInt16LE(k * 2)));
    };
    expect(decode(mine.ref)).toEqual(oneHot(0));
    expect(packed.ref).toBeNull();
    expect(packed.gallery).toHaveLength(2);
    const hot = packed.gallery.map((g: string) => decode(g).indexOf(1));
    // Each licence sits beside its own vector.
    expect(packed.galleryLicenses).toEqual(hot.map((h: number) => ["cc-by", "cc-by-nc"][h - 10]));
    expect(decode(added.text)).toEqual(oneHot(20));
  });

  it("changes a species' hash when its vectors change, and only that one", async () => {
    const before = ours((await get("/api/companion/v1/model/references")).json().species);
    await db.query(
      `UPDATE species_reference_embeddings SET embedding = $2, computed_at = now() + interval '1 second' WHERE species_id = $1`,
      [MINE, oneHot(5)],
    );
    const after = ours((await get("/api/companion/v1/model/references")).json().species);
    const changed = after.filter((s, i) => s.hash !== before[i].hash).map((s) => s.name);
    expect(changed).toEqual(["Zzref mine"]);
  });

  it("refuses an empty or oversized batch", async () => {
    expect((await post([])).statusCode).toBe(400);
    expect((await post(Array.from({ length: 201 }, (_, i) => `Zzref ${i}`))).statusCode).toBe(400);
    expect((await post(["x".repeat(201)])).statusCode).toBe(400);
  });
});
