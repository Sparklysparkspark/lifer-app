import { describe, expect, it } from "vitest";
import { gridItems, gridLayout } from "./gridData";
import { buildGrid } from "./layout";

const t = (k: string) => k;
const photo = (id: string, takenAt: string, width = 300, height = 200, kind?: string) => ({
  photoId: id,
  takenAt,
  width,
  height,
  kind,
});
const photos = [
  photo("a", "2026-05-02", 300, 200, "video"),
  photo("b", "2026-05-01"),
  photo("c", "2026-05-01", 200, 300),
  photo("d", "2026-05-01"),
  photo("e", "2026-04-09"),
];
const L = { width: 300, headingHeight: 40, withHeadings: true };

describe("gridItems", () => {
  const { items, monthIndex } = gridItems(photos, t, { "2026-04": "Skagit" }, "file:///c/thumb");
  it("lists the photos once, with labels and video flags, and each month in the order it appears", () => {
    expect(items.ids).toEqual(["a", "b", "c", "d", "e"]);
    expect(items.video).toEqual([true, false, false, false, false]);
    expect(items.labels[0]).toContain("2026");
    expect([...monthIndex]).toEqual([
      ["2026-05", 0],
      ["2026-04", 1],
    ]);
    expect(items.places).toEqual(["", "Skagit"]);
    expect(items.thumbDir).toBe("file:///c/thumb");
  });
});

describe("gridLayout", () => {
  const { monthIndex } = gridItems(photos, t, undefined, "");
  it("sends squares as one cell size and a few numbers a row", () => {
    const grid = buildGrid(photos, L, { columns: 3 });
    const l = gridLayout(grid, 3, 300, monthIndex);
    expect(l.cell).toBe(100);
    expect(l.widths).toEqual([]);
    expect(l.kind).toEqual([1, 0, 0, 1, 0]);
    expect(l.count).toEqual([0, 3, 1, 0, 1]);
    expect(l.first).toEqual([0, 0, 3, 4, 4]);
    expect(l.month).toEqual([0, -1, -1, 1, -1]);
    expect(l.height).toEqual(grid.heights);
  });
  it("sends each photo's width when photos keep their shape", () => {
    const grid = buildGrid(photos, L, { columns: 2, fit: true });
    const l = gridLayout(grid, 2, 300, monthIndex);
    expect(l.cell).toBe(0);
    expect(l.widths).toHaveLength(photos.length);
    // Each full row fills the width.
    expect(l.widths[0] + l.widths[1]).toBeCloseTo(300, 6);
  });
  it("a grid without headings has none to send", () => {
    const grid = buildGrid(photos, { ...L, withHeadings: false }, { columns: 16 });
    expect(gridLayout(grid, 16, 300, monthIndex).kind.every((k) => k === 0)).toBe(true);
  });
});
