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
const listeners = new Set<(counts: Counts) => void>();

/** Re-reads the counts now, for after the review queue confirms or refiles photos. */
export function refreshReviewCount(): void {
  api
    .get("/identifications/suggested/count")
    .then((r) => {
      cached = { suggested: r.count, setAside: r.setAside };
      listeners.forEach((l) => l(cached));
    })
    .catch(() => {
      // Keeps the last counts; the next page change tries again.
    });
}

/** Photos waiting for the user, for the nav's Review item. Re-read on every page change and on
 *  focus, since imports add to them in the background. */
export function useReviewCounts(): Counts {
  const [counts, setCounts] = useState(cached);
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
  const { suggested, setAside } = useReviewCounts();
  return suggested + setAside;
}
