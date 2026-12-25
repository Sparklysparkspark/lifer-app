import { describe, expect, it } from "vitest";
import { buildPreview, isMassChange, planEdits, plannedAlbums, planSync, type Group, type SyncPhoto } from "./plan.js";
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

describe("planSync", () => {
  const sp = (over: Partial<SyncPhoto> = {}, cur: Partial<SyncPhoto["current"]> = {}): SyncPhoto => ({
    captureId: "c1",
    touchedMs: 2000,
    updatedMs: 1000,
    mapped: { species: null, events: [], tags: [] },
    synced: { tags: [], event: null },
    ...over,
    current: {
      tags: [],
      speciesId: null,
      confirmed: true,
      wildlife: true,
      tripId: null,
      tripIsEvent: false,
      ...cur,
    },
  });
  const none = { tags: new Set<string>(), events: new Set<string>() };
  const tag = (t: string) => ({ uuid: `kw-${t}`, tag: t });

  it("adds new keywords and removes only linked or carried ones, Lightroom newer", () => {
    const plan = planSync(
      [
        sp(
          { mapped: { species: null, events: [], tags: [tag("New"), tag("kept")] } },
          { tags: ["Kept", "Linked", "Mine"] },
        ),
      ],
      { tags: new Set(["linked"]), events: new Set() },
    );
    expect(plan.ops).toEqual([
      { captureId: "c1", field: "tag", op: "add", value: "New", keywordUuid: "kw-New" },
      { captureId: "c1", field: "tag", op: "remove", value: "Linked", keywordUuid: null },
    ]);
    expect(plan.removals.tag).toBe(1);
  });

  it("lets Lifer's newer edit stand: no removal, no re-adding what Lifer took off", () => {
    const plan = planSync(
      [
        sp(
          {
            touchedMs: 1000,
            updatedMs: 2000,
            mapped: { species: null, events: [], tags: [tag("Gone")] },
            synced: { tags: ["Gone", "Linked"], event: null },
          },
          { tags: ["Linked"] },
        ),
      ],
      { tags: new Set(["linked"]), events: new Set() },
    );
    expect(plan.ops).toEqual([]);
  });

  it("a tie goes to Lightroom", () => {
    const plan = planSync([sp({ touchedMs: 1000, updatedMs: 1000 }, { tags: ["Linked"] })], {
      tags: new Set(["linked"]),
      events: new Set(),
    });
    expect(plan.ops).toEqual([{ captureId: "c1", field: "tag", op: "remove", value: "Linked", keywordUuid: null }]);
  });

  it("a confirmed species beats a keyword; a keyword beats a suggestion", () => {
    const mapped = { species: { uuid: "kw-sp", speciesId: "sp-b" }, events: [], tags: [] };
    expect(planSync([sp({ mapped }, { speciesId: "sp-a" })], none).ops).toEqual([]);
    expect(planSync([sp({ mapped }, { speciesId: "sp-a", confirmed: false })], none).ops).toEqual([
      { captureId: "c1", field: "species", op: "remove", value: "sp-a", keywordUuid: null },
      { captureId: "c1", field: "species", op: "add", value: "sp-b", keywordUuid: "kw-sp" },
    ]);
    expect(planSync([sp({ mapped }, { confirmed: false, wildlife: false })], none).ops).toEqual([]);
  });

  it("keeps the newest of two events and names the photo; a trip stays", () => {
    const events = [
      { uuid: "e1", eventId: "ev-1", name: "Fair" },
      { uuid: "e2", eventId: null, name: "Dance" },
    ];
    const plan = planSync(
      [sp({ mapped: { species: null, events, tags: [] } }, { tripId: "ev-0", tripIsEvent: true })],
      none,
    );
    expect(plan.ops).toEqual([
      { captureId: "c1", field: "event", op: "remove", value: "ev-0", keywordUuid: null },
      { captureId: "c1", field: "event", op: "add", value: null, keywordUuid: "e2", newEvent: "Dance" },
    ]);
    expect(plan.twoEvents).toEqual([{ captureId: "c1", kept: "Dance", dropped: ["Fair"] }]);
    expect(planSync([sp({ mapped: { species: null, events, tags: [] } }, { tripId: "trip-1" })], none).ops).toEqual([]);
  });

  it("takes a linked event off a photo whose keyword went", () => {
    const plan = planSync([sp({}, { tripId: "ev-1", tripIsEvent: true })], {
      tags: new Set(),
      events: new Set(["ev-1"]),
    });
    expect(plan.ops).toEqual([{ captureId: "c1", field: "event", op: "remove", value: "ev-1", keywordUuid: null }]);
    expect(planSync([sp({}, { tripId: "ev-1", tripIsEvent: true })], none).ops).toEqual([]);
  });

  it("pauses past 500 removals, or a fifth of a root's past a handful", () => {
    const plan = (removed: number, held: number) => ({
      ops: [],
      twoEvents: [],
      merges: [],
      removals: { tag: removed, event: 0 },
      held: { tag: held, event: 0 },
    });
    expect(isMassChange(plan(501, 100_000))).toBe(true);
    expect(isMassChange(plan(30, 100))).toBe(true);
    expect(isMassChange(plan(10, 20))).toBe(false);
    expect(isMassChange(plan(30, 1000))).toBe(false);
    expect(isMassChange({ ...plan(0, 10), merges: [{ from: "ev-1", into: "Fair" }] })).toBe(true);
  });

  it("names an event whose keyword went into another event as a merge", () => {
    const mapped = { species: null, events: [{ uuid: "e2", eventId: "ev-2", name: "Fair" }], tags: [] };
    const merged = (gone: string[]) =>
      planSync([sp({ mapped, gone }, { tripId: "ev-1", tripIsEvent: true })], none).merges;
    expect(merged(["ev-1"])).toEqual([{ from: "ev-1", into: "Fair" }]);
    // A photo moved by hand between two events that both still have keywords is no merge.
    expect(merged([])).toEqual([]);
  });
});
