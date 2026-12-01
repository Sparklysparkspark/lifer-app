import { describe, expect, it } from "vitest";
import { scrollChrome } from "./scrollChrome";

const run = (ys: number[]) => {
  const c = scrollChrome();
  return ys.map((y) => c.update(y)).filter((v) => v !== null);
};

describe("scrollChrome", () => {
  it("hides once on a scroll down, however long", () => {
    expect(run([0, 10, 30, 60, 200, 900, 5000])).toEqual([false]);
  });
  it("comes back as soon as the scroll turns up, far from the top", () => {
    expect(run([0, 400, 1000, 990, 960, 900])).toEqual([false, true]);
  });
  it("ignores small jitter either way", () => {
    expect(run([0, 15, 5, 20, 12])).toEqual([]);
    expect(run([0, 500, 490, 500, 488])).toEqual([false]);
  });
  it("is always shown at the top", () => {
    expect(run([0, 500, 520, 4])).toEqual([false, true]);
  });
});
