import { APP_BUILDS, type AppBuild } from "@lifer/shared";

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
