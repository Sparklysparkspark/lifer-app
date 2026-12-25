import type { Mode } from "@lifer/shared";
import { useCallback, useEffect, useLayoutEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { setViewModeParam } from "../api/viewMode";
import { appBuild } from "../lib/appBuild";
import { createStore } from "../lib/resource";
import { ownerOf, VIEW_ORDER, VIEWS, type View } from "../modes/registry";
import { useModes } from "./useModes";

const STORAGE_KEY = "lifer:viewMode";

function readStored(): View {
  try {
    return (localStorage.getItem(STORAGE_KEY) as View | null) ?? "all";
  } catch {
    return "all";
  }
}

// The last view chosen, kept across relaunch.
const chosen = createStore<View>(readStored());
function choose(view: View): void {
  chosen.set(view);
  try {
    localStorage.setItem(STORAGE_KEY, view);
  } catch {
    // Forgotten next launch; harmless.
  }
}

// The view each history entry was shown in, so Back restores the view with the page.
const byEntry = new Map<string, View>();

export interface ViewMode {
  /** What is shown. With one mode on (and always in Lifer) that mode, or Wildlife when it's on. */
  view: View;
  /** Two or more modes on in Beaver: the switcher shows. */
  switching: boolean;
  /** The switcher's choices, in order. */
  views: View[];
  setView: (view: View) => void;
}

/** The view: All or one mode. Opening a page a mode owns shows that mode, a history entry keeps the
 *  view it was shown in, and a mode switched off falls back to All. */
export function useViewMode(): ViewMode {
  const modes = useModes();
  const location = useLocation();
  const navigate = useNavigate();
  const last = chosen.use();
  const switching = appBuild() === "beaver" && modes.length > 1;
  const isOn = (v: View | undefined): v is View => v === "all" || (!!v && modes.includes(v) && !!VIEWS[v]);
  const candidates = [ownerOf(location.pathname), byEntry.get(location.key), last];
  const view: View = switching
    ? (candidates.find(isOn) ?? "all")
    : modes.includes("wildlife")
      ? "wildlife"
      : ((modes[0] as Mode | undefined) ?? "wildlife");
  // Set while rendering, so the page's first requests already carry it.
  setViewModeParam(switching && view !== "all" ? view : null, modes);

  const setView = useCallback(
    (next: View) => {
      if (next === view) return;
      choose(next);
      const owner = ownerOf(location.pathname);
      // A core page stays and narrows; a page of another mode gives way to the new view's home.
      if (owner && owner !== next) navigate(VIEWS[next]?.home ?? "/");
      else
        navigate(
          { pathname: location.pathname, search: location.search, hash: location.hash },
          { state: location.state },
        );
      window.scrollTo(0, 0);
    },
    [view, location, navigate],
  );

  return { view, switching, views: switching ? VIEW_ORDER.filter(isOn) : [], setView };
}

/** Records the shown view against its history entry and as the last choice, and in Beaver sets
 *  data-mode on <html> for the view's accent (theme.css). Called once, by the layout. */
export function useRememberViewMode(): View {
  const { key } = useLocation();
  const { view, switching } = useViewMode();
  useLayoutEffect(() => {
    if (appBuild() !== "beaver") return;
    const root = document.documentElement;
    if (view === "all") root.removeAttribute("data-mode");
    else root.setAttribute("data-mode", view);
    return () => root.removeAttribute("data-mode");
  }, [view]);
  useEffect(() => {
    if (!switching) return;
    byEntry.set(key, view);
    if (chosen.get() !== view) choose(view);
  }, [key, view, switching]);
  return view;
}
