import { useViewMode } from "./useViewMode";

/** Whether photos carry a mode marker: only in All, which is only offered with two or more modes on. */
export function useModeMarkers(): boolean {
  return useViewMode().view === "all";
}
