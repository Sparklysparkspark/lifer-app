import { describe, expect, it } from "vitest";
import {
  distanceKm,
  fitsTrip,
  splitIntoEvents,
  suggestEvents,
  tripSpan,
  tripsToOffer,
  type ImportGroup,
  type TripFacts,
} from "./tripFit.js";

const NOW = new Date("2026-11-23T12:00:00Z");
const costaRica = { lat: 8.54, lon: -83.5 };
const trip = (over: Partial<TripFacts> = {}): TripFacts => ({
  id: "t1",
  startDate: "2026-05-03",
  endDate: "2026-05-10",
  firstTaken: null,
  lastTaken: null,
  regionIds: [],
  points: [],
  ...over,
});
const group = (times: string[], over: Partial<ImportGroup> = {}): ImportGroup => ({
  times: times.map((t) => new Date(t)),
  points: [],
  regionIds: [],
  ...over,
});

describe("tripFit", () => {
  it("spans the trip's dates widened to its photos, and an open trip runs until now", () => {
    const span = tripSpan(trip({ lastTaken: new Date("2026-05-12T08:00:00Z") }), NOW)!;
    expect(new Date(span.from).toISOString()).toBe("2026-05-03T00:00:00.000Z");
    expect(new Date(span.to).toISOString()).toBe("2026-05-12T08:00:00.000Z");
    expect(tripSpan(trip({ endDate: null }), NOW)!.to).toBe(NOW.getTime());
    expect(tripSpan(trip({ startDate: null, endDate: null }), NOW)).toBeNull();
  });

  it("fits by date with a day either side, every photo inside", () => {
    expect(fitsTrip(group(["2026-05-02T06:00:00Z", "2026-05-11T20:00:00Z"]), trip(), NOW)).toBe(true);
    expect(fitsTrip(group(["2026-05-01T23:00:00Z"]), trip(), NOW)).toBe(false);
    expect(fitsTrip(group(["2026-05-05T10:00:00Z", "2026-06-01T10:00:00Z"]), trip(), NOW)).toBe(false);
    expect(fitsTrip(group([]), trip(), NOW)).toBe(false);
  });

  it("with GPS, must also be near the trip's photos or in its region", () => {
    const located = trip({ points: [costaRica], regionIds: ["cr"] });
    const at = (p: { lat: number; lon: number }, regionIds: string[] = []) =>
      group(["2026-05-05T10:00:00Z"], { points: [p], regionIds });
    expect(fitsTrip(at({ lat: 8.9, lon: -83.2 }), located, NOW)).toBe(true);
    expect(fitsTrip(at({ lat: 49.2, lon: -123.1 }), located, NOW)).toBe(false);
    expect(fitsTrip(at({ lat: 10.0, lon: -85.0 }, ["guanacaste", "cr"]), located, NOW)).toBe(true);
    // A trip with no place known is judged by date alone.
    expect(fitsTrip(at({ lat: 49.2, lon: -123.1 }), trip(), NOW)).toBe(true);
    expect(distanceKm(costaRica, { lat: 9.44, lon: -83.5 })).toBeCloseTo(100, 0);
  });

  it("offers one trip by date alone, up to two with GPS, and nothing when less clear", () => {
    const a = trip({ id: "a" });
    const b = trip({ id: "b", startDate: "2026-05-01", endDate: "2026-05-12" });
    const c = trip({ id: "c", startDate: "2026-04-30", endDate: "2026-05-20" });
    const noGps = group(["2026-05-05T10:00:00Z"]);
    expect(tripsToOffer(noGps, [a], NOW).map((t) => t.id)).toEqual(["a"]);
    expect(tripsToOffer(noGps, [a, b], NOW)).toEqual([]);
    const gps = group(["2026-05-05T10:00:00Z"], { points: [costaRica] });
    expect(tripsToOffer(gps, [a, b], NOW).map((t) => t.id)).toEqual(["a", "b"]);
    expect(tripsToOffer(gps, [a, b, c], NOW)).toEqual([]);
    expect(tripsToOffer(group(["2027-01-01T00:00:00Z"]), [a], NOW)).toEqual([]);
  });
});

