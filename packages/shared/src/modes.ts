// The kinds of photography the app has modes for. A capture's `domain` is one of these.
export const MODES = ["wildlife", "vehicles", "general", "sports"] as const;
export type Mode = (typeof MODES)[number];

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
