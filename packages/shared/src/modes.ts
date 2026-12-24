// The kinds of photography the app has modes for. A capture's `domain` is one of these.
export const MODES = ["wildlife", "vehicles", "general", "sports"] as const;
export type Mode = (typeof MODES)[number];

// Lifer's build default; a build with other modes sets its own.
export const INSTALL_DEFAULT_MODES: readonly Mode[] = Object.freeze(["wildlife"] as const);
