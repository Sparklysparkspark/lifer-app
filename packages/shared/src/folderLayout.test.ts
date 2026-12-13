import { describe, expect, it } from "vitest";
import { isLayoutLevel } from "./folderLayout.js";

describe("isLayoutLevel", () => {
  it("takes date patterns with the user's own words and refuses other characters", () => {
    expect(isLayoutLevel("date:YYYY-MM-DD")).toBe(true);
    expect(isLayoutLevel("dateLabel:MMMM YYYY Pictures")).toBe(true);
    expect(isLayoutLevel("date:Pictures")).toBe(false);
    expect(isLayoutLevel("date:YYYY/MM")).toBe(false);
  });

  it("stays fast on a long hostile pattern", () => {
    const started = performance.now();
    expect(isLayoutLevel(`date:${"MMMM".repeat(14)}!`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
