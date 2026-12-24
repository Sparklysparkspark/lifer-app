// Which desktop build this API serves. The Beaver shell sets LIFER_APP_BUILD; everything else
// (Lifer, the Docker image) is Lifer with zero config.
import { APP_BUILDS, type AppBuild } from "@lifer/shared";
import { log } from "@lifer/core/lib/log.js";

let build: AppBuild | null = null;

export function appBuild(): AppBuild {
  if (build) return build;
  const value = process.env.LIFER_APP_BUILD?.trim().toLowerCase();
  if (value && !APP_BUILDS.includes(value as AppBuild))
    log.warn(`[app-build] unknown LIFER_APP_BUILD "${value}", running as Lifer`);
  build = value && APP_BUILDS.includes(value as AppBuild) ? (value as AppBuild) : "lifer";
  return build;
}

/** The product name in messages people read. */
export function appName(): string {
  return appBuild() === "beaver" ? "Beaver" : "Lifer";
}
