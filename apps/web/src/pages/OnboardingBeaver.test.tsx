// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const put = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: {
    get: (...a: unknown[]) => get(...a),
    post: vi.fn().mockResolvedValue({}),
    put: (...a: unknown[]) => put(...a),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

const { default: OnboardingPage } = await import("./OnboardingPage");
const { resetAccountCaches } = await import("../lib/resource");
const { default: i18n } = await import("../i18n");
const { AuthContext } = await import("../hooks/useAuth");
const { ThemeContext } = await import("../hooks/useTheme");

const auth = { user: { id: "u1", email: "a@b.c" }, loading: false, login: vi.fn(), register: vi.fn(), logout: vi.fn() };
const settings = {
  deploymentMode: "server",
  libraryRoots: [],
  speciesNamingStyles: [],
  modes: ["general"],
  modesChosen: false,
  filingRules: {
    edit: {
      layout: ["group", "species"],
      topFolder: null,
      subfolder: true,
      volumeIds: [],
      multiDrive: "fill",
      keepFreeGb: 20,
      folder: null,
    },
  },
};

beforeEach(() => {
  (window as { __LIFER_APP__?: string }).__LIFER_APP__ = "beaver";
  get.mockReset();
  put.mockReset();
  put.mockImplementation((_path: string, body: { modes: string[] }) => Promise.resolve({ modes: body.modes }));
  resetAccountCaches();
  get.mockImplementation((path: string) =>
    path === "/settings"
      ? Promise.resolve(settings)
      : path.startsWith("/settings/")
        ? Promise.resolve({ path: "General/2025/2025-06-01", sample: true })
        : Promise.resolve({}),
  );
});
afterEach(() => {
  delete (window as { __LIFER_APP__?: string }).__LIFER_APP__;
});

function renderPage() {
  return render(
    <AuthContext.Provider value={auth}>
      <ThemeContext.Provider value={{ theme: "light", preference: "light", setPreference: vi.fn() }}>
        <MemoryRouter initialEntries={["/onboarding"]}>
          <OnboardingPage />
        </MemoryRouter>
      </ThemeContext.Provider>
    </AuthContext.Provider>,
  );
}

const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });

describe("Beaver first run", () => {
  it("asks first, needs a tick, and a General-only answer never asks for the pack index or regions", async () => {
    renderPage();
    await screen.findByRole("heading", { name: i18n.t("onboarding.modes.title") });
    const next = await button(i18n.t("onboarding.continue"));
    expect(next.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(i18n.t("library.modes.general")) }));
    expect(next.disabled).toBe(false);
    fireEvent.click(next);
    await waitFor(() => expect(put).toHaveBeenCalledWith("/settings/modes", { modes: ["general"] }));
    await screen.findByRole("heading", { name: i18n.t("onboarding.done.title") });
    fireEvent.click(await button(i18n.t("onboarding.continue")));
    await screen.findByRole("heading", { name: i18n.t("onboarding.filing.title") });
    const paths = get.mock.calls.map((c) => String(c[0]));
    expect(paths.some((p) => p.startsWith("/offline-packs") || p.startsWith("/regions"))).toBe(false);
  });

  it("offers Sports and saves it with nothing else to set up", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("checkbox", { name: new RegExp(i18n.t("library.modes.sports")) }));
    fireEvent.click(await button(i18n.t("onboarding.continue")));
    await waitFor(() => expect(put).toHaveBeenCalledWith("/settings/modes", { modes: ["sports"] }));
    await screen.findByRole("heading", { name: i18n.t("onboarding.done.title") });
  });

  it("Back returns to the step before", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("checkbox", { name: new RegExp(i18n.t("library.modes.general")) }));
    fireEvent.click(await button(i18n.t("onboarding.continue")));
    await screen.findByRole("heading", { name: i18n.t("onboarding.done.title") });
    fireEvent.click(await button(new RegExp(i18n.t("onboarding.back")) as unknown as string));
    await screen.findByRole("heading", { name: i18n.t("onboarding.modes.title") });
  });

  it("with Wildlife ticked, goes on to the regions step", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("checkbox", { name: new RegExp(i18n.t("library.modes.wildlife")) }));
    fireEvent.click(await button(i18n.t("onboarding.continue")));
    await screen.findByRole("heading", { name: i18n.t("onboarding.regions.title") });
    expect(put).toHaveBeenCalledWith("/settings/modes", { modes: ["wildlife"] });
  });

  it("after a bring-over from Lifer, opens with Wildlife ticked and goes straight to the library", async () => {
    const invoke = vi.fn(async (cmd: string) => (cmd === "bring_over_status" ? { phase: "done" } : null));
    Object.assign(window, { __TAURI__: { core: { invoke } } });
    get.mockImplementation((path: string) =>
      path === "/settings" ? Promise.resolve({ ...settings, modes: ["wildlife"] }) : Promise.resolve({}),
    );
    try {
      renderPage();
      await screen.findByText(i18n.t("onboarding.modes.broughtOver"));
      const wildlife = screen.getByRole<HTMLInputElement>("checkbox", {
        name: new RegExp(i18n.t("library.modes.wildlife")),
      });
      expect(wildlife.checked).toBe(true);
      fireEvent.click(await button(i18n.t("onboarding.continue")));
      await waitFor(() => expect(put).toHaveBeenCalledWith("/settings/modes", { modes: ["wildlife"] }));
      expect(screen.queryByRole("heading", { name: i18n.t("onboarding.regions.title") })).toBeNull();
    } finally {
      delete (window as { __TAURI__?: unknown }).__TAURI__;
    }
  });
});
