import { describe, expect, it } from "vitest";
import { COLUMN_STEPS, liveScale, pinchGate, pinchTarget, rebase, stepColumns } from "./pinch";

describe("pinchTarget", () => {
  it("does nothing until the scale clearly changes", () => {
    expect(pinchTarget(5, 1.6)).toBe(5);
    expect(pinchTarget(5, 0.62)).toBe(5);
  });
  it("a clear pinch moves one step, a huge one two", () => {
    expect(pinchTarget(5, 1.8)).toBe(3);
    expect(pinchTarget(5, 0.55)).toBe(7);
    expect(pinchTarget(5, 4)).toBe(3);
    expect(pinchTarget(5, 5)).toBe(1);
  });
});

describe("pinchGate", () => {
  it("one long pinch-out moves one step however many updates and re-renders follow", () => {
    const g = pinchGate();
    g.begin(9);
    const changes = [1.2, 1.5, 1.8, 2.2, 2.6, 3, 3.5, 4, 4, 4, 4].map((s) => g.update(s)).filter((c) => c !== null);
    expect(changes).toEqual([7]);
  });
  it("pinching back within the gesture undoes the step", () => {
    const g = pinchGate();
    g.begin(9);
    expect(g.update(2)).toBe(7);
    expect(g.update(1)).toBe(9);
    expect(g.update(1)).toBeNull();
  });
  it("each gesture starts from the grid it began on", () => {
    const g = pinchGate();
    g.begin(9);
    expect(g.update(0.5)).toBe(12);
    g.begin(12);
    expect(g.update(0.5)).toBe(16);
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

describe("live pinch scale", () => {
  it("follows the fingers inside the band and eases past it, never turning back", () => {
    expect(liveScale(1.2, 1)).toBe(1.2);
    expect(liveScale(0.8, 1)).toBe(0.8);
    const out = [1.6, 2, 3].map((s) => liveScale(s, 1));
    expect(out[0]).toBeGreaterThan(1.5);
    expect(out[0]).toBeLessThan(1.6);
    expect(out[1]).toBeGreaterThan(out[0]);
    expect(out[2]).toBeGreaterThan(out[1]);
    expect(liveScale(0.5, 1)).toBeLessThan(0.7);
    expect(liveScale(0.5, 1)).toBeGreaterThan(0.5);
  });

  it("rebases at a column step so a tile keeps its size on screen", () => {
    const W = 390;
    // Pinching in from 5 to 7 columns at a total scale of 0.8.
    const before = (W / 5) * liveScale(0.8, 1);
    const after = (W / 7) * liveScale(0.8, rebase(1, 5, 7));
    expect(after).toBeCloseTo(before, 6);
    // Two steps stack: 5 to 7 to 9.
    const base = rebase(rebase(1, 5, 7), 7, 9);
    expect((W / 9) * liveScale(0.75, base)).toBeCloseTo((W / 5) * liveScale(0.75, 1), 6);
  });
});
