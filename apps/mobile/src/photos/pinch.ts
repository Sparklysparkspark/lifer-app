// Pinch steps for the Gallery grid, as Immich's timeline does them: the grid follows the gesture's total scale from
// where it began, so re-renders mid-pinch cannot add steps and pinching back undoes them.
export const COLUMN_STEPS = [1, 3, 5, 7, 9, 12, 16] as const;
export type Columns = (typeof COLUMN_STEPS)[number];

/** Past this many columns tiles are too small for badges or a touch target of their own. */
export const DENSE_FROM = 12;

/** Scale that moves one full step (a 2x pinch covers 0.65 of a step), so the first step lands at about 1.7x out
 *  or 0.59x in and a typical pinch changes the grid by one. */
export const STOP_SCALE = 2 ** (1 / 0.65);

/** The grid a gesture that began at `start` columns asks for at total `scale` (above 1: pinch out, fewer columns). */
export function pinchTarget(start: number, scale: number): Columns {
  return stepColumns(start, Math.round(Math.log(scale) / Math.log(STOP_SCALE)));
}

/** One gesture: `update` returns the new column count when the target changes, else null. */
export function pinchGate(): { begin(columns: number): void; update(scale: number): Columns | null } {
  let start = 3;
  let last: number = start;
  return {
    begin(columns) {
      start = columns;
      last = columns;
    },
    update(scale) {
      const next = pinchTarget(start, scale);
      if (next === last) return null;
      last = next;
      return next;
    },
  };
}

/** The column count `steps` steps away (positive: fewer columns), kept inside the ladder. A count off the ladder snaps to the nearest. */
export function stepColumns(columns: number, steps: number): Columns {
  const nearest = COLUMN_STEPS.reduce(
    (best, c, i) => (Math.abs(c - columns) < Math.abs(COLUMN_STEPS[best] - columns) ? i : best),
    0,
  );
  return COLUMN_STEPS[Math.max(0, Math.min(COLUMN_STEPS.length - 1, nearest - steps))];
}

/** How much the grid visibly scales mid-pinch: the gesture's scale since the last step, eased past `lo` and `hi`. */
export function liveScale(scale: number, base: number, lo = 0.7, hi = 1.5): number {
  const s = scale / base;
  return s > hi ? hi * (s / hi) ** 0.3 : s < lo ? lo * (s / lo) ** 0.3 : s;
}

/** At a step from `from` to `to` columns the tiles redraw from/to times bigger, so the live scale's base grows by as much and the tiles stay put. */
export const rebase = (base: number, from: number, to: number): number => (base * from) / to;
