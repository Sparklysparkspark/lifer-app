// A single finger down and up in place, quickly: a tap, not the start of a pinch, drag or swipe.
export interface TouchStart {
  x: number;
  y: number;
  at: number;
}

const SLOP = 10;
const MAX_MS = 300;

export const isTap = (start: TouchStart, end: TouchStart): boolean =>
  Math.abs(end.x - start.x) <= SLOP && Math.abs(end.y - start.y) <= SLOP && end.at - start.at <= MAX_MS;
