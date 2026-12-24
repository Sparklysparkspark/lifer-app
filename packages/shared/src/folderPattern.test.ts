import { describe, expect, it } from "vitest";
import {
  FOLDER_LEVELS,
  MODE_FILING_PRESETS,
  formatDatePattern,
  isLayoutLevel,
  levelsAllowedFor,
  type FilingRule,
} from "./folderLayout.js";
import { levelsForPhoto, patternOf, renderFolderName, safeFolderName, type PhotoFacts } from "./folderPattern.js";
import { eventFolders, monthFolders2001, tripFolders } from "./eventsAndTripsLibrary.fixture.js";

const preset = (id: string) => MODE_FILING_PRESETS.general!.find((p) => p.id === id)!.rules.edit;
const pathFor = (rule: FilingRule, facts: PhotoFacts) =>
  levelsForPhoto(rule, facts)
    .map((level) => renderFolderName(patternOf(level)!, facts))
    .filter(Boolean)
    .join("/");

const day = "2026-03-14";
const event: PhotoFacts = { day, trip: { name: "Christmas", kind: "event" } };
const trip: PhotoFacts = { day, trip: { name: "Kenya", kind: "trip" }, place: "Nairobi", country: "Kenya" };
const undated: PhotoFacts = { day: null };
const placeOnly: PhotoFacts = { day, place: "Nairobi" };
const yearInName: PhotoFacts = { day: "2007-07-02", trip: { name: "Iceland 2007", kind: "trip" } };
const longName = "Kenya ".repeat(40).trim();
const long: PhotoFacts = { day, trip: { name: longName, kind: "trip" } };
const odd: PhotoFacts = { day, trip: { name: "Portugal / Lisbon:Sintra...", kind: "trip" } };

describe("General presets", () => {
  const cases: [string, PhotoFacts, string, string, string][] = [
    // photo, By year and date, By date, Events and trips
    ["event", event, "General/2026/2026-03-14 Christmas", "2026/2026-03-14", "Events/Christmas 2026"],
    ["trip", trip, "General/2026/2026-03-14 Kenya", "2026/2026-03-14", "Trips/Kenya 2026"],
    ["undated", undated, "General/Undated/Undated", "Undated/Undated", "By year/Undated Miscellaneous/Undated"],
    [
      "place, no trip",
      placeOnly,
      "General/2026/2026-03-14 Nairobi",
      "2026/2026-03-14",
      "By year/2026 Miscellaneous/Mar 2026",
    ],
    [
      "year in the trip's name",
      yearInName,
      "General/2007/2007-07-02 Iceland 2007",
      "2007/2007-07-02",
      "Trips/Iceland 2007",
    ],
    [
      "/, : and trailing dots",
      odd,
      "General/2026/2026-03-14 Portugal Lisbon Sintra",
      "2026/2026-03-14",
      "Trips/Portugal Lisbon Sintra 2026",
    ],
  ];
  it.each(cases)("files a %s photo", (_, facts, yearAndDate, date, eventsAndTrips) => {
    expect(pathFor(preset("yearAndDate"), facts)).toBe(yearAndDate);
    expect(pathFor(preset("date"), facts)).toBe(date);
    expect(pathFor(preset("eventsAndTrips"), facts)).toBe(eventsAndTrips);
  });

  it("cuts a 200-character trip name and keeps the year", () => {
    const name = pathFor(preset("eventsAndTrips"), long).split("/")[1];
    expect(name.length).toBeLessThanOrEqual(120);
    expect(name).toMatch(/^Kenya Kenya .* 2026$/);
  });

  it("starts with By year and date, and every preset is a valid rule", () => {
    expect(MODE_FILING_PRESETS.general![0].id).toBe("yearAndDate");
    for (const { rules } of MODE_FILING_PRESETS.general!) {
      const levels = [...rules.edit.layout, ...(rules.edit.branches ?? []).flatMap((b) => b.levels)];
      expect(levels.every(isLayoutLevel)).toBe(true);
    }
  });
});

