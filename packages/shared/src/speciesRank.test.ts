// Ranking parity with the desktop on the on-device fixture (packages/data-pipeline
// on-device-parity.ts): the shared ranking reproduces each photo's stored top 5 from float16
// vectors, the store the phone keeps.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decodeFloat16, encodeFloat16 } from "./float16.js";
import {
  CLIP_SPACE,
  ID_SPACE,
  rankCandidates,
  type CandidateEntry,
  type LazyVector,
  type SpeciesSuggestion,
} from "./speciesRank.js";

const DIR = new URL("../../core/src/species/__fixtures__/on-device-parity/", import.meta.url);
const DIM = 768;

interface StoredVectors {
  ref: number | null;
  gallery: number[];
  gallery_licenses: (string | null)[];
  text: number | null;
}
interface Manifest {
  takenAt: string;
  limit: number;
  species: Array<{
    species_id: string;
    common_name: string | null;
    scientific_name: string;
    genus: string | null;
    family: string | null;
    taxon_class: string | null;
    taxon_order: string | null;
    ref_license: string | null;
    is_vagrant: boolean | null;
    local_tier: string | null;
    seasonality: number[] | null;
    vectors: Record<string, StoredVectors>;
  }>;
  spaces: Record<
    string,
    { rows: number; queries: Array<{ photo: string; crop: number; whole: number; top: SpeciesSuggestion[] }> }
  >;
}

const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("manifest.json", DIR)), "utf8")) as Manifest;
const SPACES = { clip: CLIP_SPACE, id: ID_SPACE };

function rows(key: string): Float32Array[] {
  const bytes = readFileSync(fileURLToPath(new URL(`${key}.f16`, DIR)));
  const all = decodeFloat16(new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2));
  return Array.from({ length: all.length / DIM }, (_, i) => all.subarray(i * DIM, (i + 1) * DIM));
}

function entries(key: string, vector: (row: number) => LazyVector): CandidateEntry[] {
  return manifest.species.map((sp) => {
    const v = sp.vectors[key];
    return {
      species: {
        ...sp,
        ref_embedding: v.ref == null ? null : vector(v.ref),
        gallery_embeddings: v.gallery.map(vector),
        gallery_licenses: v.gallery_licenses,
        text_embedding: v.text == null ? null : vector(v.text),
      },
      is_vagrant: sp.is_vagrant,
      local_tier: sp.local_tier,
      seasonality: sp.seasonality,
    };
  });
}

/** The phone store's form: int8 with one scale per vector, widened only when the ranking reads it. */
function int8Store(stored: Float32Array[]): (row: number) => LazyVector {
  const packed = stored.map((v) => {
    const scale = v.reduce((m, x) => Math.max(m, Math.abs(x)), 0) / 127 || 1;
    return { q: Int8Array.from(v, (x) => Math.round(x / scale)), scale };
  });
  return (row) => () => Float32Array.from(packed[row].q, (x) => x * packed[row].scale);
}

const spaces = Object.keys(manifest.spaces) as Array<keyof typeof SPACES>;

describe.each(spaces)("on-device parity, %s space", (key) => {
  const stored = rows(key);
  const space = SPACES[key];
  const { queries } = manifest.spaces[key];
  const rank = (es: CandidateEntry[], q: (typeof queries)[number]) =>
    rankCandidates(
      es,
      new Map(),
      [stored[q.crop], stored[q.whole]],
      manifest.limit,
      new Date(manifest.takenAt),
      space,
      null,
      false,
    );

  it("reproduces the desktop's top 5, confidence and genus hint", () => {
    const es = entries(key, (row) => stored[row]);
    for (const q of queries) expect(rank(es, q), q.photo).toEqual(q.top);
  });

  it("ranks identically when the store widens each vector only as it's read", () => {
    const es = entries(key, (row) => () => Float32Array.from(stored[row]));
    for (const q of queries) expect(rank(es, q), q.photo).toEqual(q.top);
  });

  // int8 with a per-vector scale reorders near-ties in some top 5s, so the phone stores float16.
  // Fails (and so passes here) for as long as that holds.
  it.fails("ranks the same top 5 from an int8 store as from float16", () => {
    const es = entries(key, int8Store(stored));
    const flipped = queries.filter(
      (q) =>
        rank(es, q)
          .map((s) => s.id)
          .join() !== q.top.map((s) => s.id).join(),
    );
    expect(flipped.map((q) => q.photo)).toEqual([]);
  });
});

describe("encodeFloat16", () => {
  it("round-trips within half precision", () => {
    const xs = [0, 1, -1, 0.1, 0.0372, -0.25, 65504, 6.1e-5, 1e-7];
    decodeFloat16(encodeFloat16(xs)).forEach((x, i) => expect(x).toBeCloseTo(xs[i], 3));
    expect(Array.from(decodeFloat16(encodeFloat16([1, -2, 0.5])))).toEqual([1, -2, 0.5]);
  });
});
