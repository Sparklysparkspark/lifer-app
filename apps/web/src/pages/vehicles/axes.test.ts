import { describe, expect, it } from "vitest";
import { typedCarNumber } from "./axes";

describe("typedCarNumber", () => {
  it("reads =46= in any detail and a bare number in the Car field only", () => {
    expect(typedCarNumber(" =46= ", "Team")).toBe("46");
    expect(typedCarNumber("46", "Car")).toBe("46");
    expect(typedCarNumber("46", "Team")).toBeNull();
    expect(typedCarNumber("Le Mans", "Car")).toBeNull();
    expect(typedCarNumber("=4 6=", "Car")).toBeNull();
  });
});
