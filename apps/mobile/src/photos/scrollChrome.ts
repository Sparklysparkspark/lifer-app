/** Scrolled this far against the current direction before the title over a grid hides or returns. */
const THRESHOLD = 24;

/**
 * Shows or hides the title over a photo grid as Photos does: away while scrolling down, back as soon as
 * the scroll turns up, always there at the top. Called per scroll event; changes state only on a flip.
 */
export function scrollChrome() {
  let shown = true;
  // The furthest point reached in the current direction; a flip needs THRESHOLD back from it.
  let from = 0;
  return {
    /** The new state when it flips, else null. */
    update(y: number): boolean | null {
      if (shown ? y < from : y > from) from = y;
      const flip = y <= 8 ? !shown : shown ? y - from > THRESHOLD : from - y > THRESHOLD;
      if (!flip) return null;
      shown = !shown;
      from = y;
      return shown;
    },
  };
}
