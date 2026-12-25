// Stamps a copy of the Lightroom plugin for one build: Info.lua's name and titles and AppName.lua.
// No runtime imports, so the release can run it with plain node and no install.
import type { AppBuild } from "@lifer/shared";

const NAMES: Record<AppBuild, string> = { lifer: "Lifer", beaver: "Beaver" };
const APP_LINE = /^local APP = "([^"]*)"$/m;
const SPECIES_LINE = /^local SPECIES_ONLY = (?:true|false)$/m;
const NAME_LINE = /^return "[^"]*"$/m;

export function stampPlugin(info: string, appNameText: string, build: AppBuild): { info: string; appName: string } {
  if (!APP_LINE.test(info) || !SPECIES_LINE.test(info) || !NAME_LINE.test(appNameText))
    throw new Error("The Lightroom plugin has no stamp lines");
  const name = NAMES[build];
  return {
    info: info
      .replace(APP_LINE, `local APP = "${name}"`)
      .replace(SPECIES_LINE, `local SPECIES_ONLY = ${build === "lifer"}`),
    appName: appNameText.replace(NAME_LINE, `return "${name}"`),
  };
}

/** The name an installed Info.lua was stamped with; a copy from before stamping is Lifer's. */
export function stampedName(info: string): string {
  return APP_LINE.exec(info)?.[1] ?? "Lifer";
}
