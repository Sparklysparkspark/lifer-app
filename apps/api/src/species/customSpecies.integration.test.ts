// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Hybrids from iNaturalist and custom entries: a hybrid is its own entry in its parents' group,
// found without the Other Taxa opt-in; a custom entry is its owner's alone, can be renamed, merged
// into a species (photos and marks move, nothing counted twice) or deleted while empty.
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
});

const url = process.env.TEST_DATABASE_URL;
const USER = "abcdabcd-0000-4000-8000-000000000d01";
const OTHER_USER = "abcdabcd-0000-4000-8000-000000000d02";
const HYBRID = 990_401;
const REAL_GBIF = 990_402;

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown; headers: Record<string, unknown> }) => {
    const id = request.headers["x-test-user"] === "other" ? OTHER_USER : USER;
    request.user = { id, email: `${id}@test` };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});
vi.mock("@lifer/core/species/lazyEnrich.js", () => ({
  enrichSpecies: async () => ({ gallery: [], referencePhoto: null }),
  persistEnrichment: async () => {},
  persistGalleryPromotingMainIfMissing: async () => {},
}));
vi.mock("../lib/collectionState.js", () => ({ scheduleCollectionStateSave: () => {} }));
const refileCaptures = vi.hoisted(() => vi.fn());
vi.mock("../uploads/reorganizeOriginals.js", () => ({ refileCaptures }));

function fakeFetch(input: string | URL | Request): Promise<Response> {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const hybrid = {
    id: HYBRID,
    name: "Zzegretta garzetta × gularis",
    rank: "hybrid",
    preferred_common_name: "zz little egret × western reef-heron",
    iconic_taxon_name: "Aves",
  };
  if (href.includes(`/v1/taxa/${HYBRID}`)) return Promise.resolve(Response.json({ results: [hybrid] }));
  if (href.includes("/v1/taxa?")) return Promise.resolve(Response.json({ results: [hybrid] }));
  // A hybrid's GBIF match is a parent: it must never become that parent.
  if (href.includes("api.gbif.org/v1/species/match"))
    return Promise.resolve(Response.json({ usageKey: REAL_GBIF, family: "Ardeidae", order: "Pelecaniformes" }));
  return Promise.reject(new Error(`unexpected fetch in test: ${href}`));
}

