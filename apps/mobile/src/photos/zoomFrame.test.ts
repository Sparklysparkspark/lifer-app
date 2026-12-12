import { describe, expect, it } from "vitest";
import { buildGrid } from "./layout";
import { fitRect, morph, panLimit, tileFrame, zoomAfterResize, type ListPlace } from "./zoomFrame";

const photo = (id: string, takenAt: string | null, width: number | null = 100, height: number | null = 100) => ({
  photoId: id,
  takenAt,
  width,
  height,
});
const place = (over: Partial<ListPlace> = {}): ListPlace => ({
  x: 0,
  y: 0,
  height: 10_000,
  scrollY: 0,
  headerHeight: 0,
  ...over,
});
const month = (n: number, m = "2026-05-01") => Array.from({ length: n }, (_, i) => photo(`p${i}`, m));

describe("tileFrame squares", () => {
  for (const columns of [1, 2, 3, 5, 7, 9, 12, 16]) {
    it(`places every tile of a ${columns} column grid on its row and column`, () => {
      const grid = buildGrid(
        month(columns * 2 + 1),
        { width: 393, headingHeight: 40, withHeadings: false },
        { columns },
      );
      const cell = Math.floor(393 / columns);
      for (const index of [0, columns - 1, columns, columns * 2]) {
        expect(tileFrame(grid, index, place())).toEqual({
          x: (index % columns) * cell,
          y: Math.floor(index / columns) * cell,
          width: cell,
          height: cell,
        });
      }
    });
  }

  it("counts month headings above the row", () => {
    const photos = [...month(4, "2026-05-01"), ...month(2, "2026-04-01").map((p, i) => ({ ...p, photoId: `q${i}` }))];
    const grid = buildGrid(photos, { width: 300, headingHeight: 40, withHeadings: true }, { columns: 3 });
    // Rows: heading, [0 1 2], [3], heading, [4 5].
    expect(tileFrame(grid, 3, place())).toEqual({ x: 0, y: 40 + 100, width: 100, height: 100 });
    expect(tileFrame(grid, 5, place())).toEqual({ x: 100, y: 40 + 100 + 100 + 40, width: 100, height: 100 });
  });

  it("adds the list's window position and header and takes off the scroll", () => {
    const grid = buildGrid(month(9), { width: 300, headingHeight: 40, withHeadings: false }, { columns: 3 });
    expect(tileFrame(grid, 4, place({ x: 10, y: 50, headerHeight: 120, scrollY: 80 }))).toEqual({
      x: 10 + 100,
      y: 50 + 120 + 100 - 80,
      width: 100,
      height: 100,
    });
  });

  it("is null for a row wholly scrolled out of view, kept for a partly hidden one", () => {
    const grid = buildGrid(month(30), { width: 300, headingHeight: 40, withHeadings: false }, { columns: 3 });
    const view = place({ y: 100, height: 400, scrollY: 250 });
    // Row 0 spans 0..100 in content, at window -150..-50: above the list's top at 100.
    expect(tileFrame(grid, 0, view)).toBeNull();
    // Row 3 sits at 300..400 in content, window 150..250, half under nothing: in view.
    expect(tileFrame(grid, 9, view)?.y).toBe(150);
    // Row 2 at window 50..150 straddles the list's top edge: still a frame.
    expect(tileFrame(grid, 6, view)?.y).toBe(50);
    // Row 7 at window 550..650 starts past the bottom (100 + 400): null.
    expect(tileFrame(grid, 21, view)).toBeNull();
  });

  it("is null for an index outside the grid", () => {
    const grid = buildGrid(month(3), { width: 300, headingHeight: 40, withHeadings: false }, { columns: 3 });
    expect(tileFrame(grid, 7, place())).toBeNull();
    expect(
      tileFrame(buildGrid([], { width: 300, headingHeight: 40, withHeadings: false }, { columns: 3 }), 0, place()),
    ).toBeNull();
  });
});

describe("tileFrame kept shape", () => {
  it("adds up the widths of the photos before it in its row", () => {
    const photos = [
      photo("a", "2026-05-01", 300, 200),
      photo("b", "2026-05-01", 100, 100),
      photo("c", "2026-05-01", 200, 100),
    ];
    const grid = buildGrid(photos, { width: 450, headingHeight: 40, withHeadings: false }, { aspect: 100 });
    // Ratios 1.5 + 1 + 2 = 4.5, so the row is 100 high and the widths 150, 100, 200.
    expect(tileFrame(grid, 2, place())).toEqual({ x: 250, y: 0, width: 200, height: 100 });
  });
});

