// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), patch: vi.fn(), delete: vi.fn() },
}));

class NoopObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", NoopObserver);
vi.stubGlobal("IntersectionObserver", NoopObserver);

const { default: VehiclesPage } = await import("./VehiclesPage");
const { ToastContext } = await import("../hooks/useToast");
const { resetSettingsCache } = await import("../hooks/useSettings");

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
const photo = (id: string, group: string, label: string) => ({
  captureId: `c-${id}`,
  photoId: `p-${id}`,
  width: 3,
  height: 2,
  kind: "image",
  durationSeconds: null,
  qualityRating: null,
  takenAt: null,
  tags: [],
  subjects: [],
  event: null,
  groupValue: group,
  groupLabel: label,
});

function serve({
  modes = ["vehicles", "general"],
  preset = "spotter",
  total = 3,
  groups = [
    { value: "car", label: "car", count: 2, photoId: "p-1" },
    { value: "none", label: "", count: 1, photoId: "p-3" },
  ],
}: { modes?: string[]; preset?: string; total?: number; groups?: object[] } = {}) {
  get.mockImplementation((path: string) => {
    if (path === "/settings") return Promise.resolve({ modes, vehicleKinds: ["car"], vehiclePreset: preset });
    if (path.startsWith("/vehicles/groups")) return Promise.resolve({ total, facets: ["Event"], groups });
    if (path.startsWith("/vehicles/photos"))
      return Promise.resolve({
        total,
        items: total
          ? [photo("1", "s-porsche", "Porsche"), photo("2", "s-porsche", "Porsche"), photo("3", "none", "")]
          : [],
      });
    return new Promise(() => {});
  });
}

function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{pathname + search}</p>;
}

function renderPage(url = "/vehicles") {
  return render(
    <ToastContext.Provider value={toast}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/vehicles" element={<VehiclesPage />} />
          <Route path="*" element={null} />
        </Routes>
        <Where />
      </MemoryRouter>
    </ToastContext.Provider>,
  );
}

const paths = () => get.mock.calls.map(([p]) => String(p));

beforeEach(() => {
  vi.clearAllMocks();
  resetSettingsCache();
  localStorage.clear();
});
afterEach(cleanup);

describe("VehiclesPage", () => {
  it("lists the groups with counts and heads the photos by the second axis", async () => {
    serve();
    renderPage();
    // The spotter preset groups by kind, then make.
    expect(await screen.findByRole("link", { name: /Road vehicles\s*2/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /No Kind\s*1/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /All vehicles\s*3/ })).toBeTruthy();
    expect(await screen.findByText("Porsche")).toBeTruthy();
    expect(screen.getByText("No Make")).toBeTruthy();
    expect(paths()).toContain("/vehicles/groups?by=kind");
    expect(paths()).toContain("/vehicles/photos?then=make&limit=500");
  });

  it("starts from the preset: train spotters by model, then fleet number", async () => {
    serve({ preset: "trainSpotter" });
    renderPage();
    await screen.findByRole("link", { name: /All vehicles/ });
    expect(paths()).toContain("/vehicles/groups?by=model");
    expect(paths()).toContain("/vehicles/photos?then=facet%3AFleet+number&limit=500");
  });

  it("asks for one group's photos from the address", async () => {
    serve();
    renderPage("/vehicles?by=facet%3AEvent&then=model&g=Le+Mans");
    await screen.findByText("All vehicles");
    expect(paths()).toContain("/vehicles/photos?then=model&limit=500&by=facet%3AEvent&value=Le+Mans");
  });

  it("remembers a new grouping across relaunch and puts it in the address", async () => {
    serve();
    renderPage();
    await screen.findByRole("link", { name: /All vehicles/ });
    fireEvent.change(screen.getByRole("combobox", { name: "Group by" }), { target: { value: "make" } });
    expect(screen.getByTestId("where").textContent).toContain("by=make");
    cleanup();
    get.mockClear();
    renderPage();
    await screen.findByRole("link", { name: /All vehicles/ });
    expect(paths()).toContain("/vehicles/groups?by=make");
  });

  it("says when no photo has a value on the chosen axis", async () => {
    serve({ groups: [{ value: "none", label: "", count: 3, photoId: "p-1" }] });
    renderPage("/vehicles?by=facet%3ACar&then=make");
    expect(await screen.findByText("No photo has a Car number yet")).toBeTruthy();
  });

  it("offers the library scan when there are no vehicle photos", async () => {
    serve({ total: 0, groups: [] });
    post.mockResolvedValue({ ok: true });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Find vehicle photos" }));
    await vi.waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/review"));
    expect(post).toHaveBeenCalledWith("/vehicles/find");
  });

  it("isn't there while Vehicles is off, and asks for nothing", async () => {
    serve({ modes: ["general"] });
    renderPage();
    await vi.waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/"));
    expect(paths().some((p) => p.startsWith("/vehicles/"))).toBe(false);
  });
});
