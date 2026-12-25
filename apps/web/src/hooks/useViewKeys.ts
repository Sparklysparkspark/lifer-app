import { useKeyboardShortcuts } from "./useKeyboardShortcuts";
import { useViewMode } from "./useViewMode";
import type { KeyAction } from "../lib/keymap";
import { VIEW_ORDER, type View } from "../modes/registry";

const VIEW_ACTIONS = ["viewAll", "viewMode1", "viewMode2", "viewMode3", "viewMode4"] as const satisfies KeyAction[];

/** The key action for a view: its place in the switcher's fixed order, so it never shifts. */
export const viewAction = (view: View): (typeof VIEW_ACTIONS)[number] | undefined =>
  VIEW_ACTIONS[VIEW_ORDER.indexOf(view)];

/** Mod+Alt+0 to 4 switch the view. Live only while the switcher shows, so Lifer never reacts. */
export function useViewKeys(): void {
  const { views, setView } = useViewMode();
  const handlers: Partial<Record<KeyAction, (e: KeyboardEvent) => void>> = {};
  for (const view of views) {
    handlers[viewAction(view)!] = (e) => {
      e.preventDefault();
      setView(view);
    };
  }
  useKeyboardShortcuts(handlers);
}
