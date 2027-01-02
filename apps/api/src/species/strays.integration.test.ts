// Runs only with TEST_DATABASE_URL pointing at a migrated test database:
//   TEST_DATABASE_URL=postgres://lifer:lifer@localhost:5432/lifer_test npx vitest run strays
// Check for strays: from stored vectors, a photo that looks like another species is flagged, a set
// filed under the wrong species reads as one, photos with no vector are skipped, and Keep sticks.
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "ffffffff-0000-4000-8000-000000000a01";
const REGION = "ffffffff-0000-4000-8000-000000000a02";
const OWL = "ffffffff-0000-4000-8000-000000000a03";
const HAWK = "ffffffff-0000-4000-8000-000000000a04";
const WREN = "ffffffff-0000-4000-8000-000000000a05";
const FINCH = "ffffffff-0000-4000-8000-000000000a06";
// Not on the region's list.
const ROBIN = "ffffffff-0000-4000-8000-000000000a07";
const OTHER_USER = "ffffffff-0000-4000-8000-000000000a08";
// No reference photo, as a custom species: never ranked.
const MOTH = "ffffffff-0000-4000-8000-000000000a09";
// A photo but no catalog vectors: never ranked either.
const BEETLE = "ffffffff-0000-4000-8000-000000000a0a";
const ALL_SPECIES = [OWL, HAWK, WREN, FINCH, ROBIN, MOTH, BEETLE];

// `as.user` is who's signed in; `as.gate`, while set, holds the check before it ranks.
const as = vi.hoisted(() => ({ user: "ffffffff-0000-4000-8000-000000000a01", gate: null as Promise<void> | null }));
vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: as.user, email: "strays@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});
// No model download in tests: rank in the CLIP space the fixture vectors are stored in.
vi.mock("@lifer/core/species/embeddings.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("@lifer/core/species/embeddings.js")>();
  return {
    ...real,
    suggestionVectorKind: async () => ({ kind: "clip-crop" as const, space: real.CLIP_SPACE }),
    rankSpeciesBatch: async (...args: Parameters<typeof real.rankSpeciesBatch>) => {
      await as.gate;
      return real.rankSpeciesBatch(...args);
    },
  };
});

// One-hot references; a photo "of" a species leans on its reference (0.8) with some noise of its
// own, so it matches its own stored vector better than any reference.
const vec = (i: number) => Array.from({ length: 768 }, (_, k) => (k === i ? 1 : 0));
const photoVec = (i: number) => Array.from({ length: 768 }, (_, k) => (k === i ? 0.8 : k === 700 ? 0.6 : 0));

