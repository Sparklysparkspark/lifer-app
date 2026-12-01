import { describe, expect, it } from "vitest";
import { ID_SPACE, decodeFloat16, rankCandidates } from "@lifer/shared";
import { migratedDb } from "../store/testDb";
import { saveRegion } from "../store/regions";
import { VECTOR_DIM } from "../search/vectorStore";
import { encodeVector, unit } from "../search/vectorTestUtil";
import {
  BLOCK_ROWS,
  REF_BATCH,
  candidateEntries,
  dotsInJs,
  loadRefState,
  loadStored,
  projected,
  refStats,
  regionAtPoint,
  syncReferences,
  type RefIndex,
  type RefItem,
} from "./refStore";

const item = (name: string, hash = "h1", axis = 0): RefItem => ({
  name,
  hash,
  commonName: `${name} common`,
  genus: name.split(" ")[0],
  family: "Fam",
  order: "Ord",
  taxonClass: "aves",
  refLicense: "cc-by",
  ref: encodeVector(unit([axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, 0.01])),
  gallery: [encodeVector(unit([0, 0, 1])), "AAAA"],
  galleryLicenses: [null, "cc0"],
  text: encodeVector(unit([1, 1, 0])),
});

/** A hub answering the index and batch routes from `items`, recording each batch. */
function hub(model: string, items: RefItem[]) {
  const posts: string[][] = [];
  const api = {
    get: async <T>() =>
      ({
        space: "id",
        modelVersion: model,
        species: items.map((i) => ({ name: i.name, hash: i.hash })),
      }) as RefIndex as T,
    post: async <T>(_p: string, body: unknown) => {
      const names = (body as { names: string[] }).names;
      posts.push(names);
      return { modelVersion: model, items: items.filter((i) => names.includes(i.name)) } as T;
    },
  };
  return { api, posts };
}

const allowed = async () => true;

