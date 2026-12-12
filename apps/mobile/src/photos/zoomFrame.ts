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

/** What a zoomed photo shows: the zoom scale and scroll offset, over a photo fitted to `fit` in a `box` window. */
export interface ZoomView {
  scale: number;
  x: number;
  y: number;
  fit: { width: number; height: number };
  box: { width: number; height: number };
}

/**
 * After a rotation, the rect (in the new fitted photo's unzoomed points) to zoom to so the same spot stays centred
 * at the same zoom. Null when the photo was not zoomed in.
 */
export function zoomAfterResize(
  was: ZoomView,
  fit: { width: number; height: number },
  box: { width: number; height: number },
): Rect | null {
  if (was.scale <= 1.01) return null;
  // An axis where the zoomed photo still fits the window is centred on it, whatever its offset says.
  const centre = (offset: number, content: number, box: number) =>
    content <= box ? 0.5 : Math.min(1, Math.max(0, (offset + box / 2) / content));
  const cx = centre(was.x, was.fit.width * was.scale, was.box.width);
  const cy = centre(was.y, was.fit.height * was.scale, was.box.height);
  const width = box.width / was.scale;
  const height = box.height / was.scale;
  return { x: cx * fit.width - width / 2, y: cy * fit.height - height / 2, width, height };
}

/**
 * How far a photo fitted to `fit` and zoomed by `scale` about the centre of `box` may move each way, so its edges
 * stop at the window's as iPhone's zoom view does; 0 on an axis where it still fits and stays centred.
 */
export function panLimit(
  scale: number,
  fit: { width: number; height: number },
  box: { width: number; height: number },
) {
  return { x: Math.max(0, (fit.width * scale - box.width) / 2), y: Math.max(0, (fit.height * scale - box.height) / 2) };
}
