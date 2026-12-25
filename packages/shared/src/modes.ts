// The kinds of photography the app has modes for. A capture's `domain` is one of these.
export const MODES = ["wildlife", "vehicles", "general", "sports"] as const;
export type Mode = (typeof MODES)[number];

// The modes this build has pages for; the API accepts these and the settings and first run list them.
// A mode joins here in the commit that adds its page.
export const BUILT_MODES = ["wildlife", "vehicles", "sports", "general"] as const;
export type BuiltMode = (typeof BUILT_MODES)[number];

// The desktop builds made from this code: Lifer (Wildlife) and Beaver (modes the user picks).
export const APP_BUILDS = ["lifer", "beaver"] as const;
export type AppBuild = (typeof APP_BUILDS)[number];

// Lifer's build default; a build with other modes sets its own.
export const INSTALL_DEFAULT_MODES: readonly Mode[] = Object.freeze(["wildlife"] as const);

// Beaver starts with General alone, so nothing loads before its first run asks.
const BEAVER_DEFAULT_MODES: readonly Mode[] = Object.freeze(["general"] as const);

/** The modes a new account starts with in this build. */
export function defaultModesFor(build: AppBuild): readonly Mode[] {
  return build === "beaver" ? BEAVER_DEFAULT_MODES : INSTALL_DEFAULT_MODES;
}

// API paths whose GETs take `?mode=<id>` (or `all`) to narrow what they show to one mode. Matched
// whole segments at a time, so "/gallery" covers "/gallery/months" and not "/gallery-x".
export const VIEW_MODE_PATHS = [
  "/gallery",
  "/albums",
  "/trips",
  "/stats",
  "/trash",
  "/captures",
  "/places/suggested",
  "/saved-spots",
] as const;

/** True when an API path (without `/api` or the query) takes the view's `?mode=`. */
export function isViewModePath(path: string): boolean {
  return VIEW_MODE_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}
