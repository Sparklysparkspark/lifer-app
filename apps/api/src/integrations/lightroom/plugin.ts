// Installs the bundled plugin into Lightroom Classic's Modules folder, which Lightroom loads
// plug-ins from at startup, stamped with this build's name. Mac and Windows only: Lightroom Classic
// has no Linux version.
import { existsSync } from "node:fs";
import { access, constants, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WEB_DIST_DIR } from "@lifer/core/config.js";
import { appBuild, appName } from "../../lib/appBuild.js";
import { stampPlugin, stampedName } from "./stamp.js";

const PLUGIN = "lifer.lrplugin";

/** Lightroom's own settings folder ("Adobe/Lightroom"); LIFER_LIGHTROOM_SUPPORT_DIR stands in for tests. */
function supportDir(): string | null {
  if (process.env.LIFER_LIGHTROOM_SUPPORT_DIR) return process.env.LIFER_LIGHTROOM_SUPPORT_DIR;
  if (process.platform === "darwin")
    return path.join(os.homedir(), "Library", "Application Support", "Adobe", "Lightroom");
  if (process.platform === "win32" && process.env.APPDATA) return path.join(process.env.APPDATA, "Adobe", "Lightroom");
  return null;
}

const APP_DIRS: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ["/Applications/Adobe Lightroom Classic"],
  win32: [path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Adobe", "Adobe Lightroom Classic")],
};

/** The plugin as bundled beside the web app (desktop), or in the repo (dev). */
function bundled(): string | null {
  const candidates = [
    process.env.LIFER_LIGHTROOM_PLUGIN_DIR,
    path.join(path.dirname(WEB_DIST_DIR), "lightroom", PLUGIN),
    // The repo's copy in dev, where WEB_DIST_DIR is <repo>/apps/web/dist.
    path.resolve(WEB_DIST_DIR, "../../..", "integrations/lightroom-classic", PLUGIN),
  ];
  return candidates.find((c): c is string => !!c && existsSync(path.join(c, "Info.lua"))) ?? null;
}

/** Info.lua's VERSION as one comparable number, or null when unreadable. */
async function versionAt(dir: string): Promise<number | null> {
  try {
    const m = /VERSION\s*=\s*\{\s*major\s*=\s*(\d+),\s*minor\s*=\s*(\d+),\s*revision\s*=\s*(\d+)/.exec(
      await readFile(path.join(dir, "Info.lua"), "utf8"),
    );
    return m ? Number(m[1]) * 1e6 + Number(m[2]) * 1e3 + Number(m[3]) : null;
  } catch {
    return null;
  }
}

export interface PluginState {
  /** False on Linux, without Lightroom, or with no plugin bundled: nothing to offer. */
  available: boolean;
  installed: "none" | "older" | "current";
  folder: string | null;
}

export async function pluginState(): Promise<PluginState> {
  const support = supportDir();
  const source = bundled();
  const lightroom = !!support && (existsSync(support) || (APP_DIRS[process.platform] ?? []).some((d) => existsSync(d)));
  if (!support || !source || !lightroom) return { available: false, installed: "none", folder: null };
  const folder = path.join(support, "Modules");
  const have = await versionAt(path.join(folder, PLUGIN));
  const ours = await versionAt(source);
  // A copy stamped for the other build is out of date too, so Settings offers Update.
  const otherBuild =
    have !== null && stampedName(await readFile(path.join(folder, PLUGIN, "Info.lua"), "utf8")) !== appName();
  const installed = have === null ? "none" : (ours !== null && have < ours) || otherBuild ? "older" : "current";
  return { available: true, installed, folder };
}

export class PluginFolderError extends Error {}

/** Copies the plugin in, replacing an older copy. Throws PluginFolderError, naming the folder, when
 *  it can't be written (a Modules folder owned by another account is a known case). */
export async function installPlugin(): Promise<void> {
  const state = await pluginState();
  const source = bundled();
  if (!state.available || !state.folder || !source) throw new PluginFolderError("Lightroom Classic isn't installed");
  const dest = path.join(state.folder, PLUGIN);
  try {
    await mkdir(state.folder, { recursive: true });
    await access(state.folder, constants.W_OK);
    await rm(dest, { recursive: true, force: true });
    await cp(source, dest, { recursive: true, filter: (s) => path.basename(s) !== "tests" });
    // Only the copy is stamped, never the bundled source.
    const info = path.join(dest, "Info.lua");
    const name = path.join(dest, "AppName.lua");
    const stamped = stampPlugin(await readFile(info, "utf8"), await readFile(name, "utf8"), appBuild());
    await writeFile(info, stamped.info);
    await writeFile(name, stamped.appName);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM" || code === "EROFS")
      throw new PluginFolderError(
        `${appName()} can't write to ${state.folder}. Its owner may be another account: give your account access to it, then try again.`,
      );
    throw err;
  }
}
