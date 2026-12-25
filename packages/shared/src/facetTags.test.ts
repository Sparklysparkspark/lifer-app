import { describe, expect, it } from "vitest";
import { facetTag, facetValueProblem, parseFacetTag } from "./facetTags.js";

describe("facet tags", () => {
  it("reads only known facets with a usable value", () => {
    expect(parseFacetTag(facetTag("Player", "Sam Lee"))).toEqual({ facet: "Player", value: "Sam Lee" });
    expect(parseFacetTag("Coach|Pat")).toBeNull();
    expect(parseFacetTag("flight shot")).toBeNull();
    expect(parseFacetTag("Team|")).toBeNull();
    expect(parseFacetTag("Team|A|B")).toBeNull();
  });

  it("checks values as trimmed text without bars or control characters", () => {
    expect(facetValueProblem(" 23 ")).toBeNull();
    expect(facetValueProblem("a".repeat(200))).toBeNull();
    expect(facetValueProblem("a".repeat(201))).not.toBeNull();
    expect(facetValueProblem("  ")).not.toBeNull();
    expect(facetValueProblem("Lions\tTigers")).not.toBeNull();
  });
});