describe("tileFrame at 1 and 2 across, photos in their own shape", () => {
  const L = { width: 400, headingHeight: 40, withHeadings: false };
  const photos = [
    photo("a", "2026-05-01", 300, 200),
    photo("b", "2026-05-01", 200, 300),
    photo("c", "2026-05-01", 400, 100),
  ];
  it("one across: each photo the full width at its own height", () => {
    const grid = buildGrid(photos, L, { columns: 1, fit: true });
    expect(tileFrame(grid, 0, place())).toEqual({ x: 0, y: 0, width: 400, height: 267 });
    // Rows round their heights; the second starts below the first's rounded height.
    expect(tileFrame(grid, 1, place())).toMatchObject({ x: 0, y: 267, width: 400, height: 600 });
  });
  it("two across: a pair fills the width, the viewer's photo morphs uncropped", () => {
    const grid = buildGrid(photos, L, { columns: 2, fit: true });
    // 1.5 + 0.667 = 2.167, so the row is 400 / 2.167 = 185 high.
    const a = tileFrame(grid, 0, place())!;
    const b = tileFrame(grid, 1, place())!;
    expect(a.x).toBe(0);
    expect(a.width + b.width).toBeCloseTo(400, 6);
    expect(b.x).toBeCloseTo(a.width, 6);
    expect(a.width / a.height).toBeCloseTo(1.5, 1);
    // The tile has the photo's shape, so the morph's cover scale crops nothing.
    const m = morph(b, fitRect(200 / 300, { width: 400, height: 800 }));
    expect(m.scaleX).toBeCloseTo(m.scaleY, 2);
  });
});

describe("fitRect", () => {
  const screen = { width: 400, height: 800 };
  it("fits a landscape photo to the width and centres it", () => {
    expect(fitRect(2, screen)).toEqual({ x: 0, y: 300, width: 400, height: 200 });
  });
  it("fits a tall photo to the height", () => {
    expect(fitRect(0.25, screen)).toEqual({ x: 100, y: 0, width: 200, height: 800 });
  });
  it("treats a missing or broken aspect as square", () => {
    expect(fitRect(0, screen)).toEqual(fitRect(1, screen));
    expect(fitRect(Number.NaN, screen)).toEqual(fitRect(1, screen));
  });
});

describe("morph", () => {
  it("is the identity at the fit frame", () => {
    const fit = fitRect(1.5, { width: 400, height: 800 });
    expect(morph(fit, fit)).toEqual({ translateX: 0, translateY: 0, scaleX: 1, scaleY: 1, image: 1 });
  });

  it("puts the scaled clip exactly on the tile, the image covering it undistorted", () => {
    const fit = fitRect(2, { width: 400, height: 800 }); // 400 x 200 at (0, 300)
    const tile = { x: 100, y: 50, width: 100, height: 100 };
    const m = morph(tile, fit);
    // The clip's centre lands on the tile's centre and its size on the tile's size.
    expect(fit.x + fit.width / 2 + m.translateX).toBe(150);
    expect(fit.y + fit.height / 2 + m.translateY).toBe(100);
    expect(fit.width * m.scaleX).toBe(100);
    expect(fit.height * m.scaleY).toBe(100);
    // The height rules: 0.5 draws the 400 x 200 fit at 200 x 100, covering the square with its sides cropped.
    expect(m.image).toBe(0.5);
    expect(fit.width * m.image).toBeGreaterThanOrEqual(tile.width);
    expect(fit.height * m.image).toBeGreaterThanOrEqual(tile.height);
    // Counter-scaled inside the clip, the drawn size is image both ways.
    expect(m.scaleX * (m.image / m.scaleX)).toBe(m.scaleY * (m.image / m.scaleY));
  });
});

describe("zoomAfterResize", () => {
  const portrait = { width: 400, height: 800 };
  const landscape = { width: 800, height: 400 };
  it("keeps the same spot centred at the same zoom", () => {
    // A 3:2 photo, 400x267 in portrait, zoomed 2x with its centre in view.
    const was = { scale: 2, x: 200, y: 0, fit: { width: 400, height: 267 }, box: portrait };
    const r = zoomAfterResize(was, { width: 600, height: 400 }, landscape)!;
    expect(r.width).toBe(400);
    expect(r.height).toBe(200);
    expect(r.x + r.width / 2).toBeCloseTo(300);
    // 534 tall zoomed in an 800 window: centred vertically, so the middle of the photo.
    expect(r.y + r.height / 2).toBeCloseTo(200);
  });
  it("leaves an unzoomed photo alone", () => {
    expect(zoomAfterResize({ scale: 1, x: 0, y: 0, fit: portrait, box: portrait }, landscape, landscape)).toBeNull();
  });
});

describe("panLimit", () => {
  const box = { width: 400, height: 800 };
  const fit = { width: 400, height: 300 };
  it("holds a fitted photo still", () => expect(panLimit(1, fit, box)).toEqual({ x: 0, y: 0 }));
  it("pans to the edges once a side outgrows the window, and keeps the other centred", () =>
    expect(panLimit(2, fit, box)).toEqual({ x: 200, y: 0 }));
  it("pans both ways when both sides outgrow it", () => expect(panLimit(4, fit, box)).toEqual({ x: 600, y: 200 }));
});
