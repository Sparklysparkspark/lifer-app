import { describe, expect, it } from "vitest";
import type { Mode } from "@lifer/shared";
import { mapKeyword, mapPhoto, speciesNameOf, type KeywordContext, type Link } from "./keywordMap.js";

const ctx = (
  over: Partial<KeywordContext> = {},
  modes: Mode[] = ["wildlife", "general", "sports"],
): KeywordContext => ({
  roots: { species: "Species", event: "Events", team: "Teams", player: "Players", place: "Places" },
  ignored: new Set(),
  modes: new Set(modes),
  links: new Map(),
  species: new Map([["ardea herodias", "sp-heron"]]),
  events: new Map([["summer fair", "ev-fair"]]),
  ...over,
});
const kw = (uuid: string, ...path: string[]) => ({ uuid, path });

describe("mapKeyword", () => {
  it("maps keywords under each root, and anything else to a plain tag", () => {
    const c = ctx();
    expect(mapKeyword(kw("a", "Species", "Ardea herodias"), c)).toEqual({
      kind: "species",
      uuid: "a",
      speciesId: "sp-heron",
    });
    expect(mapKeyword(kw("b", "Events", "2024", "Summer Fair"), c)).toEqual({
      kind: "event",
      uuid: "b",
      eventId: "ev-fair",
      name: "Summer Fair",
    });
    expect(mapKeyword(kw("c", "Events", "Dance Night"), c)).toMatchObject({ eventId: null, name: "Dance Night" });
    expect(mapKeyword(kw("d", "Teams", "Football", "Lions"), c)).toMatchObject({ tag: "Team|Lions" });
    expect(mapKeyword(kw("e", "Players", "Sam Lee"), c)).toMatchObject({ tag: "Player|Sam Lee" });
    expect(mapKeyword(kw("f", "Family Trips"), c)).toMatchObject({ kind: "tag", tag: "Family Trips" });
    // Never a new species.
    expect(mapKeyword(kw("g", "Species", "Unknown bird"), c)).toMatchObject({ kind: "tag", tag: "Unknown bird" });
  });

  it("reads nothing from ignored, place, status or bare root keywords", () => {
    const c = ctx({ ignored: new Set(["x"]) });
    expect(mapKeyword(kw("x", "Family Trips"), c)).toBeNull();
    expect(mapKeyword(kw("p", "Places", "Canada", "Pond"), c)).toBeNull();
    expect(mapKeyword(kw("s", "Lifer", "lifer"), c)).toBeNull();
    expect(mapKeyword(kw("r", "Events"), c)).toBeNull();
  });

  it("keeps an off mode's root as plain tags", () => {
    const c = ctx({}, ["wildlife"]);
    expect(mapKeyword(kw("b", "Events", "Summer Fair"), c)).toMatchObject({ kind: "tag", tag: "Summer Fair" });
    expect(mapKeyword(kw("d", "Teams", "Football", "Lions"), c)).toMatchObject({ kind: "tag", tag: "Lions" });
    expect(mapKeyword(kw("a", "Species", "Ardea herodias"), ctx({}, ["general"]))).toMatchObject({ kind: "tag" });
  });

  it("reads facet keywords the feed wrote back as facet tags, whatever modes are on", () => {
    const facets = new Map([
      ["team", "Team"],
      ["car number", "Car number"],
    ]);
    const c = ctx({ facets }, ["wildlife"]);
    expect(mapKeyword(kw("d", "Teams", "Lions"), c)).toMatchObject({ kind: "tag", tag: "Team|Lions" });
    expect(mapKeyword(kw("n", "Car number", "46"), c)).toMatchObject({ kind: "tag", tag: "Car number|46" });
    expect(mapKeyword(kw("n", "car number", "46"), ctx({ facets }))).toMatchObject({ tag: "Car number|46" });
    expect(mapKeyword(kw("r", "Car number"), c)).toBeNull();
    // A player root nobody's tags use stays plain with Sports off.
    expect(mapKeyword(kw("e", "Players", "Sam Lee"), c)).toMatchObject({ tag: "Sam Lee" });
  });

  it("reads the fixed facet keys, and Vehicles' own with Vehicles on, before any photo is tagged with them", () => {
    expect(mapKeyword(kw("m", "Model", "911 GT3"), ctx({}, ["wildlife"]))).toMatchObject({ tag: "Model|911 GT3" });
    expect(mapKeyword(kw("n", "Car number", "46"), ctx({}, ["vehicles"]))).toMatchObject({ tag: "Car|46" });
    expect(mapKeyword(kw("o", "Operator", "Ryanair"), ctx({}, ["vehicles"]))).toMatchObject({
      tag: "Operator|Ryanair",
    });
    // Without Vehicles they're ordinary keywords; a bare facet keyword the person doesn't use stays theirs.
    expect(mapKeyword(kw("o", "Operator", "Ryanair"), ctx({}, ["wildlife"]))).toMatchObject({ tag: "Ryanair" });
    expect(mapKeyword(kw("c", "Class"), ctx({}, ["wildlife"]))).toMatchObject({ tag: "Class" });
  });

  it("follows a root renamed or pointed at a nested keyword", () => {
    const c = ctx({ roots: { ...ctx().roots, species: "Animals > Birds" } });
    expect(mapKeyword(kw("a", "Animals", "Birds", "Ardea herodias"), c)).toMatchObject({ speciesId: "sp-heron" });
    expect(speciesNameOf(kw("a", "Animals", "Birds", "Ardea herodias"), c)).toBe("ardea herodias");
    expect(speciesNameOf(kw("a", "Species", "Ardea herodias"), c)).toBeNull();
  });

  it("means a linked keyword's entity, and reads a renamed linked tag by its new name", () => {
    const links = new Map<string, Link>([
      ["k1", { kind: "event", entityId: "ev-1", tag: null, nameSeen: "Old name" }],
      ["k2", { kind: "tag", entityId: null, tag: "Team|Lions", nameSeen: "Lions" }],
      ["k3", { kind: "tag", entityId: null, tag: "Team|Lions", nameSeen: "Lions" }],
    ]);
    const c = ctx({ links });
    expect(mapKeyword(kw("k1", "Elsewhere", "New name"), c)).toMatchObject({ eventId: "ev-1", name: "New name" });
    expect(mapKeyword(kw("k2", "Teams", "Football", "Lions"), c)).toMatchObject({ tag: "Team|Lions" });
    expect(mapKeyword(kw("k3", "Teams", "Football", "Tigers"), c)).toMatchObject({ tag: "Team|Tigers" });
  });
});

describe("mapPhoto", () => {
  it("keeps every event in order, the last species, and each tag once", () => {
    const m = mapPhoto(
      [
        kw("a", "Events", "Summer Fair"),
        kw("b", "Events", "Dance Night"),
        kw("c", "Species", "Ardea herodias"),
        kw("d", "Family"),
        kw("e", "family"),
      ],
      ctx(),
    );
    expect(m.events.map((e) => e.name)).toEqual(["Summer Fair", "Dance Night"]);
    expect(m.species).toEqual({ uuid: "c", speciesId: "sp-heron" });
    expect(m.tags).toEqual([{ uuid: "d", tag: "Family" }]);
  });
});
