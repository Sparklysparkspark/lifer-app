// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
const get = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));
vi.mock("../../hooks/useReviewCount", () => ({ refreshReviewCount: vi.fn() }));
let modes = ["wildlife"];
vi.mock("../../hooks/useModes", () => ({ useModes: () => modes }));

const { default: SetAsideRow, OPEN_LEFT_OUT } = await import("./SetAsideReview");
const { ToastContext } = await import("../../hooks/useToast");
const toast = { show: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() };

const squirrels = [
  { id: "sp-a", scientificName: "Tamiasciurus hudsonicus", commonName: "American Red Squirrel" },
  { id: "sp-b", scientificName: "Sciurus vulgaris", commonName: "Eurasian Red Squirrel" },
  { id: "sp-c", scientificName: "Tamiasciurus fremonti", commonName: "Southwestern Red Squirrel" },
];
const file = (id: string, path: string) => ({
  id,
  path,
  contentHash: `hash-${id}`,
  status: "ambiguous" as const,
  looksLike: null as string | null,
  keywords: ["Red Squirrel", "Canada"],
  matchedTags: ["Red Squirrel"],
  candidates: squirrels,
  suggestion: null,
});

describe("Photos set aside", () => {
  beforeEach(() => get.mockReset());

  it("is one row with the count, and Review opens the Review page", async () => {
    get.mockResolvedValue({
      total: 1234,
      files: [file("1", "/a/one.jpg")],
      leftOut: { notWildlife: 0, maybeWildlife: 0 },
    });
    render(
      <MemoryRouter initialEntries={["/settings/library"]}>
        <ToastContext.Provider value={toast}>
          <Routes>
            <Route path="/settings/library" element={<SetAsideRow reloadKey={1} />} />
            <Route path="/review" element={<p>review page</p>} />
          </Routes>
        </ToastContext.Provider>
      </MemoryRouter>,
    );
    expect(await screen.findByText(/1,234 photos Lifer couldn't file on its own/)).toBeTruthy();
    expect(screen.queryByText("one.jpg")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText("review page")).toBeTruthy();
  });
});

describe("Photos without wildlife", () => {
  beforeEach(() => {
    post.mockReset();
    get.mockReset();
  });

  it("keeps them out of the review count, opens a group from a summary link, and imports one anyway", async () => {
    const leftOut = { notWildlife: 3214, maybeWildlife: 12 };
    const landscape = { ...file("9", "/trip/IMG_9.jpg"), status: "not_wildlife" as const, looksLike: "a landscape" };
    get.mockImplementation(async (url: string) =>
      url.includes("kind=notWildlife")
        ? { total: 3214, files: [landscape], leftOut }
        : { total: 0, files: [], leftOut },
    );
    post.mockResolvedValue({ queued: 1 });
    render(
      <MemoryRouter initialEntries={[{ pathname: "/settings/library", state: { [OPEN_LEFT_OUT]: "notWildlife" } }]}>
        <ToastContext.Provider value={toast}>
          <SetAsideRow reloadKey={1} />
        </ToastContext.Provider>
      </MemoryRouter>,
    );
    expect(await screen.findByText("3,226 photos a folder import skipped. Import any of them anyway.")).toBeTruthy();
    expect(screen.queryByText("Photos set aside")).toBeNull();
    expect(screen.getByRole("button", { name: "Maybe wildlife (12)" }).getAttribute("aria-expanded")).toBe("false");
    expect(await screen.findByText("Looks like a landscape")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Import anyway" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/library/set-aside/import-anyway", { ids: ["9"] }));
    fireEvent.click(screen.getByRole("button", { name: "Import all 3,214" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/library/set-aside/import-anyway", { kind: "notWildlife" }));
  });

  it("offers an Undo that takes the whole import back", async () => {
    const leftOut = { notWildlife: 2, maybeWildlife: 0 };
    const landscape = { ...file("9", "/trip/IMG_9.jpg"), status: "not_wildlife" as const };
    get.mockResolvedValue({ total: 2, files: [landscape], leftOut });
    post.mockImplementation(async (url: string) =>
      url.endsWith("/undo") ? { restored: 2, trashed: 1 } : { queued: 2, batchId: "b1" },
    );
    toast.show.mockReset();
    render(
      <MemoryRouter initialEntries={[{ pathname: "/settings/library", state: { [OPEN_LEFT_OUT]: "notWildlife" } }]}>
        <ToastContext.Provider value={toast}>
          <SetAsideRow reloadKey={1} />
        </ToastContext.Provider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Import all 2" }));
    await waitFor(() => expect(toast.show).toHaveBeenCalled());
    const [message, options] = toast.show.mock.calls[0] as [string, { actions: { label: string; onClick(): void }[] }];
    expect(message).toBe("2 photos sent to import");
    expect(options.actions[0].label).toBe("Undo");
    options.actions[0].onClick();
    await waitFor(() => expect(post).toHaveBeenCalledWith("/library/set-aside/import-anyway/b1/undo"));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("2 photos skipped again"));
  });

  it("acts on the list on screen, not a filter whose answer hasn't come back yet", async () => {
    const leftOut = { notWildlife: 4000, maybeWildlife: 0 };
    const heron = { ...file("h", "/trip/heron.jpg"), status: "not_wildlife" as const };
    let hold = false;
    let releaseAll: () => void = () => {};
    get.mockImplementation((url: string) =>
      url.includes("q=heron")
        ? Promise.resolve({ total: 1, files: [heron], leftOut })
        : hold && url.includes("kind=notWildlife")
          ? new Promise((resolve) => (releaseAll = () => resolve({ total: 4000, files: [heron], leftOut })))
          : Promise.resolve({ total: 4000, files: [heron], leftOut }),
    );
    post.mockResolvedValue({ queued: 1, batchId: null });
    render(
      <MemoryRouter initialEntries={[{ pathname: "/settings/library", state: { [OPEN_LEFT_OUT]: "notWildlife" } }]}>
        <ToastContext.Provider value={toast}>
          <SetAsideRow reloadKey={1} />
        </ToastContext.Provider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole("button", { name: "Import all 4,000" })).toBeTruthy();
    const box = screen.getByLabelText("Filter by folder or file name");
    fireEvent.change(box, { target: { value: "heron" } });
    expect(await screen.findByRole("button", { name: "Import 1 shown" })).toBeTruthy();
    // Cleared, but the unfiltered answer hasn't landed: the button still means the one shown.
    hold = true;
    const asked = get.mock.calls.length;
    fireEvent.change(box, { target: { value: "" } });
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(asked));
    fireEvent.click(screen.getByRole("button", { name: "Import 1 shown" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/library/set-aside/import-anyway", { ids: ["h"] }));
    releaseAll();
    expect(await screen.findByRole("button", { name: "Import all 4,000" })).toBeTruthy();
  });

  it("adds one or the whole group as General photos with General on, and offers neither without it", async () => {
    const leftOut = { notWildlife: 3, maybeWildlife: 0 };
    const landscape = { ...file("9", "/trip/IMG_9.jpg"), status: "not_wildlife" as const };
    get.mockImplementation(async (url: string) =>
      url.startsWith("/library/set-aside/add-as-general/status")
        ? { running: false, added: 1 }
        : { total: 3, files: [landscape], leftOut },
    );
    post.mockResolvedValue({ batchId: "g1" });
    const view = (
      <MemoryRouter initialEntries={[{ pathname: "/settings/library", state: { [OPEN_LEFT_OUT]: "notWildlife" } }]}>
        <ToastContext.Provider value={toast}>
          <SetAsideRow reloadKey={1} />
        </ToastContext.Provider>
      </MemoryRouter>
    );
    const { unmount } = render(view);
    await screen.findByRole("button", { name: "Import anyway" });
    expect(screen.queryByRole("button", { name: /as General photos/ })).toBeNull();
    unmount();

    modes = ["wildlife", "general"];
    render(view);
    fireEvent.click(await screen.findByRole("button", { name: "Add as General photos" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/library/set-aside/add-as-general", { ids: ["9"] }));
    fireEvent.click(await screen.findByRole("button", { name: "Add all 3 as General photos" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/library/set-aside/add-as-general", { kind: "notWildlife" }),
    );
    modes = ["wildlife"];
  });

  it("offers Vehicles beside General for each mode that's on, and sends its mode", async () => {
    const leftOut = { notWildlife: 1, maybeWildlife: 0 };
    const kart = { ...file("7", "/Archive A/Trackday/IMG_7.jpg"), status: "not_wildlife" as const };
    get.mockImplementation(async (url: string) =>
      url.startsWith("/library/set-aside/add-as-general/status")
        ? { running: false, added: 1 }
        : { total: 1, files: [kart], leftOut },
    );
    post.mockResolvedValue({ batchId: "v1" });
    modes = ["wildlife", "general", "vehicles"];
    render(
      <MemoryRouter initialEntries={[{ pathname: "/settings/library", state: { [OPEN_LEFT_OUT]: "notWildlife" } }]}>
        <ToastContext.Provider value={toast}>
          <SetAsideRow reloadKey={1} />
        </ToastContext.Provider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole("button", { name: "Add 1 as a General photo" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Add 1 as a Vehicle photo" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/library/set-aside/add-as-general", { kind: "notWildlife", mode: "vehicles" }),
    );
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith("1 photo added as Vehicle photos", expect.anything()));
    fireEvent.click(await screen.findByRole("button", { name: "Add as Vehicle photos" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/library/set-aside/add-as-general", { ids: ["7"], mode: "vehicles" }),
    );
    modes = ["wildlife"];
  });
});
