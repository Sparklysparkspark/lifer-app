import { describe, expect, it } from "vitest";
import { effectiveGalleryGroupBy, galleryParams, groupGalleryItems } from "./galleryHelpers";
import type { GalleryItem, GalleryQuery } from "./types";

const photo = (id: string, takenAt: string | null) => ({ photoId: id, takenAt }) as GalleryItem;

describe("Day and Month grouping", () => {
  const items = [
    photo("a", "2004-03-09T23:30:00.000Z"),
    photo("b", "2004-03-09T01:00:00.000Z"),
    photo("c", "2004-02-28T10:00:00.000Z"),
    photo("d", null),
    photo("e", "2003-12-01T10:00:00.000Z"),
  ];

  it("groups by the stored clock, undated last, with full month counts", () => {
    const groups = groupGalleryItems(items, "month", undefined, new Map([["2004-03", 120]]))!;
    expect(groups.map((g) => g.key)).toEqual(["2004-03", "2004-02", "2003-12", "undated"]);
    expect(groups[0].entries.map((e) => e.i)).toEqual([0, 1]);
    expect(groups[0].label).toContain("120");
    expect(groups[1].label).not.toContain("(");
  });

  it("groups by day", () => {
    expect(groupGalleryItems(items, "day")!.map((g) => g.key)).toEqual([
      "2004-03-09",
      "2004-02-28",
      "2003-12-01",
      "undated",
    ]);
  });

  it("falls back to no grouping without a non-Wildlife mode", () => {
    expect(effectiveGalleryGroupBy("month", false)).toBe("none");
    expect(effectiveGalleryGroupBy("month", false, true)).toBe("month");
  });
});

describe("folder filter", () => {
  it("sends each folder and leaves the timeline jump out of the shared params", () => {
    const query = { folders: ["a/b", "c"], startAt: "2004-03", sortBy: "newest" } as unknown as GalleryQuery;
    const params = galleryParams({
      ...query,
      selectedTaxa: new Set(),
      shotActions: new Set(),
      shotFramings: new Set(),
      tiers: [],
      regionIds: [],
      tags: [],
      places: [],
      appearance: { lifeStage: [], sex: [], plumage: [], morph: [] },
    } as GalleryQuery);
    expect(params.getAll("folder")).toEqual(["a/b", "c"]);
    expect(params.has("startAt")).toBe(false);
  });
});

describe("Rarity and group grouping", () => {
  it("puts photos with no species under Other photos, last", () => {
    const items = [
      { photoId: "g1", speciesId: null, tier: null } as unknown as GalleryItem,
      { photoId: "w1", speciesId: "s1", tier: "common" } as unknown as GalleryItem,
    ];
    const groups = groupGalleryItems(items, "tier")!;
    expect(groups.map((g) => [g.label, g.entries.map((e) => e.item.photoId)])).toEqual([
      ["Common", ["w1"]],
      ["Other photos", ["g1"]],
    ]);
  });
});
