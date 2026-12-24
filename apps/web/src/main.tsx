import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TransitionRouter } from "./components/TransitionRouter";
import { AuthProvider } from "./components/AuthProvider";
import { ThemeProvider } from "./components/ThemeProvider";
import App from "./App";
import LocaleBoundary from "./components/LocaleBoundary";
import CrashBoundary from "./components/CrashBoundary";
import { applyLocalePreference, readCachedLocalePreference } from "./i18n";
import { tauriCurrentWindow, tauriInvoke } from "./lib/tauri";
import { ignore } from "./lib/ignore";
import { handleContextMenu } from "./lib/contextMenu";
import { startLocalApiSession } from "./lib/localApiSession";
import { appBuild } from "./lib/appBuild";
import "./index.css";

// Before the first render, so the build's accent is right on the first frame. Lifer sets none.
if (appBuild() !== "lifer") document.documentElement.setAttribute("data-app", appBuild());

// Inside Tauri, rebuild window.liferSetup from invoke() since no preload script survives the
// window navigating to the API origin. A no-op in a browser tab or the server deployment.
const invoke = tauriInvoke();
if (!window.liferSetup && invoke) {
  window.liferSetup = {
    choose: (config) => invoke("choose_setup", { config }) as ReturnType<NonNullable<Window["liferSetup"]>["choose"]>,
    getConfig: () => invoke("get_config") as ReturnType<NonNullable<Window["liferSetup"]>["getConfig"]>,
    currentNetworkInfo: () =>
      invoke("current_network_info") as ReturnType<NonNullable<Window["liferSetup"]>["currentNetworkInfo"]>,
    testEndpoint: (url) =>
      invoke("test_endpoint", { url }) as ReturnType<NonNullable<Window["liferSetup"]>["testEndpoint"]>,
    testLogin: (url, email, password) =>
      invoke("test_login", { url, email, password }) as ReturnType<NonNullable<Window["liferSetup"]>["testLogin"]>,
    setLocalDataDir: (dataDir) => invoke("set_local_data_dir", { dataDir }) as Promise<void>,
    platform: (window as unknown as { __LIFER_PLATFORM__?: string }).__LIFER_PLATFORM__ ?? "",
    arch: (window as unknown as { __LIFER_ARCH__?: string }).__LIFER_ARCH__,
  };
}

// The frameless mac window's traffic lights float over the top-left. index.css's
// [data-mac-app] header.page-header rule clears space for them.
if (window.liferSetup?.platform === "darwin") {
  document.documentElement.setAttribute("data-mac-app", "");
  // In full screen the traffic lights are gone, so is the space kept for them. Entering or leaving
  // full screen always resizes the window.
  const win = tauriCurrentWindow();
  const syncFullscreen = () =>
    win
      ?.isFullscreen()
      .then((fullscreen) => document.documentElement.toggleAttribute("data-fullscreen", fullscreen))
      .catch(ignore("Couldn't read the fullscreen state"));
  void syncFullscreen();
  void win?.onResized(syncFullscreen).catch(ignore("Couldn't watch the window size"));
}

// A screen's code from before an update is gone from the server: reload once for the new version
// rather than show an error. Not again within a minute, so a real outage can't loop.
window.addEventListener("vite:preloadError", (event) => {
  try {
    const last = Number(sessionStorage.getItem("lifer:staleBundleReload") ?? 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem("lifer:staleBundleReload", String(Date.now()));
  } catch {
    return;
  }
  event.preventDefault();
  window.location.reload();
});

document.addEventListener("contextmenu", handleContextMenu);

// Tauri routes target="_blank" links through the shell plugin's "open", which the capabilities
// deliberately don't grant. Send external links through the permitted opener plugin instead.
if (invoke) {
  document.addEventListener(
    "click",
    (event) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const anchor = (event.target as Element).closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target !== "_blank") return;
      const href = anchor.href;
      if (!href.startsWith("http://") && !href.startsWith("https://")) return;
      event.preventDefault();
      import("@tauri-apps/plugin-opener").then(({ openUrl }) => openUrl(href));
    },
    true,
  );
}

// In the desktop app's local library, sign this window in before the first request (see
// lib/localApiSession.ts). Resolves at once in a browser. The interface language loads alongside
// (at once for English), so the first paint is already in it.
void Promise.allSettled([startLocalApiSession(invoke), applyLocalePreference(readCachedLocalePreference())]).finally(
  () => {
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <ThemeProvider>
          <TransitionRouter>
            <AuthProvider>
              <LocaleBoundary>
                <CrashBoundary reloadOnRetry>
                  <App />
                </CrashBoundary>
              </LocaleBoundary>
            </AuthProvider>
          </TransitionRouter>
        </ThemeProvider>
      </StrictMode>,
    );
  },
);
