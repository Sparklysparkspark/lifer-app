// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import { MAX_PLAYING, useCoverLoop } from "./CoverLoop";

const play = vi.fn(() => Promise.resolve());
const pause = vi.fn();

function Card({ k, n }: { k: string | null; n: number }) {
  const loop = useCoverLoop(k, `Bird ${n}`);
  return (
    <div>
      <a href="#x" data-testid={`card-${n}`} {...loop?.hostProps}>
        <div>{loop?.media}</div>
      </a>
      {loop?.overlay}
    </div>
  );
}

function motion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: reduce && q.includes("reduce"),
    addEventListener() {},
    removeEventListener() {},
  }));
}

beforeEach(() => {
  Object.defineProperty(HTMLMediaElement.prototype, "play", { configurable: true, value: play });
  Object.defineProperty(HTMLMediaElement.prototype, "pause", { configurable: true, value: pause });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  play.mockClear();
  pause.mockClear();
});

const key = "0123456789abcdef0123456789abcdef";

describe("useCoverLoop", () => {
  it("shows the poster, plays the loop muted while hovered or focused, and drops it after", () => {
    motion(false);
    const { container } = render(<Card k={key} n={1} />);
    expect(screen.getByRole("img", { name: "Bird 1" }).getAttribute("src")).toBe(`/api/cover-clips/${key}/poster`);
    expect(container.querySelector("video")).toBeNull();

    fireEvent.mouseEnter(screen.getByTestId("card-1"));
    const video = container.querySelector("video")!;
    expect(video.getAttribute("src")).toBe(`/api/cover-clips/${key}/video`);
    expect(video.muted && video.loop).toBe(true);
    expect(play).toHaveBeenCalled();
    fireEvent.mouseLeave(screen.getByTestId("card-1"));
    expect(container.querySelector("video")).toBeNull();

    fireEvent.focus(screen.getByTestId("card-1"));
    expect(container.querySelector("video")).not.toBeNull();
    fireEvent.blur(screen.getByTestId("card-1"));
    expect(container.querySelector("video")).toBeNull();
  });

  it(`never plays more than ${MAX_PLAYING} at once`, () => {
    motion(false);
    render(
      <>
        {Array.from({ length: MAX_PLAYING + 1 }, (_, n) => (
          <Card key={n} k={key} n={n} />
        ))}
      </>,
    );
    for (let n = 0; n <= MAX_PLAYING; n++) fireEvent.focus(screen.getByTestId(`card-${n}`));
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("with reduced motion, hover does nothing and a button plays and pauses", () => {
    motion(true);
    const { container } = render(<Card k={key} n={1} />);
    fireEvent.mouseEnter(screen.getByTestId("card-1"));
    expect(container.querySelector("video")).toBeNull();
    act(() => screen.getByRole("button", { name: "Play loop" }).click());
    expect(container.querySelector("video")).not.toBeNull();
    act(() => screen.getByRole("button", { name: "Pause loop" }).click());
    expect(container.querySelector("video")).toBeNull();
  });

  it("is nothing without a rendered loop", () => {
    motion(false);
    const { container } = render(<Card k={null} n={1} />);
    expect(container.querySelector("img")).toBeNull();
  });
});
