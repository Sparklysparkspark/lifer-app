import { describe, expect, it } from "vitest";
import { MODE_FILING_PRESETS, isLayoutLevel, type FilingRule } from "./folderLayout.js";
import { levelsForPhoto, patternOf, renderFolderName, tokensAllowedFor, type PhotoFacts } from "./folderPattern.js";

const preset = MODE_FILING_PRESETS.sports![0].rules.edit;
const pathFor = (rule: FilingRule, facts: PhotoFacts) =>
  levelsForPhoto(rule, facts)
    .map((level) => renderFolderName(patternOf(level)!, facts))
    .filter(Boolean)
    .join("/");

const day = "2026-03-14";
const game: PhotoFacts = { day, trip: { name: "Lions v Tigers", kind: "event" }, season: "2026", sport: "Football" };

describe("season and sport tokens", () => {
  it("are Sports' alone", () => {
    for (const mode of ["wildlife", "general", "vehicles"] as const)
      expect(tokensAllowedFor(mode).some((t) => t === "season" || t === "sport")).toBe(false);
    expect(tokensAllowedFor("sports")).toEqual(expect.arrayContaining(["season", "sport"]));
  });

  it("read the event's season and sport, and drop a level with neither", () => {
    expect(renderFolderName("{sport} {season}", game)).toBe("Football 2026");
    expect(renderFolderName("{season}", { day })).toBeNull();
    expect(renderFolderName("{season?}", { day, season: "" })).toBeNull();
    expect(isLayoutLevel("name:{season?}")).toBe(true);
    expect(isLayoutLevel("name:{sport?}")).toBe(false);
  });
});

describe("Sports preset", () => {
  it("is valid, with an event and an other branch", () => {
    const levels = [...preset.layout, ...(preset.branches ?? []).flatMap((b) => b.levels)];
    expect(levels.every(isLayoutLevel)).toBe(true);
    expect(preset.branches?.map((b) => b.when)).toEqual(["event", "other"]);
  });

  it("files an event's photos by season, then date and event", () => {
    expect(pathFor(preset, game)).toBe("Sports/2026/2026-03-14 Lions v Tigers");
    expect(pathFor(preset, { ...game, season: null })).toBe("Sports/2026-03-14 Lions v Tigers");
  });

  it("files a photo in no event by date", () => {
    expect(pathFor(preset, { day })).toBe("Sports/2026-03-14");
    expect(pathFor(preset, { day, trip: { name: "Kenya", kind: "trip" } })).toBe("Sports/2026-03-14");
  });

  it("cuts a 200-character event name and keeps it a safe Windows name", () => {
    const name = `${"Grand Final ".repeat(17)}a:b*c?`.slice(0, 200).padEnd(200, "z");
    const folder = pathFor(preset, { ...game, trip: { name, kind: "event" } }).split("/")[2];
    expect(Array.from(folder).length).toBeLessThanOrEqual(120);
    expect(folder.startsWith("2026-03-14 Grand Final")).toBe(true);
    expect(folder).not.toMatch(/[/\\:*?"<>|]|[. ]$/);
  });
});
