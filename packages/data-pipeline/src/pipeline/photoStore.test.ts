import { describe, expect, it } from "vitest";
import { assertFewMissing, staleShards, type PhotoStoreIndex } from "./photoStore.js";

const index = (...names: string[]): PhotoStoreIndex =>
  ({
    v: 1,
    builtAt: "",
    species: {},
    shards: names.map((name) => ({ name, bytes: 1, sha256: "" })),
  }) as PhotoStoreIndex;

describe("staleShards", () => {
  it("keeps the replaced index's shards for installs still downloading them", () => {
    const assets = ["a.bin", "b.bin", "c.bin", "lifer-photo-store.json.gz"];
    expect(staleShards(assets, index("c.bin"), index("b.bin"))).toEqual(["a.bin"]);
  });

  it("keeps only the new index's shards when nothing was published before", () => {
    expect(staleShards(["a.bin", "c.bin"], index("c.bin"), null)).toEqual(["a.bin"]);
  });
});

describe("assertFewMissing", () => {
  it("lets a build through with up to 1% of its files missing", () => {
    expect(() => assertFewMissing(1, 99)).not.toThrow();
    expect(() => assertFewMissing(0, 0)).not.toThrow();
  });

  it("fails a build missing more than 1% of its files", () => {
    expect(() => assertFewMissing(2, 98)).toThrow(/2 of 100 photo files/);
  });
});
