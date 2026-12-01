import { describe, expect, it } from "vitest";
import { buildGrid } from "./layout";
import { pinchLayer } from "./pinchLayer";
import { tileFrame } from "./zoomFrame";

const photos = Array.from({ length: 600 }, (_, i) => ({
  photoId: `p${i}`,
  takenAt: "2026-05-01",
  width: 300,
  height: 200,
}));
const L = { width: 390, headingHeight: 40, withHeadings: false };
const view = { width: 390, height: 800 };
const place = { x: 0, y: 0, height: 800, scrollY: 1000, headerHeight: 0 };

describe("pinchLayer", () => {
  it("puts the photo under the fingers exactly on its old tile, the next grid drawn at the old tile's size", () => {
    const old = buildGrid(photos, L, { columns: 5 });
    const next = buildGrid(photos, L, { columns: 3 });
    const index = 77;
    const at = tileFrame(old, index, place)!;
    const layer = pinchLayer(next, index, at, view, 1, 160)!;
    expect(layer.f).toBeCloseTo(78 / 130, 6);
    const row = layer.rows.find((r) => r.type === "photos" && r.tiles.some((t) => t.id === "p77"))!;
    if (row.type !== "photos") throw new Error("photos row");
    const tile = row.tiles.find((t) => t.id === "p77")!;
    expect(row.x + tile.x).toBeCloseTo(at.x, 6);
    expect(row.y).toBeCloseTo(at.y, 6);
    expect(tile.width).toBeCloseTo(at.width, 6);
    expect(row.height).toBeCloseTo(at.height, 6);
    // Neighbours follow the next grid: 3 a row.
    expect(row.tiles).toHaveLength(3);
  });

  it("covers the view and no more than the cap, nearest rows first", () => {
    const old = buildGrid(photos, L, { columns: 3 });
    const next = buildGrid(photos, L, { columns: 5 });
    const at = tileFrame(old, 40, place)!;
    const layer = pinchLayer(next, 40, at, view, 1.4, 1000)!;
    const ys = layer.rows.map((r) => r.y);
    expect(Math.min(...ys)).toBeLessThanOrEqual(-0.2 * 800);
    expect(Math.max(...layer.rows.map((r) => r.y + r.height))).toBeGreaterThanOrEqual(1.2 * 800);
    const capped = pinchLayer(next, 40, at, view, 1.4, 20)!;
    const count = capped.rows.reduce((n, r) => n + (r.type === "photos" ? r.tiles.length : 0), 0);
    expect(count).toBeLessThanOrEqual(25);
    expect(capped.rows[0].type === "photos" && capped.rows[0].tiles.some((t) => t.id === "p40")).toBe(true);
  });

  it("is null for a photo the next grid does not have", () => {
    const next = buildGrid(photos.slice(0, 10), L, { columns: 3 });
    expect(pinchLayer(next, 50, { x: 0, y: 0, width: 78, height: 78 }, view, 1, 160)).toBeNull();
  });
});
