import { describe, expect, it } from "vitest";
import { MODE_FILING_PRESETS, isLayoutLevel, type FilingRule } from "./folderLayout.js";
import {
  PATTERN_TOKENS,
  levelsForPhoto,
  patternOf,
  renderFolderName,
  tokensAllowedFor,
  type PhotoFacts,
} from "./folderPattern.js";

const preset = (id: string) => MODE_FILING_PRESETS.vehicles!.find((p) => p.id === id)!.rules.edit;
const pathFor = (rule: FilingRule, facts: PhotoFacts) =>
  levelsForPhoto(rule, facts)
    .map((level) => renderFolderName(patternOf(level)!, facts))
    .filter(Boolean)
    .join("/");

const day = "2026-03-14";
const vehicle = (v: Partial<NonNullable<PhotoFacts["vehicle"]>>): PhotoFacts["vehicle"] => ({
  kind: null,
  make: null,
  model: null,
  facets: {},
  ...v,
});
const a320: PhotoFacts = { day, vehicle: vehicle({ kind: "aircraft", make: "Airbus", model: "A320neo" }) };

describe("vehicle tokens", () => {
  it("are Vehicles' alone", () => {
    const vehicleTokens = ["kind", "make", "model", "registration", "fleet number", "car number", "vessel name"];
    for (const mode of ["wildlife", "general", "sports"] as const)
      expect(tokensAllowedFor(mode).some((t) => vehicleTokens.includes(t))).toBe(false);
    expect(tokensAllowedFor("vehicles")).toEqual(PATTERN_TOKENS.filter((t) => t !== "season" && t !== "sport"));
  });

  it("drop a level with no value", () => {
    expect(renderFolderName("{make}", { day })).toBeNull();
    expect(renderFolderName("{make}", { day, vehicle: vehicle({}) })).toBeNull();
    expect(renderFolderName("{make} {model}", { day, vehicle: vehicle({ model: "Spitfire" }) })).toBe("Spitfire");
  });

  it("don't repeat a make the model already names", () => {
    const facts = { day, vehicle: vehicle({ make: "Ferrari", model: "Ferrari 488 GTB" }) };
    expect(renderFolderName("{make} {model}", facts)).toBe("Ferrari 488 GTB");
  });

  it("cut a very long model at 80 characters and keep it a safe Windows name", () => {
    const model = `${"Model ".repeat(33)}x:y*z?`.slice(0, 200).padEnd(200, "a");
    const name = renderFolderName("{model}", { day, vehicle: vehicle({ model }) })!;
    expect(Array.from(name).length).toBeLessThanOrEqual(80);
    expect(name).not.toMatch(/[/\\:*?"<>|]|[. ]$/);
    expect(renderFolderName("{model}", { day, vehicle: vehicle({ model: "nul" }) })).toBe("nul_");
    expect(renderFolderName("{model}", { day, vehicle: vehicle({ model: "a/b\\c" }) })).toBe("a b c");
  });

  it("read facets", () => {
    const f = (facets: Record<string, string>) => ({ day, vehicle: vehicle({ facets }) });
    expect(renderFolderName("Car {car number}", f({ Car: "46" }))).toBe("Car 46");
    expect(renderFolderName("Car {car number}", f({}))).toBeNull();
    expect(renderFolderName("{registration}{fleet number}{vessel name}", f({ "Fleet number": "66001" }))).toBe("66001");
  });
});

describe("Vehicles presets", () => {
  it("start with year and date, and every level is valid", () => {
    expect(MODE_FILING_PRESETS.vehicles![0].id).toBe("yearAndDate");
    for (const { rules } of MODE_FILING_PRESETS.vehicles!) {
      const levels = [...rules.edit.layout, ...(rules.edit.branches ?? []).flatMap((b) => b.levels)];
      expect(levels.every(isLayoutLevel)).toBe(true);
    }
  });

  it("file by kind, make and model, and by date before anything is confirmed", () => {
    expect(pathFor(preset("makeAndModel"), a320)).toBe("Vehicles/Aircraft/Airbus/A320neo");
    expect(pathFor(preset("makeAndModel"), { day, place: "Duxford", vehicle: vehicle({ kind: "car" }) })).toBe(
      "Vehicles/2026/2026-03-14 Duxford",
    );
    expect(pathFor(preset("makeAndModel"), { day })).toBe("Vehicles/2026/2026-03-14");
    expect(pathFor(preset("makeAndModel"), { vehicle: vehicle({ model: "Spitfire" }) })).toBe("Vehicles/Spitfire");
    expect(pathFor(preset("yearAndDate"), { day, place: "Duxford" })).toBe("Vehicles/2026/2026-03-14 Duxford");
  });

  it("file an event's photos by car number, and the rest by date", () => {
    const rule = preset("eventAndCar");
    const atEvent: PhotoFacts = {
      day,
      trip: { name: "Silverstone Trackday", kind: "event" },
      vehicle: vehicle({ facets: { Car: "46" } }),
    };
    expect(pathFor(rule, atEvent)).toBe("Vehicles/2026/Silverstone Trackday 2026/Car 46");
    expect(pathFor(rule, { ...atEvent, vehicle: undefined })).toBe("Vehicles/2026/Silverstone Trackday 2026");
    expect(pathFor(rule, { day })).toBe("Vehicles/2026/2026-03-14");
  });
});
