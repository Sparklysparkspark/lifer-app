import { isViewModePath } from "@lifer/shared";

// The mode the view narrows to, set by useViewMode; null (All, Lifer, one mode on) sends none.
let viewMode: string | null = null;
let modesOn: readonly string[] = [];
export function setViewModeParam(mode: string | null, modes: readonly string[] = []): void {
  viewMode = mode;
  modesOn = modes;
}

/** The view as a facet label wants it: vehicles when that is the view or the only mode on. */
export function labelView(): string {
  return viewMode ?? (modesOn.length === 1 ? modesOn[0]! : "all");
}

/** The mode an import asks for a photo with no species: the view's own outside Wildlife, else
 *  General; none with Vehicles on, so the API reads the photo and picks Vehicles or General. */
export function importDomain(): string | null {
  if (viewMode && viewMode !== "wildlife") return viewMode;
  return modesOn.includes("vehicles") ? null : "general";
}

/** A GET path as sent: on the view's paths it carries `mode=` unless the view is All. Also keys
 *  the answer caches, so each view keeps its own answers. */
export function withViewMode(path: string): string {
  if (!viewMode || !isViewModePath(path.split("?")[0])) return path;
  return `${path}${path.includes("?") ? "&" : "?"}mode=${viewMode}`;
}
