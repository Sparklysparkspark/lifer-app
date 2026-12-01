import { describe, expect, it } from "vitest";
import { COLUMN_STEPS, pinchGate, pinchTarget, stepColumns } from "./pinch";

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
