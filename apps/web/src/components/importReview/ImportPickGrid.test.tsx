// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastContext, type ToastApi } from "../../hooks/useToast";
import type { PickItem } from "../../lib/pickSession";
import ImportPickGrid from "./ImportPickGrid";

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn(() => new Promise(() => {})) } };
});

const toast: ToastApi = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };

// Width 0: the grid wraps its tiles unmeasured, all of them mounted.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

afterEach(cleanup);

const item = (name: string): PickItem => ({
  key: name,
  shown: { name, path: `/card/${name}`, file: null, mtimeMs: 1, fingerprint: null },
  raw: null,
});

function show(onSelectionChange = vi.fn()) {
  render(
    <MemoryRouter>
      <ToastContext.Provider value={toast}>
        <ImportPickGrid
          items={["A.jpg", "B.jpg", "C.jpg"].map(item)}
          initialSelected={new Set()}
          onSelectionChange={onSelectionChange}
          onMatch={() => {}}
          onClear={() => {}}
        />
      </ToastContext.Provider>
    </MemoryRouter>,
  );
  return onSelectionChange;
}

const viewer = () => screen.getByRole("dialog", { name: "Photo viewer" });
const key = (k: string) => fireEvent.keyDown(document.activeElement ?? window, { key: k });
const lastSelection = (fn: ReturnType<typeof vi.fn>) => [...(fn.mock.calls.at(-1)![0] as Set<string>)].sort();

describe("the pick grid's full-size review", () => {
  it("picks and skips with P, X and U, moving on after each, as the grid's own selection", () => {
    const changed = show();
    fireEvent.click(screen.getByRole("button", { name: "Review full size" }));
    expect(within(viewer()).getByText("A.jpg")).toBeTruthy();
    // The folder's file comes from the local API's large preview, never read into the page.
    const srcs = [...viewer().querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(srcs.length).toBeGreaterThan(0);
    for (const src of srcs) expect(src).toMatch(/^\/api\/uploads\/source-folders\/thumb\?/);

    key("p");
    expect(lastSelection(changed)).toEqual(["A.jpg"]);
    expect(within(viewer()).getByText("B.jpg")).toBeTruthy();
    expect(within(viewer()).getByText("1 picked")).toBeTruthy();

    key("x");
    expect(lastSelection(changed)).toEqual(["A.jpg"]);
    expect(within(viewer()).getByText("C.jpg")).toBeTruthy();

    fireEvent.click(within(viewer()).getByRole("button", { name: "Pick" }));
    expect(lastSelection(changed)).toEqual(["A.jpg", "C.jpg"]);
    // The last photo stays on screen, now shown as picked; U takes it back.
    expect(within(viewer()).getByRole("button", { name: "Picked" }).getAttribute("aria-pressed")).toBe("true");
    key("u");
    expect(lastSelection(changed)).toEqual(["A.jpg"]);
    expect(within(viewer()).getByText("C.jpg")).toBeTruthy();
  });

  it("opens with Space on a tile and closes with Space again, never ticking the tile", () => {
    const changed = show();
    const tile = screen.getAllByTestId("photo-tile")[1]!.querySelector("button")!;
    tile.focus();
    fireEvent.keyDown(tile, { key: " " });
    expect(within(viewer()).getByText("B.jpg")).toBeTruthy();
    expect(lastSelection(changed)).toEqual([]);
    key(" ");
    expect(screen.queryByRole("dialog", { name: "Photo viewer" })).toBeNull();
  });

  it("opens and closes with Shift+Space too, as Quick Look allows", () => {
    const changed = show();
    const tile = screen.getAllByTestId("photo-tile")[2]!.querySelector("button")!;
    tile.focus();
    fireEvent.keyDown(tile, { key: " ", shiftKey: true });
    expect(within(viewer()).getByText("C.jpg")).toBeTruthy();
    expect(lastSelection(changed)).toEqual([]);
    fireEvent.keyDown(document.activeElement ?? window, { key: " ", shiftKey: true });
    expect(screen.queryByRole("dialog", { name: "Photo viewer" })).toBeNull();
  });

  it("opens a tile from its magnifier", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "View C.jpg full size" }));
    expect(within(viewer()).getByText("C.jpg")).toBeTruthy();
  });
});