describe("reference store", () => {
  it("fetches in batches of 200, then only what changed, and drops orphans", async () => {
    const db = await migratedDb();
    const many = Array.from({ length: REF_BATCH + 5 }, (_, i) => item(`Genus s${String(i).padStart(3, "0")}`));
    const first = hub("m1", many);
    expect(await syncReferences({ db, api: first.api, allowed }, "m1")).toMatchObject({ complete: true });
    expect(first.posts.map((p) => p.length)).toEqual([200, 5]);
    expect((await refStats(db)).species).toBe(205);
    // A bad gallery vector ("AAAA") is left out; the rest is ref + 1 gallery + text.
    expect((await refStats(db)).bytes).toBe(205 * 3 * 1536);

    const next = [...many.slice(1, 204), item(many[204].name, "h2")];
    const second = hub("m1", next);
    expect(await syncReferences({ db, api: second.api, allowed }, "m1")).toEqual({ complete: true, changed: 2 });
    expect(second.posts).toEqual([[many[204].name]]);
    expect((await refStats(db)).species).toBe(204);
    expect(await loadRefState(db)).toEqual({ modelVersion: "m1", complete: true });
  });

  it("waits for a hub on another model, and wipes when the phone's model changes", async () => {
    const db = await migratedDb();
    await syncReferences({ db, api: hub("m1", [item("A a")]).api, allowed }, "m1");
    expect(await syncReferences({ db, api: hub("m2", [item("B b")]).api, allowed }, "m1")).toEqual({
      complete: false,
      changed: 0,
    });
    expect((await refStats(db)).species).toBe(1);
    const res = await syncReferences({ db, api: hub("m2", [item("B b")]).api, allowed }, "m2");
    expect(res.complete).toBe(true);
    expect((await loadStored(db)).species.map((c) => c.species.scientific_name)).toEqual(["B b"]);
  });

  it("stops between batches when downloads aren't allowed, and resumes", async () => {
    const db = await migratedDb();
    const many = Array.from({ length: 250 }, (_, i) => item(`G s${String(i).padStart(3, "0")}`));
    let calls = 0;
    const res = await syncReferences({ db, api: hub("m1", many).api, allowed: async () => calls++ === 0 }, "m1");
    expect(res.complete).toBe(false);
    expect((await refStats(db)).species).toBe(200);
    const again = hub("m1", many);
    expect((await syncReferences({ db, api: again.api, allowed }, "m1")).complete).toBe(true);
    expect(again.posts.map((p) => p.length)).toEqual([50]);
  });

  it("ranks from projected dot products exactly as from the widened vectors", async () => {
    const db = await migratedDb();
    const items = [item("A a", "h", 0), item("B b", "h", 1), item("A c", "h", 0)];
    await syncReferences({ db, api: hub("m1", items).api, allowed }, "m1");
    const stored = await loadStored(db);
    expect(stored.rows).toBe(9);
    expect(stored.species[0].species).toMatchObject({
      species_id: "A a",
      common_name: "A a common",
      genus: "A",
      gallery_licenses: [null],
    });
    const frames = [unit([0.2, 1, 0.1]), unit([1, 0.9, 0.3])];
    const p = projected(stored, frames, dotsInJs(stored, frames));
    const half = (b64: string | null) =>
      b64 ? decodeFloat16(new Uint16Array(new Uint8Array(Buffer.from(b64, "base64")).buffer)) : null;
    const wide = items
      .slice()
      .sort((x, y) => x.name.localeCompare(y.name))
      .map((i) => ({
        ...p.species.find((s) => s.scientific_name === i.name)!,
        ref_embedding: half(i.ref),
        gallery_embeddings: [half(i.gallery[0])!],
        text_embedding: half(i.text),
      }));
    const rank = (species: typeof wide, f: ArrayLike<number>[]) =>
      rankCandidates(
        species.map((s) => ({ species: s, is_vagrant: null, local_tier: null, seasonality: null })),
        new Map(),
        f,
        5,
        null,
        ID_SPACE,
        null,
        false,
      );
    const fast = rank(p.species as typeof wide, p.frames);
    const slow = rank(wide, frames);
    expect(fast.map((s) => s.scientific_name)).toEqual(slow.map((s) => s.scientific_name));
    fast.forEach((s, i) => expect(s.score).toBeCloseTo(slow[i].score, 5));
    expect(() => projected(stored, frames, new Float32Array(3))).toThrow();
  });

  it("keeps every vector in blocks of whole rows, the last cut to fit", async () => {
    const db = await migratedDb();
    const items = Array.from({ length: 700 }, (_, k) => item(`S ${String(k).padStart(3, "0")}`, "h", k % 2));
    await syncReferences({ db, api: hub("m1", items).api, allowed }, "m1");
    const m = await loadStored(db);
    expect(m.rows).toBe(2100);
    expect(m.blocks.map((b) => b.length / VECTOR_DIM)).toEqual([BLOCK_ROWS, 2100 - BLOCK_ROWS]);
    expect(m.blocks.every((b) => b.byteOffset === 0 && b.byteLength === b.buffer.byteLength)).toBe(true);
    // Species 683 starts at row 2049, in the second block: its ref is on axis 1, its text on (1, 1).
    const dots = dotsInJs(m, [unit([0, 1])]);
    const last = m.species[683];
    expect(last.row).toBe(2049);
    expect(dots[last.row]).toBeCloseTo(1, 3);
    expect(dots[last.row + 2]).toBeCloseTo(Math.SQRT1_2, 3);
  });

  it("finds the most specific region holding a point and reads its priors", async () => {
    const db = await migratedDb();
    const sp = (n: string, vagrant = false) => ({
      scientificName: n,
      commonName: null,
      taxonClass: "aves",
      tier: null,
      localTier: vagrant ? "rare" : null,
      vagrant,
      sensitive: false,
      seasonality: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    });
    await saveRegion(
      db,
      { key: "hub:c", name: "Country", source: "hub", hubRegionId: "c", boxes: [[-10, -10, 10, 10]] },
      [sp("A a")],
      new Date(),
    );
    await saveRegion(
      db,
      { key: "hub:p", name: "Province", source: "hub", hubRegionId: "p", boxes: [[0, 0, 2, 2]] },
      [sp("A a", true)],
      new Date(),
    );
    expect(await regionAtPoint(db, 1, 1)).toBe("hub:p");
    expect(await regionAtPoint(db, -5, -5)).toBe("hub:c");
    expect(await regionAtPoint(db, 50, 50)).toBeNull();
    await syncReferences({ db, api: hub("m1", [item("A a"), item("B b")]).api, allowed }, "m1");
    const m = await loadStored(db);
    const entries = await candidateEntries(db, projected(m, [unit([1])], dotsInJs(m, [unit([1])])).species, "hub:p");
    expect(
      entries.map((e) => [e.species.scientific_name, e.is_vagrant, e.local_tier, e.seasonality?.[0] ?? null]),
    ).toEqual([
      ["A a", true, "rare", 1],
      ["B b", null, null, null],
    ]);
  });
});
