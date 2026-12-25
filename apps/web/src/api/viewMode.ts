import { isViewModePath } from "@lifer/shared";

// The mode the view narrows to, set by useViewMode; null (All, Lifer, one mode on) sends none.
let viewMode: string | null = null;
export function setViewModeParam(mode: string | null): void {
  viewMode = mode;
}

/** A GET path as sent: on the view's paths it carries `mode=` unless the view is All. Also keys
 *  the answer caches, so each view keeps its own answers. */
export function withViewMode(path: string): string {
  if (!viewMode || !isViewModePath(path.split("?")[0])) return path;
  return `${path}${path.includes("?") ? "&" : "?"}mode=${viewMode}`;
}