describe("an events-and-trips library", () => {
  const yearOf = (name: string) => /\b(\d{4})$/.exec(name)?.[1];
  const named = (kind: "trip" | "event", name: string): PhotoFacts => ({
    day: `${yearOf(name)}-06-01`,
    trip: { name, kind },
  });

  it("names every event folder as written, with or without the year in the event's name", () => {
    for (const folder of eventFolders) {
      const withoutYear = folder.replace(/ \d{4}$/, "");
      expect(pathFor(preset("eventsAndTrips"), named("event", folder))).toBe(`Events/${folder}`);
      expect(
        pathFor(preset("eventsAndTrips"), { ...named("event", withoutYear), day: `${yearOf(folder)}-06-01` }),
      ).toBe(`Events/${folder}`);
    }
  });

  it("names every trip folder as written, cleaning only the ':' Windows refuses", () => {
    for (const folder of tripFolders.filter(yearOf)) {
      expect(pathFor(preset("eventsAndTrips"), named("trip", folder))).toBe(`Trips/${folder.replace(":", " ")}`);
    }
  });

  it("writes month folders short or long, and the year first or last", () => {
    const months = monthFolders2001.filter((n) => /^[A-Z][a-z]+ 2001$/.test(n));
    for (const folder of months) {
      const m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(
        folder.slice(0, 3),
      );
      const facts = { day: `2001-${String(m + 1).padStart(2, "0")}-10` };
      const pattern = folder.split(" ")[0].length > 3 ? "{month name} {year}" : "{month short} {year}";
      expect(renderFolderName(pattern, facts)).toBe(folder);
    }
    expect(months).toContain("Apr 2001");
    expect(months).toContain("July 2001");
    expect(renderFolderName("{year} {trip}", { day: "2001-08-01", trip: { name: "Lake Cabin", kind: "trip" } })).toBe(
      "2001 Lake Cabin",
    );
    expect(
      renderFolderName("{year} {trip}", { day: "2005-08-01", trip: { name: "2005 Summer Vacation", kind: "trip" } }),
    ).toBe("2005 Summer Vacation");
  });
});

describe("renderFolderName", () => {
  it("drops an empty token with its separator, and a level whose tokens are all empty", () => {
    expect(renderFolderName("{trip} {year}", { day })).toBe("2026");
    expect(renderFolderName("{date} {trip or place}", { day })).toBe("2026-03-14");
    expect(renderFolderName("{year} - {trip} - {place}", { day, place: "Nairobi" })).toBe("2026 - Nairobi");
    expect(renderFolderName("{trip} Photos", { day })).toBeNull();
    expect(renderFolderName("Scans", undated)).toBe("Scans");
  });

  it("never repeats a value, in either order", () => {
    expect(renderFolderName("{trip} {year}", yearInName)).toBe("Iceland 2007");
    expect(renderFolderName("{year} {trip}", yearInName)).toBe("Iceland 2007");
    expect(renderFolderName("{trip} {country}", trip)).toBe("Kenya");
    expect(renderFolderName("{month short} {year}", undated)).toBe("Undated");
    // Whole words only: "Mar" is not in "Marsa".
    // A date never drops another date.
    expect(renderFolderName("{year}-{month}-{day}", { day: "2026-03-03" })).toBe("2026-03-03");
    expect(renderFolderName("{year}-{month}-{day}", { day: "2026-11-11" })).toBe("2026-11-11");
    expect(renderFolderName("{month} {day}", { day: "2026-11-11" })).toBe("11 11");
    expect(renderFolderName("{trip} {month short}", { day, trip: { name: "Marsa", kind: "trip" } })).toBe("Marsa Mar");
  });

  it("keeps {trip} and {event} to their own kind; {trip or place} takes either", () => {
    expect(renderFolderName("{trip}", event)).toBeNull();
    expect(renderFolderName("{event}", trip)).toBeNull();
    expect(renderFolderName("{trip or place}", event)).toBe("Christmas");
    expect(renderFolderName("{trip or place}", placeOnly)).toBe("Nairobi");
  });

  it("writes every token", () => {
    const facts = { ...trip, province: "Nairobi County", camera: "Z 9" };
    const expected: Record<string, string> = {
      year: "2026",
      month: "03",
      "month name": "March",
      "month short": "Mar",
      day: "14",
      date: "2026-03-14",
      place: "Nairobi",
      country: "Kenya",
      province: "Nairobi County",
      camera: "Z 9",
    };
    for (const [token, value] of Object.entries(expected)) expect(renderFolderName(`{${token}}`, facts)).toBe(value);
  });
});

describe("composed and decomposed names", () => {
  const nfd = "Zu\u0308rich"; // "Zürich" as macOS file APIs can return it
  it("writes NFC and treats both forms as the same words", () => {
    expect(safeFolderName(nfd)).toBe("Z\u00fcrich");
    expect(renderFolderName("{trip} {place}", { day, trip: { name: nfd, kind: "trip" }, place: "Z\u00fcrich" })).toBe(
      "Z\u00fcrich",
    );
  });
});

