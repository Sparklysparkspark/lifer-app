import { APP_BUILDS, type AppBuild, type Mode } from "@lifer/shared";

// Which desktop build this is. The Beaver shell sets window.__LIFER_APP__; a browser tab, the
// server deployment and the Lifer shell set nothing and are Lifer.
export function appBuild(): AppBuild {
  const value = typeof window === "undefined" ? undefined : (window as { __LIFER_APP__?: string }).__LIFER_APP__;
  return APP_BUILDS.includes(value as AppBuild) ? (value as AppBuild) : "lifer";
}

/** The product name shown to people. */
export function appName(): string {
  return appBuild() === "beaver" ? "Beaver" : "Lifer";
}

/** Whether Publish is offered: the Settings > Modes rule, and the Publish routes 404 where it is
 *  false. Never in Lifer with Wildlife only. */
export function publishVisible(mode: "desktop" | "server" | null, modes: readonly Mode[]): boolean {
  return appBuild() === "beaver" || (mode === "server" && modes.some((m) => m !== "wildlife"));
}
