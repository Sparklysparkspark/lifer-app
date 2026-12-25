// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: vi.fn(), patch: vi.fn() },
}));
vi.mock("../hooks/useReviewCount", () => ({
  refreshReviewCount: vi.fn(),
  holdReviewCount: () => () => {},
  useReviewCounts: () => ({ suggested: 0, setAside: 0 }),
}));
vi.mock("../components/Lightbox", () => ({ useLightbox: () => ({ open: vi.fn(), node: null }) }));
let modes: string[] = ["general"];
vi.mock("../hooks/useModes", () => ({ useModes: () => modes }));

const { default: ReviewPage } = await import("./ReviewPage");
const { ToastContext } = await import("../hooks/useToast");
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };

describe("ReviewPage with Wildlife off", () => {
  beforeEach(() => {
    get.mockReset();
    get.mockResolvedValue({
      total: 0,
      files: [],
      leftOut: { notWildlife: 0, maybeWildlife: 0 },
      ignored: 0,
      ignoredFolders: 0,
    });
  });

  it("asks for no species suggestions and shows no sightings", async () => {
    modes = ["general"];
    render(
      <ToastContext.Provider value={toast}>
        <MemoryRouter>
          <ReviewPage />
        </MemoryRouter>
      </ToastContext.Provider>,
    );
    await screen.findByText("Review identifications");
    const paths = get.mock.calls.map((c) => String(c[0]));
    // Named as the nav names it, and no pointer to Ignored buttons that aren't there.
    expect(await screen.findByRole("button", { name: "Go to Library" })).toBeTruthy();
    expect(screen.queryByText(/buttons above/)).toBeNull();
    expect(paths.some((p) => p.includes("/identifications/suggested") || p.includes("suggestions"))).toBe(false);
  });
});

describe("ReviewPage with only Possibly vehicles to show", () => {
  it("shows no empty bar and no empty state while it has candidates", async () => {
    modes = ["general", "vehicles"];
    get.mockImplementation(async (path: unknown) =>
      String(path).includes("/vehicles/find")
        ? {
            scan: { running: false, processed: 0, total: 0, scannedAt: "2026-12-24", error: null },
            total: 3,
            items: [],
            setAside: { total: 0, ids: [] },
          }
        : { total: 0, files: [], leftOut: { notWildlife: 0, maybeWildlife: 0 }, ignored: 0, ignoredFolders: 0 },
    );
    const { container } = render(
      <ToastContext.Provider value={toast}>
        <MemoryRouter>
          <ReviewPage />
        </MemoryRouter>
      </ToastContext.Provider>,
    );
    await screen.findByText(/3 photos/);
    expect(screen.queryByText("Nothing to review")).toBeNull();
    expect(container.querySelector("header")).toBeNull();
  });
});