describe.skipIf(!url)("check for strays", () => {
  let db: pg.Pool;
  let app: FastifyInstance;
  let n = 0;

  async function photo(speciesId: string, vector: number | null): Promise<string> {
    const { EMBEDDING_MODEL_VERSION } = await import("@lifer/core/config.js");
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, region_id) VALUES ($1, $2, $3, $4) RETURNING id`,
        [USER, speciesId, `strays-${n++}`, REGION],
      )
    ).rows[0].id;
    if (vector !== null)
      await db.query(`INSERT INTO capture_embeddings (capture_id, embedding, model_version) VALUES ($1, $2, $3)`, [
        id,
        photoVec(vector),
        EMBEDDING_MODEL_VERSION,
      ]);
    return id;
  }

  async function check(speciesId: string) {
    expect((await app.inject({ method: "POST", url: `/species/${speciesId}/strays` })).statusCode).toBe(202);
    for (;;) {
      const status = (await app.inject({ method: "GET", url: `/species/${speciesId}/strays` })).json();
      if (!status.running) return status;
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  async function cleanup() {
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM region_species WHERE region_id = $1`, [REGION]);
    await db.query(`DELETE FROM regions WHERE id = $1`, [REGION]);
    await db.query(`DELETE FROM species_reference_embeddings WHERE species_id = ANY($1)`, [ALL_SPECIES]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [ALL_SPECIES]);
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    const { EMBEDDING_MODEL_VERSION } = await import("@lifer/core/config.js");
    const names = [
      "Stray Test Owl",
      "Stray Test Hawk",
      "Stray Test Wren",
      "Stray Test Finch",
      "Stray Test Robin",
      "Stray Test Moth",
      "Stray Test Beetle",
    ];
    for (const [i, id] of ALL_SPECIES.entries()) {
      await db.query(
        `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class, reference_photo, reference_credit, reference_license)
         VALUES ($1, $2, $3, $4, 'aves', $5, 'Test', 'CC0')`,
        [id, 920100 + i, `Strayus testus${i}`, names[i], id === MOTH ? null : "https://example.com/stray.jpg"],
      );
      if (id !== BEETLE)
        await db.query(
          `INSERT INTO species_reference_embeddings (species_id, embedding, model_version) VALUES ($1, $2, $3)`,
          [id, vec(i), EMBEDDING_MODEL_VERSION],
        );
    }
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'strays@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO regions (id, name, parent_id, external_codes) VALUES ($1, 'Straytestland', NULL, '{ZZ-ST}')`,
      [REGION],
    );
    await db.query(`INSERT INTO region_species (region_id, species_id) SELECT $1, unnest($2::uuid[])`, [
      REGION,
      ALL_SPECIES.filter((id) => id !== ROBIN),
    ]);
    const { invalidateSuggestionCache } = await import("@lifer/core/species/embeddings.js");
    invalidateSuggestionCache();
    const { strayRoutes } = await import("./strays.js");
    app = Fastify();
    await app.register(strayRoutes);
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await cleanup();
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  it("flags only the stray in a set, skips photos with no vector, and a kept one stays unflagged", async () => {
    for (let i = 0; i < 4; i++) await photo(OWL, 0);
    const stray = await photo(OWL, 1);
    await photo(OWL, null);
    // A whole set of Finch photos that look like Wren: it must not vouch for the Owl set's stray.
    for (let i = 0; i < 3; i++) await photo(FINCH, 2);

    const status = await check(OWL);
    expect(status.error).toBeNull();
    expect(status.result).toMatchObject({ speciesId: OWL, checked: 5, skipped: 1, wholeSet: null });
    expect(status.result.strays).toEqual([
      expect.objectContaining({ captureId: stray, species: expect.objectContaining({ id: HAWK }) }),
    ]);

    // Keep: gone from this check's list and from the next one; undone, it's flagged again.
    const keep = (kept: boolean) =>
      app.inject({ method: "PUT", url: `/species/${OWL}/strays/kept`, payload: { captureIds: [stray], kept } });
    expect((await keep(true)).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/species/${OWL}/strays` })).json().result.strays).toEqual([]);
    expect((await check(OWL)).result.strays).toEqual([]);
    await keep(false);
    expect((await check(OWL)).result.strays).toHaveLength(1);
  });

  it("says a set filed under the wrong species is probably another one", async () => {
    const status = await check(FINCH);
    expect(status.result.strays).toHaveLength(3);
    expect(status.result.wholeSet).toMatchObject({ id: WREN, common_name: "Stray Test Wren" });
    // Another species' results never show on this page.
    const other = (await app.inject({ method: "GET", url: `/species/${OWL}/strays` })).json();
    expect(other.result).toBeNull();
  });

  it("flags a set filed as a species that isn't on the region's list", async () => {
    for (let i = 0; i < 3; i++) await photo(ROBIN, 3);
    const status = await check(ROBIN);
    expect(status.result.strays).toHaveLength(3);
    expect(status.result.wholeSet).toMatchObject({ id: FINCH });
  });

  it("skips, never flags, photos of a species with no reference photo", async () => {
    for (let i = 0; i < 3; i++) await photo(MOTH, 3);
    const status = await check(MOTH);
    expect(status.result).toMatchObject({ checked: 0, skipped: 3, strays: [], wholeSet: null });
  });

  it("skips, never flags, photos of a species with no catalog vectors", async () => {
    for (let i = 0; i < 3; i++) await photo(BEETLE, 3);
    const status = await check(BEETLE);
    expect(status.result).toMatchObject({ checked: 0, skipped: 3, strays: [], wholeSet: null });
  });

  it("keeps results to their user, refuses a second run, cancels, and 404s an unknown species", async () => {
    let open!: () => void;
    as.gate = new Promise((r) => (open = r));
    const start = () => app.inject({ method: "POST", url: `/species/${OWL}/strays` });
    expect((await start()).statusCode).toBe(202);
    expect((await start()).statusCode).toBe(409);

    as.user = OTHER_USER;
    const theirs = (await app.inject({ method: "GET", url: `/species/${OWL}/strays` })).json();
    expect(theirs).toMatchObject({ running: false, result: null });
    expect((await app.inject({ method: "POST", url: "/species/strays/cancel" })).json()).toEqual({ cancelled: false });
    as.user = USER;

    expect((await app.inject({ method: "POST", url: "/species/strays/cancel" })).json()).toEqual({ cancelled: true });
    as.gate = null;
    open();
    for (;;) {
      const status = (await app.inject({ method: "GET", url: `/species/${OWL}/strays` })).json();
      if (!status.running) {
        expect(status).toMatchObject({ cancelled: true, result: null });
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    const unknown = await app.inject({
      method: "PUT",
      url: `/species/ffffffff-0000-4000-8000-0000000000ff/strays/kept`,
      payload: { captureIds: [OWL], kept: true },
    });
    expect(unknown.statusCode).toBe(404);
  });
});
