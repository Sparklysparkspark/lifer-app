// Where a grid tile sits on screen and how the viewer's photo morphs between it and its full-screen frame.
// Pure math on the grid's own layout (layout.ts), so nothing is measured per tile.
import { rowOfPhoto, type Grid } from "./layout";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the list sits in the window and how far it has scrolled. */
export interface ListPlace {
  /** The list's top left corner in window coordinates. */
  x: number;
  y: number;
  /** Visible height of the list. */
  height: number;
  scrollY: number;
  /** Height of the list header above the first row. */
  headerHeight: number;
}

/** The photo at `index` in window coordinates, or null when it is not in the grid or wholly scrolled out of view. */
export function tileFrame(grid: Grid, index: number, place: ListPlace): Rect | null {
  const row = rowOfPhoto(grid, index);
  const r = grid.rows[row];
  if (!r || r.type !== "photos") return null;
  const k = index - grid.firstIndex[row];
  if (k < 0 || k >= r.widths.length) return null;
  const top = place.y + place.headerHeight + grid.offsets[row] - place.scrollY;
  const height = grid.heights[row];
  if (top + height <= place.y || top >= place.y + place.height) return null;
  let x = place.x;
  for (let i = 0; i < k; i++) x += r.widths[i];
  return { x, y: top, width: r.widths[k], height };
}

/** A photo of `aspect` (width / height) fitted whole inside `box` and centred, as contentFit "contain" draws it. */
export function fitRect(aspect: number, box: { width: number; height: number }): Rect {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  const width = Math.min(box.width, box.height * a);
  const height = width / a;
  return { x: (box.width - width) / 2, y: (box.height - height) / 2, width, height };
}

/**
 * How a clip view laid out at `fit` must be transformed to sit exactly on `tile`: translate, then scale about its
 * centre (RN's default origin). `image` is the photo's own uniform scale there, the tile's "cover" crop; the image
 * inside the clip is counter-scaled by image / scaleX and image / scaleY so it never distorts. At the fit frame
 * every value is the identity (0, 0, 1, 1, 1).
 */
export function morph(tile: Rect, fit: Rect) {
  const scaleX = tile.width / fit.width;
  const scaleY = tile.height / fit.height;
  return {
    translateX: tile.x + tile.width / 2 - (fit.x + fit.width / 2),
    translateY: tile.y + tile.height / 2 - (fit.y + fit.height / 2),
    scaleX,
    scaleY,
    image: Math.max(scaleX, scaleY),
  };
}
