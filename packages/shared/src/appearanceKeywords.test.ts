import { describe, expect, it } from "vitest";
import { appearanceFromKeywords } from "./appearance.js";

describe("appearanceFromKeywords", () => {
  it("reads sex, life stage, plumage and morph from common keywords", () => {
    expect(appearanceFromKeywords(["Red-winged Blackbird", "Male", "breeding plumage", "Dark Morph"])).toEqual({
      sex: "male",
      lifeStage: null,
      plumage: "breeding",
      morph: "dark",
    });
    expect(appearanceFromKeywords(["chick"]).lifeStage).toBe("juvenile");
    expect(appearanceFromKeywords(["♀", "caterpillar"])).toMatchObject({ sex: "female", lifeStage: "larva" });
  });

  it("leaves a field unset when the keywords disagree, as a pair tagged male and female", () => {
    expect(appearanceFromKeywords(["male", "female", "adult"])).toMatchObject({ sex: null, lifeStage: "adult" });
  });

  it("reads nothing from keywords that aren't about appearance", () => {
    expect(appearanceFromKeywords(["Birds", "Belize", "Malecon"])).toEqual({
      sex: null,
      lifeStage: null,
      plumage: null,
      morph: null,
    });
  });
});
