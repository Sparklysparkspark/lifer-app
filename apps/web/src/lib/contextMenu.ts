// Right-click anywhere an item has a ⋯ menu opens that same menu at the pointer. Cards and rows mark
// themselves with data-context-menu; components/Menu.tsx listens for OPEN_AT on its trigger.
import { isTypingTarget } from "../hooks/useKeyboardShortcuts";
import { isTauri } from "./tauri";

export const OPEN_AT = "lifer:open-menu-at";
export interface Point {
  x: number;
  y: number;
}

const TRIGGER = "[data-menu-trigger]";
const ITEM = "[data-context-menu]";

/** Where a menu asked for by `e` opens. The keyboard's menu key can report no pointer, so it opens
 *  at the item. */
export function menuPoint(e: { clientX: number; clientY: number }, item: Element): Point {
  if (e.clientX || e.clientY) return { x: e.clientX, y: e.clientY };
  const box = item.getBoundingClientRect();
  return { x: box.left + 8, y: box.top + 8 };
}

/** Typing and selected text keep the system's menu, for Copy, Paste and spelling. */
export function keepsSystemMenu(target: EventTarget | null): boolean {
  if (isTypingTarget(target) && (target as HTMLInputElement).type !== "checkbox") return true;
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed && target instanceof Node && selection.containsNode(target, true);
}

/** The menu for what was right-clicked: the selection's on a selected item, else the nearest item's own. */
function triggerFor(target: Element): { trigger: Element; item: Element } | null {
  for (let item = target.closest(ITEM); item; item = item.parentElement?.closest(ITEM) ?? null) {
    const trigger = item.hasAttribute("data-selected")
      ? document.querySelector(`[data-selection-menu] ${TRIGGER}`)
      : [...item.querySelectorAll(TRIGGER)].find((el) => el.closest(ITEM) === item);
    if (trigger) return { trigger, item };
  }
  return null;
}

export function handleContextMenu(e: MouseEvent): void {
  if (e.defaultPrevented || !(e.target instanceof Element) || keepsSystemMenu(e.target)) return;
  const found = e.target.closest("[data-menu-layer]") ? null : triggerFor(e.target);
  // With no menu of ours, the desktop app shows none (the web view's is Reload and Inspect); a
  // browser keeps its own.
  if (found || isTauri()) e.preventDefault();
  if (found) found.trigger.dispatchEvent(new CustomEvent<Point>(OPEN_AT, { detail: menuPoint(e, found.item) }));
}
