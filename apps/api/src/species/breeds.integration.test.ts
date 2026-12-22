// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Breeds on the Domestic Dog page: off by default, suggested from the picture once on, counted only
// once the user sets or confirms them.
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DOG_BREEDS } from "@lifer/shared";

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
});

const url = process.env.TEST_DATABASE_URL;
const USER = "ffffffff-0000-4000-8000-000000000a11";
const DOG = "ffffffff-0000-4000-8000-000000000a20";
const OWL = "ffffffff-0000-4000-8000-000000000a21";
const CAT = "ffffffff-0000-4000-8000-000000000a22";
const SHEPHERD = "ffffffff-0000-4000-8000-000000000a30";
const UNREAD = "ffffffff-0000-4000-8000-000000000a31";

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: USER, email: "breeds@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});
// Each breed prompt gets its own axis, so a photo vector on one axis reads as exactly that breed.
vi.mock("@lifer/core/species/textEmbedding.js", () => ({
  isTextModelDownloaded: () => true,
  embedTextVectors: async (texts: string[]) =>
    texts.map((_, i) => {
      const v = new Float32Array(texts.length);
      v[i] = 1;
      return v;
    }),
}));

describe.skipIf(!url)("breed routes", () => {
  let app: FastifyInstance;
  let db: pg.Pool;

  const cleanup = async () => {
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1::uuid[])`, [[DOG, OWL, CAT]]);
  };

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'breeds@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES
         ($1, -9201, 'Canis familiaris', 'Domestic Dog', 'mammalia'),
         ($2, -9202, 'Lophostrix cristata', 'Crested Owl', 'aves'),
         ($3, -9203, 'Felis catus', 'Domestic Cat', 'mammalia')`,
      [DOG, OWL, CAT],
    );
    await db.query(
      `INSERT INTO captures_all (id, user_id, species_id, fingerprint) VALUES
         ($1, $3, $4, 'breeds-a'), ($2, $3, $4, 'breeds-b')`,
      [SHEPHERD, UNREAD, USER, DOG],
    );
    const { EMBEDDING_MODEL_VERSION } = await import("@lifer/core/config.js");
    const vector = DOG_BREEDS.map((b) => (b === "German Shepherd" ? 1 : 0));
    await db.query(`INSERT INTO capture_embeddings (capture_id, embedding, model_version) VALUES ($1, $2, $3)`, [
      SHEPHERD,
      vector,
      EMBEDDING_MODEL_VERSION,
    ]);
    const { breedRoutes } = await import("./breeds.js");
    app = Fastify();
    await app.register(async (api) => api.register(breedRoutes), { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await cleanup();
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  const list = async () => (await app.inject({ url: `/api/species/${DOG}/breeds` })).json();
  const setBreed = (breed: string | null, species = DOG) =>
    app.inject({
      method: "PUT",
      url: `/api/species/${species}/breeds/photos`,
      payload: { captureIds: [SHEPHERD], breed },
    });

  it("shows nothing about breeds until the user turns them on", async () => {
    expect(await list()).toEqual({ kind: "dog", enabled: false, total: 0, photographed: 0, photos: [] });
  });

  it("suggests a breed from the picture, uncounted until confirmed", async () => {
    await app.inject({ method: "PUT", url: `/api/species/${DOG}/breeds`, payload: { enabled: true } });
    const body = await list();
    expect(body).toMatchObject({ kind: "dog", enabled: true, total: DOG_BREEDS.length, photographed: 0 });
    expect(body.photos).toEqual(
      expect.arrayContaining([
        { captureId: SHEPHERD, breed: "German Shepherd", suggested: true },
        { captureId: UNREAD, breed: null, suggested: false },
      ]),
    );
  });

  it("counts a confirmed breed, and only a listed breed is accepted", async () => {
    expect((await setBreed("German Shepherd")).statusCode).toBe(200);
    expect(await list()).toMatchObject({ photographed: 1 });
    expect((await setBreed("Wolfdog of Mars")).statusCode).toBe(400);
    expect((await setBreed("Mixed breed")).statusCode).toBe(200);
    expect(await list()).toMatchObject({ photographed: 0 });
  });

  it("treats a cat breed left on a photo now filed as a dog as unset", async () => {
    await db.query(
      `INSERT INTO capture_breeds (capture_id, kind, breed) VALUES ($1, 'cat', 'Abyssinian')
       ON CONFLICT (capture_id, kind) DO UPDATE SET breed = EXCLUDED.breed`,
      [UNREAD],
    );
    expect((await list()).photos).toEqual(
      expect.arrayContaining([{ captureId: UNREAD, breed: null, suggested: false }]),
    );
  });

  it("keeps a dog breed and a cat breed apart on a photo filed as a dog and tagged as a cat", async () => {
    await db.query(`INSERT INTO capture_species (capture_id, species_id) VALUES ($1, $2)`, [SHEPHERD, CAT]);
    await app.inject({ method: "PUT", url: `/api/species/${CAT}/breeds`, payload: { enabled: true } });
    const breedOn = async (species: string) =>
      (await app.inject({ url: `/api/species/${species}/breeds` }))
        .json()
        .photos.find((p: { captureId: string }) => p.captureId === SHEPHERD);
    expect((await setBreed("Beagle")).statusCode).toBe(200);
    expect((await setBreed("Siamese", CAT)).statusCode).toBe(200);
    expect(await breedOn(DOG)).toMatchObject({ breed: "Beagle", suggested: false });
    expect(await breedOn(CAT)).toMatchObject({ breed: "Siamese", suggested: false });
    expect((await setBreed(null, CAT)).statusCode).toBe(200);
    expect(await breedOn(DOG)).toMatchObject({ breed: "Beagle", suggested: false });
  });

  it("never touches a species without breeds, or the species list", async () => {
    expect((await setBreed("Beagle", OWL)).statusCode).toBe(404);
    const species = await db.query(`SELECT count(*)::int AS n FROM species WHERE common_name = 'German Shepherd'`);
    expect(species.rows[0].n).toBe(0);
  });

  it("turns off again", async () => {
    await app.inject({ method: "PUT", url: `/api/species/${DOG}/breeds`, payload: { enabled: false } });
    expect(await list()).toMatchObject({ enabled: false, photos: [] });
  });
});
