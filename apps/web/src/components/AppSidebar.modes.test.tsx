// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

let modes: string[] = ["wildlife"];
vi.mock("../hooks/useModes", () => ({ useModes: () => modes }));
vi.mock("../hooks/useAuth", () => ({ useAuth: () => ({ user: null, logout: vi.fn() }) }));
vi.mock("../hooks/useInatStatus", () => ({ useInatStatus: () => ({ available: true }) }));
vi.mock("../hooks/useReviewCount", () => ({ useReviewCount: () => 3 }));
vi.mock("../hooks/useDeploymentMode", () => ({ useDeploymentMode: () => "desktop" }));
vi.mock("../hooks/useCommandPalette", () => ({ useCommandPalette: () => ({ open: vi.fn() }) }));
vi.mock("../hooks/useToast", () => ({ useToast: () => ({ show: vi.fn() }) }));
vi.mock("./Logo", () => ({ Logo: () => null }));
vi.mock("./StatusTray", () => ({ StatusTrayDock: () => null }));
vi.mock("../lib/plugins", async (orig) => ({
  ...(await orig<object>()),
  usePlugins: () => [],
  useHiddenPlugins: () => [],
}));
vi.mock("../lib/suggestedApps", () => ({ SUGGESTED_APPS: [], offerPath: String, useSuggestedApps: () => [] }));

const { AppSidebar } = await import("./AppSidebar");

afterEach(cleanup);

function links(at = "/") {
  render(
    <MemoryRouter initialEntries={[at]}>
      <AppSidebar />
    </MemoryRouter>,
  );
  return screen.getAllByRole("link").map((a) => a.textContent);
}

it("shows Collection, Review and iNaturalist with Wildlife on", () => {
  modes = ["wildlife"];
  const names = links().join("|");
  expect(names).toMatch(/Collection/);
  expect(names).toMatch(/Review/);
  expect(names).toMatch(/iNaturalist/);
  expect(names).not.toMatch(/Events|Teams/);
});

it("hides Collection, Review and iNaturalist without Wildlife, showing the Library", () => {
  modes = ["general"];
  const names = links().join("|");
  expect(names).not.toMatch(/Collection/);
  expect(names).not.toMatch(/Review/);
  expect(names).not.toMatch(/iNaturalist/);
  expect(names).toMatch(/Library/);
});

it("shows Events and Teams in the Sports view only", () => {
  (window as { __LIFER_APP__?: string }).__LIFER_APP__ = "beaver";
  modes = ["general", "sports"];
  const inSports = links("/sports").join("|");
  expect(inSports).toMatch(/Events/);
  expect(inSports).toMatch(/Teams/);
  cleanup();
  const inAll = links("/gallery").join("|");
  expect(inAll).not.toMatch(/Events/);
  expect(inAll).not.toMatch(/Teams/);
  delete (window as { __LIFER_APP__?: string }).__LIFER_APP__;
});
