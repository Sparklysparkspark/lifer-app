// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);
const get = vi.fn();
const post = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));
let modes: string[] = ["general", "vehicles"];
vi.mock("../../hooks/useModes", () => ({ useModes: () => modes }));

const { default: VehicleCandidates } = await import("./VehicleCandidates");
const { ToastContext } = await import("../../hooks/useToast");
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };

const photo = (n: number) => ({
  captureId: `00000000-0000-4000-8000-00000000000${n}`,
  photoId: null,
  width: 3,
  height: 2,
  kind: "image",
  takenAt: null,
  vehicleKind: "car",
});
const found = (over: object = {}) => ({
  scan: { running: false, processed: 0, total: 0, scannedAt: "2026-12-24", error: null },
  total: 2,
  items: [photo(1), photo(2)],
  setAside: { total: 0, ids: [] },
  ...over,
});

const renderIt = () =>
  render(
    <ToastContext.Provider value={toast}>
      <MemoryRouter>
        <VehicleCandidates />
      </MemoryRouter>
    </ToastContext.Provider>,
  );

describe("VehicleCandidates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    modes = ["general", "vehicles"];
    get.mockResolvedValue(found());
    post.mockResolvedValue({ moved: 2, undoToken: null, background: false });
  });

  it("moves nothing until Move, then every ticked photo at once", async () => {
    renderIt();
    const review = await screen.findByRole("button", { name: "Review" });
    // Inline in a sentence: the link colour (4.5:1 in both themes) and an underline, not muted text.
    expect(review.className).toContain("text-link!");
    fireEvent.click(review);
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Move 2 photos to Vehicles" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/captures/move-mode", {
        captureIds: [photo(1).captureId, photo(2).captureId],
        mode: "vehicles",
      }),
    );
  });

  it("offers the scan when none has run, and isn't there with Vehicles off", async () => {
    get.mockResolvedValue(found({ total: 0, items: [], scan: { ...found().scan, scannedAt: null } }));
    const { unmount } = renderIt();
    const look = await screen.findByRole("button", { name: "Look" });
    expect(look.className).toContain("text-link!");
    fireEvent.click(look);
    await waitFor(() => expect(post).toHaveBeenCalledWith("/vehicles/find"));
    unmount();
    modes = ["general"];
    get.mockClear();
    renderIt();
    expect(screen.queryByText("Possibly vehicles")).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });
});
