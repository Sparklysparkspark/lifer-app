import { describe, expect, it } from "vitest";
import { facetTagsFromKeywords, fullName, matchSubjects, type Subject } from "./catalog.js";

const s = (id: string, kind: Subject["kind"], name: string, parentId: string | null = null, synonyms: string[] = []) =>
  ({ id, kind, parentId, level: parentId ? "model" : "make", name, synonyms, ownerUserId: null }) as Subject;

const CATALOG = [
  s("ford", "car", "Ford"),
  s("mustang", "car", "Mustang", "ford"),
  s("porsche", "car", "Porsche"),
  s("911", "car", "911", "porsche", ["992", "997"]),
  s("mazda", "car", "Mazda"),
  s("mx5", "car", "MX-5", "mazda", ["Miata"]),
  s("ferrari", "car", "Ferrari"),
  s("f40", "car", "F40", "ferrari"),
  s("boeing", "aircraft", "Boeing"),
  s("737", "aircraft", "737", "boeing"),
  s("738", "aircraft", "737-800", "737", ["B738"]),
  s("ferry", "boat", "Ferry"),
  s("siemens", "train", "Siemens"),
  s("vectron", "train", "Vectron", "siemens"),
  s("emd", "train", "EMD"),
  s("class66", "train", "Class 66", "emd"),
];
const ids = (keywords: string[], folders: string[] = [], kinds?: Subject["kind"][]) =>
  matchSubjects(CATALOG, keywords, folders, kinds).map((m) => `${m.subjectId}:${m.source}`);

describe("matchSubjects", () => {
  it("needs the make beside a plain model name, so a horse or a year isn't a car", () => {
    expect(ids(["Mustang"])).toEqual([]);
    expect(ids(["911"])).toEqual([]);
    expect(ids(["Ford Mustang"])).toEqual(["mustang:keyword"]);
    expect(ids([], ["Photos/2024/Porsche_911_GT3"])).toEqual(["911:folder"]);
  });

  it("takes a specific name or code alone, and its make's synonyms", () => {
    expect(ids(["F40"])).toEqual(["f40:keyword"]);
    expect(ids(["Miata"])).toEqual(["mx5:keyword"]);
    expect(ids(["B738"])).toEqual(["738:keyword"]);
    expect(ids(["992"])).toEqual([]);
    expect(ids(["Porsche 992"])).toEqual(["911:keyword"]);
  });

  it("keeps the most specific entry and prefers a keyword over a folder", () => {
    expect(ids(["Boeing", "Boeing 737-800"])).toEqual(["738:keyword"]);
    expect(ids(["Ferrari"], ["Ferrari"])).toEqual(["ferrari:keyword"]);
    expect(ids(["Ferry"], [], ["car", "aircraft"])).toEqual([]);
  });

  it("takes a train class with the word Class, never a bare number, and a family with its builder", () => {
    expect(ids([], ["Trains/Class 66 at Doncaster"])).toEqual(["class66:folder"]);
    expect(ids([], ["Trains/66"])).toEqual([]);
    expect(ids(["Vectron"])).toEqual([]);
    expect(ids(["Siemens Vectron"])).toEqual(["vectron:keyword"]);
    expect(ids(["Siemens Vectron"], [], ["car"])).toEqual([]);
  });

  it("names entries as people say them", () => {
    const byId = new Map(CATALOG.map((c) => [c.id, c]));
    expect(fullName(byId.get("738")!, byId)).toBe("Boeing 737-800");
    expect(fullName(byId.get("ferry")!, byId)).toBe("Ferry");
  });
});

describe("facetTagsFromKeywords", () => {
  it("reads known facets from hierarchical keywords and registrations from plain ones", () => {
    expect(
      facetTagsFromKeywords(
        ["Event|Le Mans 2026", "event/Spa", "Birds|Gulls", "Event|"],
        ["G-EUPT", "N123AB", "D-AINY", "F-150", "C-130", "Le Mans"],
      ),
    ).toEqual(["Event|Le Mans 2026", "Event|Spa", "Registration|G-EUPT", "Registration|N123AB", "Registration|D-AINY"]);
  });

  it("maps older spellings to the contract's keys and reads Clutch's own", () => {
    expect(
      facetTagsFromKeywords(["Driver|Ana Silva", "Car number|46", "Make|Ferrari", "Fleet number|66001"], []),
    ).toEqual(["Player|Ana Silva", "Car|46", "Make|Ferrari", "Fleet number|66001"]);
  });

  it("never reads a fleet number from a plain keyword", () => {
    expect(facetTagsFromKeywords([], ["66001", "390 043"])).toEqual([]);
  });
});