describe("safeFolderName", () => {
  it("makes a name every system accepts", () => {
    expect(safeFolderName('a/b\\c:d*e?f"g<h>i|j')).toBe("a b c d e f g h i j");
    expect(safeFolderName("  ..Trip.. ")).toBe("Trip");
    expect(safeFolderName("tab\tnew\nline")).toBe("tab new line");
    expect(safeFolderName("CON")).toBe("CON_");
    expect(safeFolderName("nul.txt")).toBe("nul_.txt");
    expect(safeFolderName("Aux. Party")).toBe("Aux_. Party");
    expect(safeFolderName("NUL .txt")).toBe("NUL_ .txt");
    expect(safeFolderName("CONIN$")).toBe("CONIN$_");
    expect(safeFolderName("conout$.log")).toBe("conout$_.log");
    expect(safeFolderName("Console")).toBe("Console");
    expect(safeFolderName("..")).toBeNull();
    expect(safeFolderName(" . ")).toBeNull();
  });

  it("caps length in characters and in bytes, without splitting a character", () => {
    expect(safeFolderName("a".repeat(300))!.length).toBe(120);
    const emoji = safeFolderName("🦁".repeat(100))!;
    expect(new TextEncoder().encode(emoji).length).toBeLessThanOrEqual(240);
    expect(Array.from(emoji).every((c) => c === "🦁")).toBe(true);
  });
});

describe("name: levels", () => {
  it("takes known tokens and words, and refuses the rest", () => {
    expect(isLayoutLevel("name:{trip} {year}")).toBe(true);
    expect(isLayoutLevel("name:{year} Miscellaneous")).toBe(true);
    expect(isLayoutLevel("name:Scans")).toBe(true);
    expect(isLayoutLevel("name:{species}")).toBe(false);
    expect(isLayoutLevel("name:{year")).toBe(false);
    expect(isLayoutLevel("name:{}")).toBe(false);
    expect(isLayoutLevel("name:{{year}} {year?}")).toBe(true);
    expect(isLayoutLevel("name:{trip?}")).toBe(false);
    expect(isLayoutLevel("name:{year}}")).toBe(false);
    expect(isLayoutLevel("name:{year}/{date}")).toBe(false);
    expect(isLayoutLevel("name:a\\b")).toBe(false);
    expect(isLayoutLevel("name:..")).toBe(false);
    expect(isLayoutLevel("name: ")).toBe(false);
    expect(isLayoutLevel(`name:${"a".repeat(121)}`)).toBe(false);
    expect(isLayoutLevel(`name:${"a".repeat(120)}`)).toBe(true);
  });
});

describe("patternOf", () => {
  it("shows today's levels as patterns that write the same names", () => {
    for (const p of ["YYYY-MM-DD", "MMMM YYYY Pictures", "DD MMM", "YYYYMMDD", "YYYY_MM"]) {
      expect(renderFolderName(patternOf(`date:${p}`)!, { day })).toBe(formatDatePattern(p, day));
    }
    expect(patternOf("dateLabel:YYYY-MM-DD")).toBe("{year?}-{month?}-{day?} {trip or place}");
    expect(renderFolderName(patternOf("dateLabel:YYYY-MM-DD")!, trip)).toBe("2026-03-14 Kenya");
    expect(patternOf("fixed:Wildlife")).toBe("Wildlife");
    expect(patternOf("month")).toBe("{year?}-{month?}");
    expect(patternOf("fixed:Shots {2019}")).toBe("Shots {{2019}}");
    expect(renderFolderName(patternOf("fixed:Shots {2019}")!, undated)).toBe("Shots {2019}");
    expect(patternOf("species")).toBeNull();
  });
});

describe("levelsForPhoto", () => {
  const base = preset("date");
  it("uses the layout without branches, and falls back to other, then the layout", () => {
    expect(levelsForPhoto(base, event)).toEqual(base.layout);
    const otherOnly = { ...base, branches: [{ when: "other" as const, levels: ["name:{year}"] }] };
    expect(levelsForPhoto(otherOnly, trip)).toEqual(["name:{year}"]);
    const eventOnly = { ...base, branches: [{ when: "event" as const, levels: ["fixed:Events"] }] };
    expect(levelsForPhoto(eventOnly, trip)).toEqual(base.layout);
    expect(levelsForPhoto(eventOnly, event)).toEqual(["fixed:Events"]);
  });
});

describe("levelsAllowedFor", () => {
  it("keeps taxon levels to Wildlife", () => {
    expect(levelsAllowedFor("wildlife")).toEqual(FOLDER_LEVELS);
    expect(levelsAllowedFor("general")).toEqual(["year", "month", "date", "trip", "country", "province", "place"]);
  });
});
