import { describe, expect, it } from "vitest";
import { pickPacks } from "./index.js";

// Species ids: 1 moose, 2 beaver, 3 black bear, 4 red fox, 9 a Belize monkey.
const packs = [
  { id: "us-mammalia", region: "United States", species: [1, 2, 3, 4, 7, 8] },
  { id: "canada-mammalia", region: "Canada", species: [1, 2, 3, 4] },
  { id: "belize-mammalia", region: "Belize", species: [9] },
];
const speciesOf = (id: string) => packs.find((p) => p.id === id)!.species;
const pick = (wanted: number[], known: string[]) =>
  pickPacks(packs, speciesOf, new Set(wanted), new Set(known)).map((p) => [p.pack.id, p.covers]);

describe("pickPacks", () => {
  it("prefers a place already downloaded for another group", () => {
    expect(pick([1, 2, 3, 4], ["Canada"])).toEqual([["canada-mammalia", 4]]);
  });

  it("goes elsewhere for what the known places don't cover", () => {
    expect(pick([1, 2, 9], ["Canada"])).toEqual([
      ["canada-mammalia", 2],
      ["belize-mammalia", 1],
    ]);
  });

  it("picks by coverage alone when no place is known, and stops when nothing adds a species", () => {
    expect(pick([1, 2, 3, 4, 5], [])).toEqual([["us-mammalia", 4]]);
  });
});
