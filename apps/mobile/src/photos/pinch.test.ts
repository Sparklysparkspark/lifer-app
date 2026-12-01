import { describe, expect, it } from "vitest";
import { BAND, COLUMN_STEPS, bandScale, pinchTarget, settleFrom, stepColumns, WARM_CAP, warmRange } from "./pinch";

describe("pinchTarget", () => {
  it("does nothing until the scale clearly changes", () => {
    expect(pinchTarget(5, 1.25)).toBe(5);
    expect(pinchTarget(5, 0.8)).toBe(5);
    // Inside the 1.5x the grid visibly follows, so a pinch that looks big enough commits.
    expect(pinchTarget(5, 1.35)).toBe(3);
    expect(pinchTarget(5, 0.74)).toBe(7);
    expect(pinchTarget(5, 1)).toBe(5);
  });
  it("a clear pinch moves one step, and so does a huge one: one gesture, one step", () => {
    expect(pinchTarget(5, 1.8)).toBe(3);
    expect(pinchTarget(5, 0.55)).toBe(7);
    expect(pinchTarget(5, 4)).toBe(3);
    expect(pinchTarget(5, 5)).toBe(3);
    expect(pinchTarget(9, 0.1)).toBe(12);
  });
  it("only the scale at release counts: pinching out then back undoes the step", () => {
    expect(pinchTarget(9, 2)).toBe(7);
    expect(pinchTarget(9, 1)).toBe(9);
  });
  it("stops at the ends of the ladder", () => {
    expect(pinchTarget(1, 3)).toBe(1);
    expect(pinchTarget(16, 0.3)).toBe(16);
  });
});

describe("stepColumns", () => {
  it("steps along 1, 3, 5, 7, 9, 12, 16 and stops at the ends", () => {
    expect(COLUMN_STEPS).toEqual([1, 3, 5, 7, 9, 12, 16]);
    expect(stepColumns(3, -1)).toBe(5);
    expect(stepColumns(5, -4)).toBe(16);
    expect(stepColumns(16, -2)).toBe(16);
    expect(stepColumns(3, 5)).toBe(1);
  });
  it("snaps an old saved count onto the ladder", () => {
    expect(stepColumns(4, 0)).toBe(3);
  });
});

describe("pinch band", () => {
  it("follows the fingers inside 0.7 to 1.5 and eases past it, never turning back", () => {
    expect(bandScale(1)).toBe(1);
    expect(bandScale(1.2)).toBeCloseTo(1.2, 10);
    expect(bandScale(0.8)).toBeCloseTo(0.8, 10);
    const out = [1.6, 2, 3, 4, 6].map(bandScale);
    expect(out[0]).toBeGreaterThan(1.5);
    expect(out[0]).toBeLessThan(1.6);
    for (let k = 1; k < out.length; k++) expect(out[k]).toBeGreaterThanOrEqual(out[k - 1]);
    expect(bandScale(0.5)).toBeLessThan(0.7);
    expect(bandScale(0.5)).toBeGreaterThan(0.5);
    expect(bandScale(0.01)).toBe(BAND.output[0]);
  });
  it("is continuous at the band's points", () => {
    for (const x of BAND.input) expect(bandScale(x - 1e-9)).toBeCloseTo(bandScale(x + 1e-9), 6);
  });
});

describe("settleFrom", () => {
  it("starts the new grid where the old one was drawn, so a tile keeps its size on screen", () => {
    const W = 390;
    // Let go pinching out from 5 to 3 columns while drawn at 1.5.
    expect((W / 3) * settleFrom(1.5, 5, 3)).toBeCloseTo((W / 5) * 1.5, 6);
    // Pinching in from 9 to 12 at 0.7.
    expect((W / 12) * settleFrom(0.7, 9, 12)).toBeCloseTo((W / 9) * 0.7, 6);
    expect(settleFrom(1.2, 5, 5)).toBe(1.2);
  });
});

describe("warmRange", () => {
  it("reaches as far as the next denser grid would show, centred on the photos in view", () => {
    // 3 across, rows of photos 300 to 344 in view: 5 across shows about (5/3)^2 as many.
    expect(warmRange(300, 344, 3, 60_000)).toEqual([259, 385]);
  });

  it("stays inside the library and under the cap", () => {
    expect(warmRange(0, 44, 3, 100)).toEqual([0, 85]);
    const [a, b] = warmRange(5_000, 5_400, 12, 60_000);
    expect(b - a + 1).toBeLessThanOrEqual(WARM_CAP + 1);
  });
});
