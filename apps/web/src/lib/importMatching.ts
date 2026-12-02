// The Import page's matching, for the Activity tray (ImportMatchingTray): how far it got and its
// Pause. Its own small store, so the tray updating never renders the review list.
import { useSyncExternalStore } from "react";

export interface ImportMatching {
  matched: number;
  total: number;
  paused: boolean;
  setPaused: (paused: boolean) => void;
}

let current: ImportMatching | null = null;
const listeners = new Set<() => void>();

/** The page reports its matching, or null when there's none (all matched, or the page is gone). */
export function reportImportMatching(next: ImportMatching | null): void {
  const same =
    current &&
    next &&
    current.matched === next.matched &&
    current.total === next.total &&
    current.paused === next.paused;
  if (same || current === next) return;
  current = next;
  listeners.forEach((l) => l());
}

export function useImportMatching(): ImportMatching | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
