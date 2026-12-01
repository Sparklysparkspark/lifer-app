// The bridge between a photo grid and the viewer it opens, so the photo can grow out of its tile and fly back
// into it. Route params stay { ids, index }; a viewer opened from anywhere else (a species hero) finds no origin
// and fades as before.
import type { Rect } from "./zoomFrame";

/** A tile's window frame and its photo's shape (width / height). */
export type ZoomTile = Rect & { aspect: number };

export interface ZoomOrigin {
  /** The tile's frame now, or null when the photo is not in the grid or out of view. Reflects a reveal just made. */
  frameOf(photoId: string): ZoomTile | null;
  /** Scrolls the grid, without animating, so the photo's tile is in view. */
  reveal(photoId: string): void;
  /** Hides one tile (the photo the viewer shows over it), or none. */
  hide(photoId: string | null): void;
  /** Moves the screen reader to the tile once the viewer has closed. */
  focus?(photoId: string): void;
}

const live = new Set<ZoomOrigin>();
let opening: { origin: ZoomOrigin; photoId: string } | null = null;

/** A mounted grid offers itself; call the returned function on unmount. */
export function registerZoomOrigin(origin: ZoomOrigin): () => void {
  live.add(origin);
  return () => {
    live.delete(origin);
    if (opening?.origin === origin) opening = null;
  };
}

/** The grid says it is opening the viewer on this photo, just before navigating. */
export function zoomOpening(origin: ZoomOrigin, photoId: string): void {
  opening = live.has(origin) ? { origin, photoId } : null;
}

/** The grid a viewer opening on this photo grows out of, or null. Reading does not clear it. */
export function zoomOriginFor(photoId: string): ZoomOrigin | null {
  return opening && opening.photoId === photoId && live.has(opening.origin) ? opening.origin : null;
}

/** Whether the grid is still mounted. */
export const zoomOriginLive = (origin: ZoomOrigin): boolean => live.has(origin);

/** The viewer has gone: a later viewer on the same photo from elsewhere must not fly into this grid. */
export function endZoom(origin: ZoomOrigin): void {
  if (opening?.origin === origin) opening = null;
}

/** Development driver only: the mounted grids, to scroll one for a screenshot. */
export const liveZoomOrigins = (): ZoomOrigin[] => [...live];
