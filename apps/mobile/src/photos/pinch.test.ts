import { describe, expect, it } from "vitest";
import {
  BAND,
  COLUMN_STEPS,
  bandScale,
  fadeAt,
  handoff,
  onScreen,
  pinchTarget,
  refocus,
  stepColumns,
  WARM_CAP,
  warmRange,
} from "./pinch";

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
  it("reaches 2 and 1 across by pinching out", () => {
    expect(pinchTarget(3, 1.4)).toBe(2);
    expect(pinchTarget(2, 1.4)).toBe(1);
    expect(pinchTarget(1, 0.7)).toBe(2);
  });
  it("stops at the ends of the ladder", () => {
    expect(pinchTarget(1, 3)).toBe(1);
    expect(pinchTarget(16, 0.3)).toBe(16);
  });
});

describe("stepColumns", () => {
  it("steps along 1, 2, 3, 5, 7, 9, 12, 16 and stops at the ends", () => {
    expect(COLUMN_STEPS).toEqual([1, 2, 3, 5, 7, 9, 12, 16]);
    expect(stepColumns(3, 1)).toBe(2);
    expect(stepColumns(3, -1)).toBe(5);
    expect(stepColumns(5, -4)).toBe(16);
    expect(stepColumns(16, -2)).toBe(16);
    expect(stepColumns(3, 5)).toBe(1);
    expect(stepColumns(1, -1)).toBe(2);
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

describe("fadeAt", () => {
  it("brings the next grid in before the scale that commits a step", () => {
    expect(fadeAt("out", 1)).toBe(0);
    expect(fadeAt("out", 1.3)).toBeGreaterThan(0.6);
    expect(fadeAt("out", 2)).toBe(1);
    expect(fadeAt("in", 1)).toBe(0);
    expect(fadeAt("in", 0.77)).toBeGreaterThan(0.6);
    expect(fadeAt("in", 0.5)).toBe(1);
  });
});

describe("handoff", () => {
  const F = { x: 120, y: 400 };
  it("draws the new grid's photo where the old grid drew it, at the old tile's size", () => {
    // Old grid: 5 across (78 pt), let go at 1.4 with a leftover shift; the photo's centre at (200, 300).
    const shift = { x: 6, y: -10 };
    const at = onScreen({ x: 200, y: 300 }, F, 1.4, shift);
    // New grid: 3 across (131 pt), the same photo at rest at (65, 410).
    const scale = 1.4 * (78 / 131);
    const t = handoff(at, F, scale, { x: 65, y: 410 });
    const drawn = onScreen({ x: 65, y: 410 }, F, scale, t);
    expect(drawn.x).toBeCloseTo(at.x, 9);
    expect(drawn.y).toBeCloseTo(at.y, 9);
    // Its size on screen is the old tile's as drawn.
    expect(131 * scale).toBeCloseTo(78 * 1.4, 9);
  });
  it("is no shift when the photo is already in place at rest", () => {
    expect(handoff({ x: 50, y: 60 }, F, 1, { x: 50, y: 60 })).toEqual({ x: 0, y: 0 });
  });
});

describe("refocus", () => {
  it("moves the scale's centre without moving anything on screen", () => {
    const shift = { x: 12, y: -30 };
    const from = { x: 100, y: 200 };
    const to = { x: 300, y: 500 };
    const t = refocus(shift, 1.3, from, to);
    for (const p of [
      { x: 0, y: 0 },
      { x: 250, y: 700 },
    ]) {
      const a = onScreen(p, from, 1.3, shift);
      const b = onScreen(p, to, 1.3, t);
      expect(b.x).toBeCloseTo(a.x, 9);
      expect(b.y).toBeCloseTo(a.y, 9);
    }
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
