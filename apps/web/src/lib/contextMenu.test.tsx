// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../i18n";
import { useDropdownMenu } from "../hooks/useDropdownMenu";
import Menu, { MenuItems, MenuPanel } from "../components/Menu";
import { SelectionBar } from "../components/SelectionActionRow";
import { handleContextMenu } from "./contextMenu";

const env = vi.hoisted(() => ({ tauri: false }));
vi.mock("./tauri", () => ({ isTauri: () => env.tauri, tauriInvoke: () => null }));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);

beforeAll(() => document.addEventListener("contextmenu", handleContextMenu));
afterAll(() => document.removeEventListener("contextmenu", handleContextMenu));
afterEach(() => {
  cleanup();
  env.tauri = false;
});

function Card({ name, selected }: { name: string; selected?: boolean }) {
  const menu = useDropdownMenu();
  return (
    <div data-context-menu data-selected={selected || undefined}>
      <p>{name}</p>
      <Menu open={!!menu.openKey} onToggle={() => menu.setOpenKey(menu.openKey ? null : true)} menuRef={menu.ref}>
        <MenuPanel>
          <MenuItems items={[{ label: `Rename ${name}`, onSelect: () => {} }]} />
        </MenuPanel>
      </Menu>
    </div>
  );
}

/** Right-clicks and says whether the system's own menu was held back. */
function rightClick(el: Element): boolean {
  const event = createEvent.contextMenu(el, { clientX: 30, clientY: 40 });
  fireEvent(el, event);
  return event.defaultPrevented;
}
const items = () => screen.queryAllByRole("menuitem").map((i) => i.textContent);

describe("right-click", () => {
  it("opens the item's own ⋯ menu, and moves to the next item right-clicked", () => {
    render(
      <>
        <Card name="Heron" />
        <Card name="Osprey" />
      </>,
    );
    expect(rightClick(screen.getByText("Heron"))).toBe(true);
    expect(items()).toEqual(["Rename Heron"]);
    rightClick(screen.getByText("Osprey"));
    expect(items()).toEqual(["Rename Osprey"]);
  });

  it("acts on the selection on a selected item, and on the item alone outside it", () => {
    const actions = [
      { key: "delete", label: "Delete", variant: "danger" as const, onClick: () => {} },
      { key: "tag", label: "Tag", onClick: () => {} },
    ];
    render(
      <>
        <SelectionBar count={2} emptyText="" actions={actions} />
        <Card name="Heron" selected />
        <Card name="Osprey" />
      </>,
    );
    rightClick(screen.getByText("Heron"));
    expect(items()).toEqual(["Tag", "Delete"]);
    rightClick(screen.getByText("Osprey"));
    expect(items()).toEqual(["Rename Osprey"]);
  });

  it("leaves typing to the system's menu, and elsewhere shows none in the desktop app only", () => {
    render(
      <div>
        <input aria-label="Search" />
        <p>Background</p>
      </div>,
    );
    expect(rightClick(screen.getByText("Background"))).toBe(false);
    env.tauri = true;
    expect(rightClick(screen.getByText("Background"))).toBe(true);
    expect(rightClick(screen.getByLabelText("Search"))).toBe(false);
  });
});
