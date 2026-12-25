// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

let modes: string[] = ["wildlife", "general"];
vi.mock("./useModes", () => ({ useModes: () => modes }));
vi.mock("./useAuth", () => ({ useAuth: () => ({ user: null, logout: vi.fn() }) }));
vi.mock("./useInatStatus", () => ({ useInatStatus: () => ({ available: true }) }));
vi.mock("./useReviewCount", () => ({ useReviewCount: () => 3 }));
vi.mock("./useDeploymentMode", () => ({ useDeploymentMode: () => "desktop" }));
vi.mock("./useCommandPalette", () => ({ useCommandPalette: () => ({ open: vi.fn() }) }));
vi.mock("./useToast", () => ({ useToast: () => ({ show: vi.fn() }) }));
vi.mock("../components/Logo", () => ({ Logo: () => null }));
vi.mock("../components/StatusTray", () => ({ StatusTrayDock: () => null }));
vi.mock("../lib/plugins", async (orig) => ({
  ...(await orig<object>()),
  usePlugins: () => [],
  useHiddenPlugins: () => [],
}));
vi.mock("../lib/suggestedApps", () => ({ SUGGESTED_APPS: [], offerPath: String, useSuggestedApps: () => [] }));

const { AppSidebar } = await import("../components/AppSidebar");
const { default: SegmentedControl } = await import("../components/SegmentedControl");
const { useRememberViewMode } = await import("./useViewMode");
const { api } = await import("../api/client");
const { VIEWS } = await import("../modes/registry");

const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
beforeAll(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});
afterAll(() => vi.unstubAllGlobals());
afterEach(() => {
  cleanup();
  delete (window as { __LIFER_APP__?: string }).__LIFER_APP__;
  fetchMock.mockClear();
});

function Layout() {
  useRememberViewMode();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <AppSidebar />
      <p data-testid="where">{pathname}</p>
      <button onClick={() => navigate(-1)}>go back</button>
    </>
  );
}

// Starts on a second entry: the first entry's key is shared by every MemoryRouter.
function open(path = "/gallery", build = "beaver") {
  (window as { __LIFER_APP__?: string }).__LIFER_APP__ = build;
  render(
    <MemoryRouter initialEntries={["/start", path]} initialIndex={1}>
      <Routes>
        <Route path="*" element={<Layout />} />
      </Routes>
    </MemoryRouter>,
  );
}

const switcher = () => screen.queryByRole("group", { name: "View" });
const pick = (name: string) => fireEvent.click(within(switcher()!).getByRole("button", { name }));
const links = () =>
  within(screen.getByRole("navigation"))
    .getAllByRole("link")
    .map((a) => a.textContent);
async function galleryUrl() {
  await api.get("/gallery");
  return String((fetchMock.mock.calls.at(-1) as unknown[])[0]);
}

describe("the mode switcher", () => {
  it("narrows the sidebar, the accent and the gallery request to the chosen view", async () => {
    modes = ["wildlife", "general"];
    open();
    pick("All");
    expect(links().join("|")).toMatch(/Library/);
    expect(links().join("|")).not.toMatch(/Collection/);
    expect(document.documentElement.hasAttribute("data-mode")).toBe(false);
    expect(await galleryUrl()).toBe("/api/gallery");

    pick("Wildlife");
    expect(links().join("|")).toMatch(/Collection.*Gallery/);
    expect(document.documentElement.getAttribute("data-mode")).toBe("wildlife");
    expect(await galleryUrl()).toBe("/api/gallery?mode=wildlife");

    pick("General");
    expect(links().join("|")).not.toMatch(/Collection|iNaturalist|Review/);
    expect(document.documentElement.getAttribute("data-mode")).toBe("general");
    expect(await galleryUrl()).toBe("/api/gallery?mode=general");
  });

  it("restores the page and the view on Back", () => {
    modes = ["wildlife", "general"];
    open();
    pick("All");
    pick("General");
    expect(screen.getByTestId("where").textContent).toBe("/gallery");
    fireEvent.click(screen.getByText("go back"));
    expect(screen.getByTestId("where").textContent).toBe("/gallery");
    expect(within(switcher()!).getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("lands in All when the shown mode is switched off", () => {
    VIEWS.sports = { ...VIEWS.general!, symbol: "sports", label: "library.modes.sports" };
    modes = ["wildlife", "general", "sports"];
    open();
    pick("General");
    expect(document.documentElement.getAttribute("data-mode")).toBe("general");
    cleanup();
    modes = ["wildlife", "sports"];
    open();
    expect(within(switcher()!).getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.hasAttribute("data-mode")).toBe(false);
    delete VIEWS.sports;
  });

  it("switches to Wildlife when a species page opens from All", () => {
    modes = ["wildlife", "general"];
    open();
    pick("All");
    cleanup();
    open("/species/42");
    expect(document.documentElement.getAttribute("data-mode")).toBe("wildlife");
    expect(within(switcher()!).getByRole("button", { name: "Wildlife" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("leaves Lifer as it is: no switcher, no mode parameter, no data-mode", async () => {
    modes = ["wildlife", "general"];
    open("/gallery", "lifer");
    expect(switcher()).toBeNull();
    expect(links().join("|")).toMatch(/Collection/);
    expect(document.documentElement.hasAttribute("data-mode")).toBe(false);
    expect(await galleryUrl()).toBe("/api/gallery");
  });

  it("shows no switcher and sends no parameter with one mode on", async () => {
    modes = ["general"];
    open();
    expect(switcher()).toBeNull();
    expect(document.documentElement.getAttribute("data-mode")).toBe("general");
    expect(await galleryUrl()).toBe("/api/gallery");
  });
});

describe("a collapsing SegmentedControl", () => {
  it("shows only symbols, each named by its tooltip, when the labels don't fit", () => {
    vi.useFakeTimers();
    const width = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(600);
    const client = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(208);
    const long = "A forty character name for a future mode";
    const labels = ["All", "Wildlife", "Vehicles", "Sports", long];
    render(
      <SegmentedControl
        label="View"
        value="All"
        onChange={() => {}}
        collapse
        options={labels.map((l) => ({ value: l, label: l, icon: <svg /> }))}
      />,
    );
    const buttons = within(screen.getByRole("group", { name: "View" })).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(labels);
    expect(buttons.every((b) => b.textContent === "")).toBe(true);
    fireEvent.pointerEnter(buttons[4], { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole("tooltip").textContent).toContain(long);
    width.mockRestore();
    client.mockRestore();
    vi.useRealTimers();
  });
});
