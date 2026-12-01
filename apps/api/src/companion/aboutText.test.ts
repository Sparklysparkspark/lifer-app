import { describe, expect, it } from "vitest";
import { aboutText } from "./phoneLibrary.js";

describe("aboutText", () => {
  it("leads with the summary paragraph and its own credit", () => {
    expect(
      aboutText({
        description: "Old text.",
        description_credit: "Wikipedia",
        summary_notes: {
          sections: [{ bullets: ["Small and brown", "Sings at dawn."] }],
          credit: "FishBase",
          licence: "CC BY-NC",
        },
      }),
    ).toEqual({ description: "Small and brown. Sings at dawn.", credit: "FishBase, CC BY-NC" });
  });

  it("falls back to the description, credited to Wikipedia when it says so", () => {
    expect(aboutText({ description: "Text.", description_credit: "From Wikipedia", summary_notes: null })).toEqual({
      description: "Text.",
      credit: "Wikipedia contributors, CC BY-SA",
    });
    expect(aboutText({ description: null, description_credit: null, summary_notes: { sections: [] } })).toEqual({
      description: null,
      credit: null,
    });
  });
});
