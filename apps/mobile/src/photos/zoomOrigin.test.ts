import { describe, expect, it } from "vitest";
import { endZoom, registerZoomOrigin, zoomOpening, zoomOriginFor, zoomOriginLive, type ZoomOrigin } from "./zoomOrigin";

const grid = (): ZoomOrigin => ({ frameOf: () => null, reveal: () => undefined, hide: () => undefined });

describe("zoomOrigin", () => {
  it("hands the opening grid to a viewer on that photo only", () => {
    const g = grid();
    const off = registerZoomOrigin(g);
    zoomOpening(g, "p-1");
    expect(zoomOriginFor("p-1")).toBe(g);
    expect(zoomOriginFor("p-2")).toBeNull();
    off();
  });

  it("forgets a grid that unmounts, and ignores one that never registered", () => {
    const g = grid();
    const off = registerZoomOrigin(g);
    zoomOpening(g, "p-1");
    off();
    expect(zoomOriginFor("p-1")).toBeNull();
    expect(zoomOriginLive(g)).toBe(false);
    zoomOpening(grid(), "p-1");
    expect(zoomOriginFor("p-1")).toBeNull();
  });

  it("is cleared when that viewer ends, so a later open from elsewhere fades", () => {
    const g = grid();
    const off = registerZoomOrigin(g);
    zoomOpening(g, "p-1");
    endZoom(grid());
    expect(zoomOriginFor("p-1")).toBe(g);
    endZoom(g);
    expect(zoomOriginFor("p-1")).toBeNull();
    off();
  });

  it("the latest grid to open wins", () => {
    const a = grid();
    const b = grid();
    const offA = registerZoomOrigin(a);
    const offB = registerZoomOrigin(b);
    zoomOpening(a, "p-1");
    zoomOpening(b, "p-1");
    expect(zoomOriginFor("p-1")).toBe(b);
    offA();
    offB();
  });
});
