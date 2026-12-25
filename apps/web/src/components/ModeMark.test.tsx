// @vitest-environment jsdom
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

let modes: string[] = ["wildlife", "general"];
vi.mock("../hooks/useModes", () => ({ useModes: () => modes }));

const { default: PhotoTile } = await import("./PhotoTile");
const { useModeMarkers } = await import("../hooks/useModeMarkers");

afterEach(() => {
  cleanup();
  delete (window as { __LIFER_APP__?: string }).__LIFER_APP__;
  modes = ["wildlife", "general"];
});

const tile = (mode?: "general") => (
  <PhotoTile
    photoId="p1"
    alt="a"
    onOpen={() => {}}
    selectMode={false}
    selected={false}
    onToggleSelect={() => {}}
    menuOpen={false}
    onToggleMenu={() => {}}
    mode={mode}
  />
);

describe("mode marker", () => {
  it("names the mode on a marked tile and adds nothing to an unmarked one", () => {
    const { rerender } = render(tile("general"));
    expect(screen.getByRole("img", { name: "General" }).getAttribute("title")).toBe("General");
    rerender(tile());
    expect(screen.queryByRole("img", { name: "General" })).toBeNull();
  });

  const wrap = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;
  it("is on only in All, in Beaver with two modes", () => {
    (window as { __LIFER_APP__?: string }).__LIFER_APP__ = "beaver";
    expect(renderHook(() => useModeMarkers(), { wrapper: wrap }).result.current).toBe(true);
    modes = ["general"];
    expect(renderHook(() => useModeMarkers(), { wrapper: wrap }).result.current).toBe(false);
  });

  it("is off in Lifer", () => {
    expect(renderHook(() => useModeMarkers(), { wrapper: wrap }).result.current).toBe(false);
  });
});
