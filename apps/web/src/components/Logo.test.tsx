// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../hooks/useTheme", () => ({ useTheme: () => ({ theme: "light" }) }));
vi.mock("../lib/plugins", () => ({ useDarkChrome: () => false }));

const build = vi.hoisted(() => ({ value: "lifer" }));
vi.mock("../lib/appBuild", () => ({
  appBuild: () => build.value,
  appName: () => (build.value === "beaver" ? "Beaver" : "Lifer"),
}));

import { Logo } from "./Logo";

afterEach(() => {
  cleanup();
  build.value = "lifer";
});

describe("Logo", () => {
  it("shows Lifer's wordmark in Lifer", () => {
    render(<Logo />);
    expect(screen.getByRole("img", { name: "Lifer" }).getAttribute("src")).toBe("/branding/wordmark.png");
  });

  it("names Beaver, never Lifer, in Beaver", () => {
    build.value = "beaver";
    render(<Logo />);
    expect(screen.getByLabelText("Beaver").textContent).toBe("Beaver");
    expect(screen.queryByAltText("Lifer")).toBeNull();
  });
});