describe("Sports events", () => {
  const park = { lat: 40.0, lon: -75.0 };
  const fieldB = { lat: 40.005, lon: -75.0 }; // about half a kilometre away
  const across = { lat: 40.1, lon: -75.0 }; // about 11 km away
  const at = (iso: string, n: number, everyMs = 60_000, point: { lat: number; lon: number } | null = park) =>
    Array.from({ length: n }, (_, i) => ({ at: new Date(new Date(iso).getTime() + i * everyMs), point }));
  const sizes = (groups: unknown[][]) => groups.map((g) => g.length);
  const game = (over: Partial<TripFacts> = {}): TripFacts =>
    trip({
      id: "g1",
      kind: "event",
      startDate: "2026-03-14",
      endDate: "2026-03-14",
      startsAt: new Date("2026-03-14T10:00:00Z"),
      endsAt: new Date("2026-03-14T12:00:00Z"),
      venue: park,
      ...over,
    });

  it("matches an event by its hours and venue, within 30 minutes and 2 km", () => {
    const one = (iso: string, p = park) => group([iso], { points: [p] });
    expect(fitsTrip(one("2026-03-14T12:29:00Z"), game(), NOW)).toBe(true);
    expect(fitsTrip(one("2026-03-14T12:31:00Z"), game(), NOW)).toBe(false);
    expect(fitsTrip(one("2026-03-14T11:00:00Z", fieldB), game(), NOW)).toBe(true);
    expect(fitsTrip(one("2026-03-14T11:00:00Z", across), game(), NOW)).toBe(false);
    // A shared region doesn't make a far photo fit.
    expect(
      fitsTrip(
        group(["2026-03-14T11:00:00Z"], { points: [across], regionIds: ["pa"] }),
        game({ regionIds: ["pa"] }),
        NOW,
      ),
    ).toBe(false);
    // An event with only a date spans its day.
    expect(fitsTrip(one("2026-03-14T18:00:00Z"), game({ startsAt: null, endsAt: null }), NOW)).toBe(true);
  });

  it("splits two games in one park at the long gap between them", () => {
    const groups = splitIntoEvents([...at("2026-03-14T15:00:00Z", 40), ...at("2026-03-14T10:00:00Z", 50)]);
    expect(sizes(groups)).toEqual([50, 40]);
    expect(groups[0]![0]!.at.toISOString()).toBe("2026-03-14T10:00:00.000Z");
  });

  it("splits at a GPS jump with no gap, but not across two fields of one park", () => {
    expect(
      sizes(splitIntoEvents([...at("2026-03-14T10:00:00Z", 20), ...at("2026-03-14T10:20:00Z", 20, 60_000, across)])),
    ).toEqual([20, 20]);
    expect(
      sizes(splitIntoEvents([...at("2026-03-14T10:00:00Z", 20), ...at("2026-03-14T10:20:00Z", 20, 60_000, fieldB)])),
    ).toEqual([40]);
  });

  it("joins a meet's few photos after a lunch gap to the nearer neighbour within 3 hours", () => {
    const meet = [
      ...at("2026-05-02T09:00:00Z", 30),
      // A two-hour lunch, then three photos, then an hour and three quarters to the afternoon.
      ...at("2026-05-02T12:00:00Z", 3),
      ...at("2026-05-02T13:50:00Z", 30),
    ];
    expect(sizes(splitIntoEvents(meet))).toEqual([30, 33]);
    // Far from everything, a few photos stay their own group.
    expect(sizes(splitIntoEvents([...at("2026-05-02T09:00:00Z", 30), ...at("2026-05-02T20:00:00Z", 3)]))).toEqual([
      30, 3,
    ]);
  });

  it("keeps a two-day meet with no long gap as one event", () => {
    expect(sizes(splitIntoEvents(at("2026-05-02T20:00:00Z", 300, 20 * 60_000)))).toEqual([300]);
  });

  it("applies the camera clock fix before matching existing events", () => {
    // The camera ran two hours slow: its photos read 08:30 to 09:20 for a 10:00 game.
    const photos = at("2026-03-14T08:30:00Z", 50).map((p, i) => ({ ...p, key: `p${i}` }));
    const plain = suggestEvents(photos, [game()], NOW);
    expect(plain.matched.size).toBe(0);
    expect(sizes(plain.fresh)).toEqual([50]);
    const fixed = suggestEvents(
      photos,
      [game(), trip({ id: "holiday", startDate: "2026-03-01", endDate: "2026-03-30" })],
      NOW,
      2 * 3600_000,
    );
    expect(fixed.matched.get("g1")).toHaveLength(50);
    expect(fixed.matched.get("g1")![0]).toMatchObject({ key: "p0", at: new Date("2026-03-14T10:30:00Z") });
    expect(fixed.fresh).toEqual([]);
  });
});
