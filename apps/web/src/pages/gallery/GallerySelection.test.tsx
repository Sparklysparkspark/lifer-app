// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastContext, type ToastApi } from "../../hooks/useToast";
import type { Mode } from "@lifer/shared";
import type { GalleryEdits } from "./useGalleryEdits";

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);

let modes = ["wildlife"];
vi.mock("../../hooks/useModes", () => ({ useModes: () => modes }));

const { GallerySelectBar } = await import("./GallerySelection");

const toast: ToastApi = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };

const edits = {
  bulk: {
    tags: [],
    changeTags: vi.fn(),
    reassignSelected: vi.fn(),
    batchReassigning: false,
    rate: vi.fn(),
    setRegion: vi.fn(),
    settingRegion: false,
    download: vi.fn(),
  },
  deleteSelected: vi.fn(),
  hide: vi.fn(),
  tagOptions: [],
  exitSelectMode: vi.fn(),
  addSelectedToTargetAlbum: vi.fn(),
  addingToTargetAlbum: false,
} as unknown as GalleryEdits;

function renderBar(count: number, regionFirst = false, selectedHaveRaw = false, selectedModes?: Set<Mode>) {
  return render(
    <MemoryRouter>
      <ToastContext.Provider value={toast}>
        <GallerySelectBar
          selectedIds={new Set(Array.from({ length: count }, (_, i) => `c${i}`))}
          selectingAll={false}
          targetAlbumId={null}
          edits={edits}
          suggestedRegionIds={[]}
          regionFirst={regionFirst}
          selectedHaveRaw={selectedHaveRaw}
          selectedModes={selectedModes}
        />
      </ToastContext.Provider>
    </MemoryRouter>,
  );
}

// Lays the row out at `rowPx` wide with every button `buttonPx` wide.
function layout(rowPx: number, buttonPx: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(rowPx);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(buttonPx);
}

afterEach(() => vi.restoreAllMocks());

const names = () => screen.getAllByRole("button").map((b) => b.textContent);

describe("GallerySelectBar", () => {
  it("asks for a selection instead of showing disabled actions", () => {
    renderBar(0);
    expect(screen.getByText("Select photos to edit them")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("offers no Correct ID with Wildlife off", () => {
    modes = ["general"];
    layout(5000, 100);
    renderBar(2);
    expect(names()).not.toContain("Correct ID");
    modes = ["wildlife"];
  });

  it("puts the actions that don't fit into More, Delete included", () => {
    layout(350, 100);
    renderBar(2);
    expect(names()).toEqual(["Correct ID", "Add tag", "More"]);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    const items = screen.getAllByRole("menuitem").map((b) => b.textContent);
    expect(items).toEqual([
      "Rate",
      "Set region",
      "Add to album",
      "Download originals",
      "Hide",
      "Add location coordinates",
      "Set appearance",
      "Adjust date and time",
      "Delete selected",
    ]);
    // Deletes at once, without a confirm: Trash and the toast's Undo bring them back.
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete selected" }));
    expect(edits.deleteSelected).toHaveBeenCalledWith();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers deleting the RAW files too only when the selection has some", () => {
    layout(5000, 100);
    renderBar(2, false, true);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete with RAW files" }));
    expect(edits.deleteSelected).toHaveBeenCalledWith(true);
  });

  it("moves a mixed selection to any other mode that's on in one step", () => {
    modes = ["wildlife", "vehicles", "general"];
    const moveMode = vi.fn();
    Object.assign(edits, { moveMode });
    layout(5000, 100);
    renderBar(2, false, false, new Set<Mode>(["wildlife", "general"]));
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    const moves = screen
      .getAllByRole("menuitem")
      .map((b) => b.textContent)
      .filter((l) => l?.startsWith("Move to"));
    expect(moves).toEqual(["Move to Wildlife", "Move to Vehicles", "Move to General"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to Vehicles" }));
    expect(moveMode).toHaveBeenCalledOnce();
    expect(moveMode).toHaveBeenCalledWith(["c0", "c1"], "vehicles");
    modes = ["wildlife"];
  });

  it("keeps Add coordinates, Set appearance and Adjust date and time in More even when the row has room", () => {
    layout(5000, 100);
    renderBar(2);
    expect(names()).not.toContain("Adjust date and time");
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getAllByRole("menuitem").map((b) => b.textContent)).toEqual([
      "Add location coordinates",
      "Set appearance",
      "Adjust date and time",
    ]);
  });

  it("leads with Set region when fixing photos with no region", () => {
    renderBar(1, true);
    expect(names()[0]).toBe("Set region");
  });

  it("opens Correct ID as its own dialog with the species search focused", () => {
    renderBar(1);
    fireEvent.click(screen.getByRole("button", { name: "Correct ID" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByPlaceholderText("Type a species…"));
  });
});
