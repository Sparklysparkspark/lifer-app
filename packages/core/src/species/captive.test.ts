import { describe, expect, it } from "vitest";
import { CAPTIVE_WEIGHTS as W, captiveWeight } from "./captive.js";

describe("captive weight", () => {
  it("is neutral with nothing to go on, full in a captive scene and lowest in a wild one", () => {
    expect(captiveWeight(null)).toBeCloseTo(W.neutral);
    expect(captiveWeight(0.05)).toBeCloseTo(W.captive);
    expect(captiveWeight(-0.05)).toBeCloseTo(W.wild);
    const between = captiveWeight(-0.01);
    expect(between).toBeLessThan(W.neutral);
    expect(between).toBeGreaterThan(W.wild);
  });
});
