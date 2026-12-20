import { describe, expect, it } from "vitest";
import { buildPreview, planEdits, plannedAlbums, type Group } from "./plan.js";
import type { ChangeSet, PhotoChange } from "./types.js";

const photo = (over: Partial<PhotoChange>): PhotoChange => ({
  captureId: "c1",
  path: "/p/a.jpg",
  rating: null,
  flag: null,
  label: null,
  keywords: [],
  keywordPaths: [],
  caption: null,
  lat: null,
  lon: null,
  takenAt: null,
  current: { rating: null, flag: null, lat: null, lon: null, tags: [] },
  ...over,
});
const set = (photos: PhotoChange[], over: Partial<ChangeSet> = {}): ChangeSet => ({
  inBoth: [],
  photos,
  albums: [],
  unmapped: [],
  notInLifer: [],
  addFolders: [],
  addFiles: null,
  noWildlife: 0,
  needSpecies: 0,
  needSpeciesFolders: [],
  total: photos.length,
  ...over,
});
const all = new Set<Group>(["ratings", "flags", "keywords", "locations", "albums", "smartAlbums"]);

describe("planEdits", () => {
  it("fills what Lifer lacks and keeps what Lifer has", () => {
    const cs = set([
      photo({ captureId: "a", rating: 4 }),
      photo({
        captureId: "b",
        rating: 4,
        current: { rating: 2, flag: null, lat: null, lon: null, tags: [] },
      }),
    ]);
    expect(planEdits(cs, all, false)).toEqual([{ id: "a", rating: 4 }]);
    expect(planEdits(cs, all, true).map((e) => e.id)).toEqual(["a", "b"]);
  });

  it("adds only new keywords, ignoring case, and leaves out groups that are off", () => {
    const cs = set([
      photo({
        keywords: ["Heron", "heron", "Pond"],
        rating: 5,
        current: { rating: null, flag: null, lat: null, lon: null, tags: ["pond"] },
      }),
    ]);
    expect(planEdits(cs, new Set<Group>(["keywords"]), false)).toEqual([{ id: "c1", tags: ["pond", "Heron"] }]);
  });

  it("treats a point within about 100 m as the same place", () => {
    const near = photo({
      lat: 49.0005,
      lon: -123,
      current: { rating: null, flag: null, lat: 49, lon: -123, tags: [] },
    });
    expect(planEdits(set([near]), all, true)).toEqual([]);
  });

  it("skips photos that are not in Lifer and writes a capture once", () => {
    const cs = set([photo({ captureId: null, current: null, rating: 3 }), photo({ rating: 3 }), photo({ rating: 3 })]);
    expect(planEdits(cs, all, false)).toHaveLength(1);
  });
});

describe("buildPreview", () => {
  it("counts what the catalogue holds when none of its photos are in Lifer yet", () => {
    const none = { captureId: null, current: null };
    const cs = set(
      [
        photo({ ...none, path: "/p/2024/a.jpg", rating: 3, flag: "pick", keywords: ["Heron"], lat: 1, lon: 2 }),
        photo({ ...none, path: "/p/2024/b.jpg", rating: 5 }),
        photo({ ...none, path: "/p/2025/c.jpg" }),
      ],
      { albums: [{ lrId: 1, albumId: null, name: "Pond", path: [], captureIds: [], missing: 2, rules: null }] },
    );
    const p = buildPreview(cs);
    expect(p.matched).toBe(0);
    expect(p.holds).toEqual({ folders: 2, ratings: 2, flags: 1, keywords: 1, locations: 1, albums: 1 });
  });

  it("counts conflicts apart from changes and reports what has nowhere to go", () => {
    const cs = set(
      [
        photo({ captureId: "a", rating: 4, label: "Red", caption: "x" }),
        photo({ captureId: "b", rating: 4, current: { rating: 2, flag: null, lat: null, lon: null, tags: [] } }),
        photo({ captureId: null, current: null, path: "/p/new.jpg" }),
      ],
      { notInLifer: ["/p/new.jpg"] },
    );
    const preview = buildPreview(cs);
    expect(preview.matched).toBe(2);
    expect(preview.notInLifer).toBe(1);
    expect(preview.groups[0]).toMatchObject({ group: "ratings", total: 2, willChange: 1, conflicts: 1 });
    expect(preview.leftOut).toEqual({ labels: 1, captions: 1 });
  });
});

describe("plannedAlbums", () => {
  it("follows the album and smart album switches", () => {
    const cs = set([], {
      albums: [
        { lrId: 1, albumId: null, name: "A", path: [], captureIds: ["x"], missing: 0, rules: null },
        { lrId: 2, albumId: null, name: "B", path: [], captureIds: [], missing: 0, rules: { version: 2, query: {} } },
        { lrId: 3, albumId: "made", name: "C", path: [], captureIds: ["x"], missing: 0, rules: null },
      ],
    });
    expect(plannedAlbums(cs, new Set<Group>(["smartAlbums"])).map((a) => a.name)).toEqual(["B"]);
    expect(plannedAlbums(cs, new Set<Group>(["albums"])).map((a) => a.name)).toEqual(["A", "C"]);
    // An album an earlier import made isn't made again, but gains the photos it lacks.
    expect(buildPreview(cs).groups.find((g) => g.group === "albums")).toMatchObject({ total: 2, willChange: 1 });
    cs.albums[2].toAdd = 1;
    expect(buildPreview(cs).groups.find((g) => g.group === "albums")).toMatchObject({ total: 2, willChange: 2 });
  });
});
