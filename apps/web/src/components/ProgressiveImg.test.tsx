// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProgressiveImg, { markThumbCached } from "./ProgressiveImg";
import { initLocalPreviews, resetLocalPreviewsForTests } from "../lib/localPreviews";

// An observer that never reports, like a tile still waiting for its first intersection callback.
class SilentObserver {
  observe() {}
  disconnect() {}
}

// An observer the test moves in and out of view.
let report: (near: boolean) => void = () => {};
class ScrollObserver {
  constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {
    report = (near) => act(() => this.cb([{ isIntersecting: near }]));
  }
  disconnect() {
    report = () => {};
  }
}

describe("ProgressiveImg", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetLocalPreviewsForTests();
  });

  it("waits for the observer before loading a photo it hasn't shown", () => {
    vi.stubGlobal("IntersectionObserver", SilentObserver);
    render(<ProgressiveImg thumbSrc="/p/1/thumb" fullSrc="/p/1/display" alt="Wren" />);
    expect(screen.getByAltText("Wren").getAttribute("src")).toBeNull();
  });

  it("redraws an already shown photo on remount without waiting for the observer", () => {
    const first = render(<ProgressiveImg thumbSrc="/p/2/thumb" fullSrc="/p/2/display" alt="Heron" />);
    fireEvent.load(screen.getByAltText("Heron"));
    first.unmount();

    vi.stubGlobal("IntersectionObserver", SilentObserver);
    render(<ProgressiveImg thumbSrc="/p/2/thumb" fullSrc="/p/2/display" alt="Heron" />);
    expect(screen.getByAltText("Heron").getAttribute("src")).toBe("/p/2/thumb");
  });

  it("draws a photo a grid already fetched ahead without waiting for the observer", () => {
    markThumbCached("/p/8/thumb");
    vi.stubGlobal("IntersectionObserver", SilentObserver);
    render(<ProgressiveImg thumbSrc="/p/8/thumb" fullSrc="/p/8/display" alt="Kite" />);
    expect(screen.getByAltText("Kite").getAttribute("src")).toBe("/p/8/thumb");
  });

  it("drops a request the scroll passed before it loaded, and asks again on the way back", () => {
    vi.stubGlobal("IntersectionObserver", ScrollObserver);
    render(<ProgressiveImg thumbSrc="/p/3/thumb" fullSrc="/p/3/display" alt="Kite" />);
    const img = () => screen.getByAltText("Kite");
    report(true);
    expect(img().getAttribute("src")).toBe("/p/3/thumb");
    report(false);
    expect(img().getAttribute("src")).toBeNull();
    report(true);
    fireEvent.load(img());
    // Loaded: it stays however far the grid scrolls.
    report(false);
    expect(img().getAttribute("src")).toBe("/p/3/thumb");
  });

  it("draws a photo already shown elsewhere when an offscreen tile changes to it", () => {
    const shown = render(<ProgressiveImg thumbSrc="/p/6/thumb" fullSrc="/p/6/display" alt="Gull" />);
    fireEvent.load(screen.getByAltText("Gull"));
    shown.unmount();

    vi.stubGlobal("IntersectionObserver", SilentObserver);
    const tile = render(<ProgressiveImg thumbSrc="/p/7/thumb" fullSrc="/p/7/display" alt="Gull" />);
    expect(screen.getByAltText("Gull").getAttribute("src")).toBeNull();
    tile.rerender(<ProgressiveImg thumbSrc="/p/6/thumb" fullSrc="/p/6/display" alt="Gull" />);
    expect(screen.getByAltText("Gull").getAttribute("src")).toBe("/p/6/thumb");
  });

  it("keeps a photo that failed as the placeholder when it scrolls out and back", () => {
    vi.useFakeTimers();
    vi.stubGlobal("IntersectionObserver", ScrollObserver);
    render(<ProgressiveImg thumbSrc="/p/5/thumb" fullSrc="/p/5/display" alt="Rail" />);
    report(true);
    for (let i = 0; i < 3; i++) {
      fireEvent.error(screen.getByAltText("Rail"));
      act(() => void vi.runAllTimers());
    }
    expect(screen.queryByAltText("Rail")).toBeNull();
    report(false);
    report(true);
    expect(screen.queryByAltText("Rail")).toBeNull();
    vi.useRealTimers();
  });

  it("loads from the desktop app's previews, and from the server if they fail", async () => {
    const id = "0a1b2c3d-0000-4000-8000-00000000abcd";
    const user = "eeeeeeee-0000-4000-8000-000000000001";
    await initLocalPreviews(async () => ({ base: "lifer-preview://localhost", userId: user, size: "small" }), user);
    render(<ProgressiveImg thumbSrc={`/api/photos/${id}/thumb`} alt="Tern" />);
    const img = screen.getByAltText("Tern");
    expect(img.getAttribute("src")).toBe(`lifer-preview://localhost/${id}/thumb?u=${user}`);
    fireEvent.error(img);
    expect(screen.getByAltText("Tern").getAttribute("src")).toBe(`/api/photos/${id}/thumb`);
  });
});
