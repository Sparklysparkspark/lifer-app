// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useViewKeys, viewAction } from "./useViewKeys";

const state = vi.hoisted(() => ({ views: [] as string[], setView: vi.fn() }));
vi.mock("./useViewMode", () => ({ useViewMode: () => state }));

const press = (code: string) =>
  window.dispatchEvent(new KeyboardEvent("keydown", { code, key: code, ctrlKey: true, altKey: true }));

describe("useViewKeys", () => {
  beforeEach(() => state.setView.mockClear());

  it("gives each view a fixed key", () => {
    expect(viewAction("all")).toBe("viewAll");
    expect(viewAction("wildlife")).toBe("viewMode1");
    expect(viewAction("general")).toBe("viewMode4");
  });

  it("switches to the view whose chord is pressed", () => {
    state.views = ["all", "wildlife", "general"];
    renderHook(() => useViewKeys());
    press("Digit0");
    press("Digit4");
    expect(state.setView.mock.calls).toEqual([["all"], ["general"]]);
  });

  it("does nothing for a mode that is off, and nothing when the switcher is hidden (Lifer)", () => {
    state.views = ["all", "wildlife"];
    const { unmount } = renderHook(() => useViewKeys());
    press("Digit4");
    unmount();
    state.views = [];
    renderHook(() => useViewKeys());
    press("Digit1");
    expect(state.setView).not.toHaveBeenCalled();
  });
});
