import { describe, expect, it } from "vitest";
import { defaultEventName } from "./sports.js";

describe("defaultEventName", () => {
  it("names the teams, else the venue, else the date", () => {
    const date = "2026-03-14";
    expect(defaultEventName({ date, home: "Riverside Lions", away: "Tigers", venue: "Main Field" })).toBe(
      "2026-03-14 Riverside Lions v Tigers",
    );
    expect(defaultEventName({ date, home: "Riverside Lions", venue: " Main Field " })).toBe("2026-03-14 Main Field");
    expect(defaultEventName({ date, home: " ", away: "Tigers" })).toBe("2026-03-14");
  });
});
