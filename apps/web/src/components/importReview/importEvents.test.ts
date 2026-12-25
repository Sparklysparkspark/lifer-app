import { expect, it } from "vitest";
import { draftEvents, type FoundEvent } from "./importEvents";

const ev = (photoKeys: string[]): FoundEvent => ({
  photoKeys,
  venue: null,
  lat: null,
  lon: null,
  sport: null,
  teams: [],
});
const photos = ["a", "b", "c", "d"].map((key, i) => ({ key, takenAt: `2026-03-14T1${i}:00:00Z` }));
const found = [ev(["a", "b"]), ev(["c", "d"])];
const names = (d: ReturnType<typeof draftEvents>) => d.map((x) => x.keys.join(""));

it("follows the proposed events", () => {
  expect(names(draftEvents(photos, found, new Set(), new Set()))).toEqual(["ab", "cd"]);
});

it("splits at a photo and joins with the one before", () => {
  expect(names(draftEvents(photos, found, new Set(["b"]), new Set()))).toEqual(["a", "b", "cd"]);
  expect(names(draftEvents(photos, found, new Set(), new Set(["c"])))).toEqual(["abcd"]);
});

it("leaves out photos that fit an existing event", () => {
  expect(names(draftEvents(photos, [ev(["a", "d"])], new Set(), new Set()))).toEqual(["ad"]);
});

it("shifts the draft's times by the clock fix", () => {
  const d = draftEvents(photos, [ev(["a", "b", "c", "d"])], new Set(), new Set(), 120);
  expect(d[0].from).toBe("2026-03-14T12:00:00.000Z");
});
