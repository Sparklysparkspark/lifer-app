// Suggested apps waiting to be installed: the offer page records one when it opens the installer,
// with the licence key the app should get. The desktop shell keeps the list on disk
// (plugin_install.rs, owner-only), so leaving the page or quitting Lifer loses nothing; the
// layout's AppInstallWatcher finishes each one once the app shows up. The key is never logged,
// put in a URL or sent anywhere but the app itself.
import { useSyncExternalStore } from "react";
import type { LicenceResult } from "@lifer/shared";
import { HostRequestError, requestFromPlugin } from "./pluginHost";
import { setStartedPlugin, startPlugin } from "./plugins";
import { tauriInvoke } from "./tauri";

export type Handoffs = Readonly<Record<string, { key: string | null }>>;

let handoffs: Handoffs = {};
const listeners = new Set<() => void>();
function publish(next: Handoffs) {
  handoffs = next;
  listeners.forEach((fn) => fn());
}

const invoke = <T>(cmd: string, args: unknown) => {
  const call = tauriInvoke();
  return call ? (call(cmd, args) as Promise<T>) : Promise.reject(new Error("Not the desktop app"));
};

/** Reads the shell's list; the watcher calls it once at start. */
export const loadHandoffs = () => invoke<Handoffs | null>("plugin_handoffs", {}).then((h) => publish(h ?? {}));

/** Waits for this app's install; with a key, it is handed over once the app is there. Without one,
 *  a key already waiting stays. */
export async function awaitInstall(appId: string, key: string | null) {
  await invoke<void>("plugin_handoff_set", { appId, key });
  publish({ ...handoffs, [appId]: { key: key ?? handoffs[appId]?.key ?? null } });
}

/** Done waiting for this app: forgets it and its key. */
export async function handoffDone(appId: string) {
  const { [appId]: _done, ...rest } = handoffs;
  publish(rest);
  await invoke<void>("plugin_handoff_clear", { appId });
}

export function useHandoffs(): Handoffs {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => handoffs,
  );
}

/** The outcome of handing a key to an app: its own answer, or why Lifer couldn't ask. */
export type ActivateResult = LicenceResult | { ok: false; host: "closed" | "too-old" | "failed" };

/** Opens the app inside Lifer (its frame loads out of sight) and hands it the key. */
export async function activateLicence(appId: string, key: string): Promise<ActivateResult> {
  try {
    setStartedPlugin(appId, await startPlugin(appId));
    return await requestFromPlugin(appId, "licence.activate", { key });
  } catch (err) {
    const code = err instanceof HostRequestError ? err.code : null;
    return { ok: false, host: code === "closed" ? "closed" : code ? "too-old" : "failed" };
  }
}
