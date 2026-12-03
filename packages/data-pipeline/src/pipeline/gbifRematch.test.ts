import { describe, expect, it } from "vitest";
import { planKeyChanges, readMatch, resolveNoRecords, type GbifMatch, type NameFacts } from "./gbifRematch.js";

const tit: GbifMatch = {
  usageKey: 2495000,
  canonicalName: "Aegithalos caudatus",
  rank: "SPECIES",
  status: "DOUBTFUL",
  matchType: "EXACT",
  confidence: 98,
  kingdom: "Animalia",
  phylum: "Chordata",
  class: "Aves",
};

describe("readMatch", () => {
  it("takes an exact species match in the expected group", () => {
    expect(readMatch("Aegithalos caudatus", "aves", tit)).toEqual({ key: 2495000 });
    expect(readMatch("Aegithalos caudatus", "sponges_tunicates_other", tit)).toEqual({ key: 2495000 });
  });

  it("accepts a fish GBIF gives no class, on its phylum", () => {
    expect(readMatch("Aegithalos caudatus", "actinopterygii", { ...tit, class: undefined })).toEqual({ key: 2495000 });
  });

  it("leaves fuzzy, synonym, homonym and higher-rank matches alone", () => {
    const reason = (name: string, group: string, m: Partial<GbifMatch>) =>
      "reason" in readMatch(name, group, { ...tit, ...m });
    expect(reason("Aegithalos caudatus", "aves", { matchType: "FUZZY" })).toBe(true);
    expect(reason("Aegithalos caudatus", "aves", { status: "SYNONYM" })).toBe(true);
    expect(reason("Aegithalos caudatus", "aves", { rank: "GENUS" })).toBe(true);
    expect(reason("Aegithalos caudata", "aves", {})).toBe(true);
    expect(reason("Aegithalos caudatus", "aves", { kingdom: "Plantae" })).toBe(true);
    expect(reason("Aegithalos caudatus", "mammalia", {})).toBe(true);
    expect(reason("Aegithalos caudatus", "nudibranchs", {})).toBe(true);
    expect(reason("Aegithalos caudatus", "aves", { confidence: 80 })).toBe(true);
  });
});

describe("planKeyChanges", () => {
  const row = (id: string, gbifKey: number) => ({ id, name: id, group: "aves", gbifKey });

  it("changes differing keys, swaps included, but not onto a key another species keeps", () => {
    const rows = [row("a", 1), row("b", 2), row("c", 3), row("d", 4), row("e", 5)];
    const certain = new Map([
      ["a", 2], // swaps with b
      ["b", 1],
      ["c", 4], // d keeps 4
      ["d", 4],
      ["e", 5], // unchanged
    ]);
    const { changes, conflicts } = planKeyChanges(rows, certain);
    expect(changes.map((c) => c.id).sort()).toEqual(["a", "b"]);
    expect(conflicts).toEqual([{ id: "c", oldKey: 3, newKey: 4, heldBy: "d" }]);
  });

  it("holds back a move onto a key whose holder is itself held back", () => {
    const rows = [row("a", 1), row("b", 2), row("c", 3)];
    // b would leave 2 for a, but 3 stays with c, so b and then a stay put.
    const { changes, conflicts } = planKeyChanges(
      rows,
      new Map([
        ["a", 2],
        ["b", 3],
      ]),
    );
    expect(changes).toEqual([]);
    expect(conflicts.map((c) => c.id).sort()).toEqual(["a", "b"]);
  });

  it("holds back two species claiming one new key", () => {
    const { changes, conflicts } = planKeyChanges(
      [row("a", 1), row("b", 2)],
      new Map([
        ["a", 9],
        ["b", 9],
      ]),
    );
    expect(changes).toEqual([]);
    expect(conflicts).toHaveLength(2);
  });
});

describe("resolveNoRecords", () => {
  const facts = (f: Partial<NameFacts>): NameFacts => ({
    storedKey: 1,
    storedCount: 0,
    extinctBy: null,
    catalogHidden: false,
    living: true,
    candidates: [],
    ...f,
  });
  const own = { name: "Amazilia julie", source: "own name", key: 1, count: 0, heldBy: null };

  it("moves to the name GBIF files the records under, and never back on a rerun", () => {
    const ebird = { name: "Chlorestes julie", source: "eBird", key: 2, count: 5000, heldBy: null };
    expect(resolveNoRecords(facts({ candidates: [own, ebird] }))).toMatchObject({ action: "fix", key: 2 });
    const rerun = facts({ storedKey: 2, storedCount: 5000, candidates: [own, ebird] });
    expect(resolveNoRecords(rerun)).toMatchObject({ action: "keep", kind: "has records" });
  });

  it("leaves a key another catalog species holds: GBIF lumps the two", () => {
    const lump = {
      name: "Ninox boobook",
      source: "GBIF accepted name",
      key: 3,
      count: 900,
      heldBy: "Southern Boobook",
    };
    expect(resolveNoRecords(facts({ candidates: [own, lump] }))).toMatchObject({ action: "keep", kind: "lumped" });
  });

  it("names extinct, fossil and unrecorded species", () => {
    expect(resolveNoRecords(facts({ extinctBy: "eBird marks it extinct" })).kind).toBe("extinct");
    expect(resolveNoRecords(facts({ living: false })).kind).toBe("fossil or old name");
    expect(resolveNoRecords(facts({ catalogHidden: true })).kind).toBe("fossil or old name");
    expect(resolveNoRecords(facts({ candidates: [own] })).kind).toBe("unrecorded");
  });
});
