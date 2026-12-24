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
vi.mock("./Logo", () => ({ Logo: () => null }));
vi.mock("./UpdatesBanner", () => ({ default: () => null }));
vi.mock("../lib/plugins", async (orig) => ({
  ...(await orig<object>()),
  usePlugins: () => [],
  useHiddenPlugins: () => [],
}));

const { default: AppNav } = await import("./AppNav");

afterEach(cleanup);

function links() {
  render(
    <MemoryRouter>
      <AppNav />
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
});

it("hides Collection, Review and iNaturalist without Wildlife, showing the Library", () => {
  modes = ["general"];
  const names = links().join("|");
  expect(names).not.toMatch(/Collection/);
  expect(names).not.toMatch(/Review/);
  expect(names).not.toMatch(/iNaturalist/);
  expect(names).toMatch(/Library/);
});