describe.skipIf(!url)("hybrids and custom entries", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let egret: string;

  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", route: string, payload?: object, user = "me") =>
    app.inject({ method, url: `/api${route}`, payload, headers: user === "other" ? { "x-test-user": "other" } : {} });

  async function cleanup() {
    await db.query(`DELETE FROM captures_all WHERE user_id = ANY($1)`, [[USER, OTHER_USER]]);
    await db.query(`DELETE FROM user_species WHERE user_id = ANY($1)`, [[USER, OTHER_USER]]);
    await db.query(`DELETE FROM sync_tombstones WHERE user_id = ANY($1)`, [[USER, OTHER_USER]]);
    await db.query(`DELETE FROM species WHERE owner_user_id = ANY($1) OR inat_taxon_id = $2 OR gbif_key = $3`, [
      [USER, OTHER_USER],
      HYBRID,
      REAL_GBIF,
    ]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [[USER, OTHER_USER]]);
  }

  beforeAll(async () => {
    vi.stubGlobal("fetch", vi.fn(fakeFetch));
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    // Neither user has Other Taxa search on: hybrids don't need it.
    await db.query(
      `INSERT INTO users (id, email, password_hash, any_taxa_search_enabled)
       VALUES ($1, 'cx-a@test', 'x', false), ($2, 'cx-b@test', 'x', false)`,
      [USER, OTHER_USER],
    );
    egret = (
      await db.query<{ id: string }>(
        `INSERT INTO species (gbif_key, scientific_name, common_name, taxon_class, family, taxon_order, sort_order)
         VALUES ($1, 'Zzegretta garzetta', 'Zz Little Egret', 'aves', 'Ardeidae', 'Pelecaniformes', 4242) RETURNING id`,
        [REAL_GBIF],
      )
    ).rows[0].id;
    const { otherTaxaRoutes } = await import("./otherTaxa.js");
    const { customSpeciesRoutes } = await import("./customSpecies.js");
    const { speciesSearchRoutes, ensureSpeciesSearchNames } = await import("./search.js");
    await ensureSpeciesSearchNames();
    app = Fastify();
    await app.register(
      async (api) => {
        await api.register(otherTaxaRoutes);
        await api.register(customSpeciesRoutes);
        await api.register(speciesSearchRoutes);
      },
      { prefix: "/api" },
    );
    await app.ready();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await app?.close();
    await cleanup();
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  it("finds a hybrid without the Other Taxa opt-in and files it with its parents' group", async () => {
    const found = await call("GET", "/species/hybrid-search?q=reef%20heron%20hybrid");
    expect(found.statusCode).toBe(200);
    expect(found.json().results[0]).toMatchObject({ inatTaxonId: HYBRID, rank: "hybrid" });
    // The species search still needs the opt-in.
    expect((await call("GET", "/species/inat-search?q=egret")).statusCode).toBe(403);

    const added = await call("POST", "/species/hybrid", { inatTaxonId: HYBRID });
    expect(added.statusCode).toBe(200);
    const row = (
      await db.query(`SELECT kind, taxon_class, is_other_taxa, gbif_key, family FROM species WHERE id = $1`, [
        added.json().speciesId,
      ])
    ).rows[0];
    expect(row).toMatchObject({ kind: "hybrid", taxon_class: "aves", is_other_taxa: false, family: "Ardeidae" });
    // Its own entry, never the parent GBIF matched.
    expect(added.json().speciesId).not.toBe(egret);
    expect(Number(row.gbif_key)).toBe(-HYBRID);
    // Adding it again is the same entry.
    expect((await call("POST", "/species/hybrid", { inatTaxonId: HYBRID })).json().speciesId).toBe(
      added.json().speciesId,
    );
  });

  it("creates, renames, merges and deletes custom entries, its owner's alone", async () => {
    const created = await call("POST", "/species/custom", {
      name: "  Zzmallard  x domestic duck ",
      nearSpeciesId: egret,
    });
    expect([created.statusCode, created.body]).toEqual([200, expect.any(String)]);
    const id = created.json().speciesId as string;
    const row = (await db.query(`SELECT * FROM species WHERE id = $1`, [id])).rows[0];
    expect(row).toMatchObject({
      kind: "custom",
      owner_user_id: USER,
      scientific_name: "Zzmallard x domestic duck",
      taxon_class: "aves",
      family: "Ardeidae",
      sort_order: 4242,
    });
    expect(row.enriched_at).not.toBeNull();

    // The same name again, or a species' name, is refused.
    expect((await call("POST", "/species/custom", { name: "zzmallard x DOMESTIC duck" })).statusCode).toBe(409);
    expect((await call("POST", "/species/custom", { name: "Zzegretta garzetta" })).statusCode).toBe(409);
    expect((await call("POST", "/species/custom", { name: "x", taxonClass: "dragons" })).statusCode).toBe(400);

    const search = async (user: string) =>
      (
        (await call("GET", "/species?q=zzmallard", undefined, user)).json().results as { id: string; kind: string }[]
      ).map((r) => [r.id, r.kind]);
    expect(await search("me")).toContainEqual([id, "custom"]);
    expect(await search("other")).toEqual([]);
    expect((await call("PATCH", `/species/${id}/custom`, { name: "Zzempidonax sp." }, "other")).statusCode).toBe(404);

    // A photo of it, a seen mark on the egret: the merge moves the photo and keeps one collected row.
    const capture = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at) VALUES ($1, $2, 'cx-1', '2026-05-01') RETURNING id`,
        [USER, id],
      )
    ).rows[0].id;
    await db.query(
      `INSERT INTO user_species (user_id, species_id, state, first_collected, is_target) VALUES ($1, $2, 'collected', '2026-05-01', true)`,
      [USER, id],
    );
    await db.query(`INSERT INTO user_species (user_id, species_id, state) VALUES ($1, $2, 'seen')`, [USER, egret]);
    await db.query(`INSERT INTO user_archived_species (user_id, species_id) VALUES ($1, $2)`, [USER, id]);

    const renamed = await call("PATCH", `/species/${id}/custom`, { name: "Zzempidonax sp." });
    expect(renamed.statusCode).toBe(200);
    expect(refileCaptures).toHaveBeenLastCalledWith(USER, { captureIds: [capture] });
    // Phones know it by name: the old name's mark is withdrawn.
    expect(
      (await db.query(`SELECT ref FROM sync_tombstones WHERE user_id = $1 AND kind = 'user_species'`, [USER])).rows,
    ).toEqual([{ ref: "Zzmallard x domestic duck" }]);
    expect((await call("DELETE", `/species/${id}/custom`)).statusCode).toBe(409);

    const merged = await call("POST", `/species/${id}/merge`, { speciesId: egret });
    expect([merged.statusCode, merged.json()]).toEqual([200, { ok: true, moved: 1 }]);
    expect((await db.query(`SELECT species_id FROM captures_all WHERE id = $1`, [capture])).rows[0].species_id).toBe(
      egret,
    );
    const marks = (await db.query(`SELECT species_id, state, is_target FROM user_species WHERE user_id = $1`, [USER]))
      .rows;
    expect(marks).toEqual([{ species_id: egret, state: "collected", is_target: true }]);
    // Per-user marks on the entry carry over instead of cascading away.
    expect((await db.query(`SELECT species_id FROM user_archived_species WHERE user_id = $1`, [USER])).rows).toEqual([
      { species_id: egret },
    ]);
    expect((await db.query(`SELECT 1 FROM species WHERE id = $1`, [id])).rowCount).toBe(0);

    const empty = (await call("POST", "/species/custom", { name: "Zzempty", taxonClass: "mammalia" })).json().speciesId;
    expect((await db.query(`SELECT taxon_class, is_other_taxa FROM species WHERE id = $1`, [empty])).rows[0]).toEqual({
      taxon_class: "mammalia",
      is_other_taxa: false,
    });
    expect((await call("DELETE", `/species/${empty}/custom`)).statusCode).toBe(200);
    expect((await db.query(`SELECT 1 FROM species WHERE id = $1`, [empty])).rowCount).toBe(0);
  });
});
