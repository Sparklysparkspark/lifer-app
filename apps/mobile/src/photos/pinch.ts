// Pinch steps for the Gallery grid. During the gesture the grid only scales (no relayout of thousands of tiles)
// while the next grid fades in over it; letting go commits at most one column step, decided by the gesture's
// total scale, so pinching back undoes it.
export const COLUMN_STEPS = [1, 2, 3, 5, 7, 9, 12, 16] as const;
export type Columns = (typeof COLUMN_STEPS)[number];

/** Past this many columns tiles are too small for badges or a touch target of their own. */
export const DENSE_FROM = 12;

/** At this many columns or fewer photos keep their own shape, as Photos shows its biggest sizes. */
export const FIT_UPTO = 2;

/** From this many columns the grid is one seamless run, without month headings. */
export const SEAMLESS_FROM = 16;

/** Scale that moves one full step: the step lands halfway, at about 1.3x out or 0.77x in, inside the range
 *  the grid visibly follows the fingers (up to 1.5x), so a pinch that looks big enough always commits. */
export const STOP_SCALE = 1.3 ** 2;

/** The grid a pinch that began at `start` columns settles on when let go at total `scale` (above 1: pinch out,
 *  fewer columns). At most one step, however far the fingers went. */
export function pinchTarget(start: number, scale: number): Columns {
  const steps = Math.round(Math.log(scale) / Math.log(STOP_SCALE));
  return stepColumns(start, Math.max(-1, Math.min(1, steps)));
}

/** The column count `steps` steps away (positive: fewer columns), kept inside the ladder. A count off the ladder snaps to the nearest. */
export function stepColumns(columns: number, steps: number): Columns {
  const nearest = COLUMN_STEPS.reduce(
    (best, c, i) => (Math.abs(c - columns) < Math.abs(COLUMN_STEPS[best] - columns) ? i : best),
    0,
  );
  return COLUMN_STEPS[Math.max(0, Math.min(COLUMN_STEPS.length - 1, nearest - steps))];
}

/** At most this many thumbnails are decoded ahead: about 260 MB, inside the image cache (boot.ts). */
export const WARM_CAP = 600;

/** The photos the next denser grid would show around those in view (`first` to `last` of `total`), so their
 *  thumbnails are decoded before a pinch lands there. A sparser grid shows only photos already in view. */
export function warmRange(first: number, last: number, columns: number, total: number): [number, number] {
  const shown = last - first + 1;
  const next = stepColumns(columns, -1);
  const want = Math.min(WARM_CAP, Math.ceil(shown * (next / columns) ** 2));
  const extra = Math.max(0, Math.ceil((want - shown) / 2));
  return [Math.max(0, first - extra), Math.min(total - 1, last + extra)];
}

/** The grid's visible scale for the gesture's scale: 1:1 from 0.7 to 1.5, eased beyond. Points of a linear
 *  interpolation, so the native driver draws exactly what bandScale computes. */
export const BAND = { input: [0.25, 0.7, 1.5, 4], output: [0.55, 0.7, 1.5, 1.85] };

/** BAND evaluated in JS, clamped at its ends as the native interpolation is. */
export function bandScale(scale: number): number {
  const { input: i, output: o } = BAND;
  if (scale <= i[0]) return o[0];
  for (let k = 1; k < i.length; k++)
    if (scale <= i[k]) return o[k - 1] + ((scale - i[k - 1]) / (i[k] - i[k - 1])) * (o[k] - o[k - 1]);
  return o[o.length - 1];
}

/** How the next grid fades in over the old one as the fingers spread (`out`, fewer columns) or close (`in`):
 *  mostly there by the scale that commits a step, so letting go only finishes what is already showing. */
export const FADE = {
  out: { inputRange: [1.04, 1.4], outputRange: [0, 1] },
  in: { inputRange: [0.72, 0.96], outputRange: [1, 0] },
} as const;

/** FADE evaluated in JS, clamped as the native interpolation is. */
export function fadeAt(dir: keyof typeof FADE, scale: number): number {
  const [a, b] = FADE[dir].inputRange;
  const t = Math.max(0, Math.min(1, (scale - a) / (b - a)));
  return dir === "out" ? t : 1 - t;
}

export interface Pt {
  x: number;
  y: number;
}

/** Where the grid draws local point `p` when scaled by `scale` about `focus` and then moved by `shift`. */
export const onScreen = (p: Pt, focus: Pt, scale: number, shift: Pt): Pt => ({
  x: shift.x + focus.x + scale * (p.x - focus.x),
  y: shift.y + focus.y + scale * (p.y - focus.y),
});

/** The shift that keeps the drawing unchanged when the scale's centre moves from `from` to `to`, so a pinch
 *  that starts mid settle carries on from what is on screen. */
export const refocus = (shift: Pt, scale: number, from: Pt, to: Pt): Pt => ({
  x: shift.x + (1 - scale) * (from.x - to.x),
  y: shift.y + (1 - scale) * (from.y - to.y),
});

/** The shift that draws the new grid's photo, at rest at local `natural`, exactly at `at` on screen when the grid
 *  is scaled by `scale` about `focus`; springing the shift to 0 and the scale to 1 then settles it with no jump. */
export const handoff = (at: Pt, focus: Pt, scale: number, natural: Pt): Pt => ({
  x: at.x - focus.x - scale * (natural.x - focus.x),
  y: at.y - focus.y - scale * (natural.y - focus.y),
});
