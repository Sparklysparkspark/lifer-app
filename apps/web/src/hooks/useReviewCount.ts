import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { api } from "../api/client";

interface Counts {
  /** Photos Lifer filed by itself and the user hasn't confirmed. */
  suggested: number;
  /** Photos an import couldn't file, waiting in Review for a species. */
  setAside: number;
}

let cached: Counts = { suggested: 0, setAside: 0 };
// Photos Review has decided on that the server may still count: the count drops at once.
let held = 0;
const listeners = new Set<(counts: Counts & { held: number }) => void>();
const shown = (): Counts & { held: number } => ({ ...cached, held });
const emit = () => listeners.forEach((l) => l(shown()));

const read = () =>
  api
    .get("/identifications/suggested/count")
    .then((r) => {
      cached = { suggested: r.count, setAside: r.setAside };
      emit();
    })
    .catch(() => {
      // Keeps the last counts; the next page change tries again.
    });

/** Re-reads the counts now, for after the review queue confirms or refiles photos. Not while
 *  decided photos are held: the server may count some of them, and their release reads it. */
export function refreshReviewCount(): void {
  if (held === 0) void read();
}

/** Takes `count` decided photos off the count until `release`, which re-reads it first so it never
 *  flicks back up. Release once their request has settled, or at once on Undo. */
export function holdReviewCount(count: number): (reread: boolean) => void {
  held += count;
  emit();
  let released = false;
  return (reread) => {
    if (released) return;
    released = true;
    const release = () => {
      held -= count;
      emit();
    };
    if (reread) void read().then(release);
    else release();
  };
}

/** Photos waiting for the user, for the nav's Review item. Re-read on every page change and on
 *  focus, since imports add to them in the background. */
export function useReviewCounts(): Counts & { held: number } {
  const [counts, setCounts] = useState(shown);
  const { pathname } = useLocation();
  useEffect(() => {
    listeners.add(setCounts);
    window.addEventListener("focus", refreshReviewCount);
    return () => {
      listeners.delete(setCounts);
      window.removeEventListener("focus", refreshReviewCount);
    };
  }, []);
  useEffect(refreshReviewCount, [pathname]);
  return counts;
}

/** The nav's Review count: photos to confirm and photos set aside. */
export function useReviewCount(): number {
  const { suggested, setAside, held } = useReviewCounts();
  return Math.max(0, suggested + setAside - held);
}
