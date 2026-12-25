// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lifer/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@lifer/shared")>();
  return { ...shared, BUILT_MODES: [...shared.BUILT_MODES, "vehicles"] };
});
const get = vi.fn();
const put = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: {
    get: (...a: unknown[]) => get(...a),
    post: vi.fn().mockResolvedValue({}),
    put: (...a: unknown[]) => put(...a),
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
};

beforeEach(() => {
  (window as { __LIFER_APP__?: string }).__LIFER_APP__ = "beaver";
  put.mockReset();
  put.mockImplementation((_p: string, body: object) => Promise.resolve(body));
  resetAccountCaches();
  get.mockImplementation((path: string) =>
    Promise.resolve(
      path === "/settings" ? settings : path.startsWith("/settings/") ? { path: "Vehicles/2025/x", sample: true } : {},
    ),
  );
});
afterEach(() => {
  delete (window as { __LIFER_APP__?: string }).__LIFER_APP__;
});

const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });

async function toVehiclesStep() {
  render(
    <AuthContext.Provider value={auth}>
      <ThemeContext.Provider value={{ theme: "light", preference: "light", setPreference: vi.fn() }}>
        <MemoryRouter initialEntries={["/onboarding"]}>
          <OnboardingPage />
        </MemoryRouter>
      </ThemeContext.Provider>
    </AuthContext.Provider>,
  );
  fireEvent.click(await screen.findByRole("checkbox", { name: new RegExp(i18n.t("library.modes.vehicles")) }));
  fireEvent.click(await button(i18n.t("onboarding.continue")));
  await screen.findByRole("heading", { name: i18n.t("onboarding.vehicles.title") });
}

describe("Beaver first run with Vehicles", () => {
  it("asks the kinds and preset, saves them, and goes on", async () => {
    await toVehiclesStep();
    fireEvent.change(screen.getByRole("combobox", { name: "How you shoot" }), { target: { value: "planeSpotter" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Trains" }));
    fireEvent.click(await button(i18n.t("onboarding.continue")));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/settings/vehicles", {
        vehicleKinds: ["car", "aircraft", "boat"],
        vehiclePreset: "planeSpotter",
      }),
    );
    await screen.findByRole("heading", { name: i18n.t("onboarding.done.title") });
  });

  it("can be skipped with the defaults, and Back returns to the modes", async () => {
    await toVehiclesStep();
    fireEvent.click(await button(i18n.t("onboarding.skip")));
    await screen.findByRole("heading", { name: i18n.t("onboarding.done.title") });
    expect(put).not.toHaveBeenCalledWith("/settings/vehicles", expect.anything());
    fireEvent.click(await button(new RegExp(i18n.t("onboarding.back")) as unknown as string));
    await screen.findByRole("heading", { name: i18n.t("onboarding.vehicles.title") });
    fireEvent.click(await button(new RegExp(i18n.t("onboarding.back")) as unknown as string));
    await screen.findByRole("heading", { name: i18n.t("onboarding.modes.title") });
  });
});
