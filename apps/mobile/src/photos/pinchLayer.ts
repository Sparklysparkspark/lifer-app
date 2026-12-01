// The next grid's tiles around the pinch, drawn over the old grid while the fingers move: only the rows near the
// photo under the fingers, laid out by the next grid's own math and placed so that photo sits on itself.
import { rowOfPhoto, type Grid } from "./layout";
import type { Rect } from "./zoomFrame";

export type LayerRow =
  | { type: "heading"; key: string; monthKey: string; x: number; y: number; width: number; height: number }
  | {
      type: "photos";
      key: string;
      x: number;
      y: number;
      width: number;
      height: number;
      tiles: { id: string; x: number; width: number }[];
    };

export interface PinchLayer {
  rows: LayerRow[];
  /** Size of the anchor photo's old tile over its new one: the layer is the next grid drawn at this scale. */
  f: number;
}

/**
 * The rows of `next` (laid out `width` wide) around photo `index`, in the old grid's local coordinates, so that
 * photo's tile lands on `at`, its old tile. Rows reach `reach` viewport heights around the view (more for a
 * pinch in, which shrinks the layer) and stop at `cap` tiles, nearest rows first.
 */
export function pinchLayer(
  next: Grid,
  index: number,
  at: Rect,
  view: { width: number; height: number },
  reach: number,
  cap: number,
): PinchLayer | null {
  const anchor = rowOfPhoto(next, index);
  const r = next.rows[anchor];
  if (!r || r.type !== "photos") return null;
  const k = index - next.firstIndex[anchor];
  if (k >= r.widths.length) return null;
  let left = 0;
  for (let i = 0; i < k; i++) left += r.widths[i];
  const wn = r.widths[k];
  const hn = next.heights[anchor];
  const f = Math.sqrt((at.width * at.height) / (wn * hn));
  // Local point of the next grid's (x, y), where its anchor tile's centre maps onto the old tile's centre.
  const ox = at.x + at.width / 2 - f * (left + wn / 2);
  const oy = at.y + at.height / 2 - f * (next.offsets[anchor] + hn / 2);
  const top = (view.height * (1 - reach)) / 2;
  const bottom = (view.height * (1 + reach)) / 2;

  const place = (row: number): LayerRow | null => {
    const g = next.rows[row];
    const y = oy + f * next.offsets[row];
    const height = f * next.heights[row];
    if (y + height < top || y > bottom) return null;
    const box = { key: g.key, x: ox, y, width: f * view.width, height };
    if (g.type === "heading") return { ...box, type: "heading", monthKey: g.monthKey };
    let x = 0;
    const tiles = g.ids.map((id, i) => {
      const t = { id, x: f * x, width: f * g.widths[i] };
      x += g.widths[i];
      return t;
    });
    return { ...box, type: "photos", tiles };
  };

  const rows: LayerRow[] = [];
  let count = 0;
  let up = anchor;
  let down = anchor + 1;
  let upOpen = true;
  let downOpen = true;
  // Nearest rows first, alternating up and down, until both sides leave the reach or the cap is met.
  while ((upOpen || downOpen) && count < cap) {
    for (const side of ["up", "down"] as const) {
      const open = side === "up" ? upOpen : downOpen;
      const row = side === "up" ? up : down;
      if (!open || count >= cap) continue;
      const placed = row >= 0 && row < next.rows.length ? place(row) : null;
      if (!placed) {
        if (side === "up") upOpen = false;
        else downOpen = false;
        continue;
      }
      rows.push(placed);
      if (placed.type === "photos") count += placed.tiles.length;
      if (side === "up") up--;
      else down++;
    }
  }
  return { rows, f };
}
