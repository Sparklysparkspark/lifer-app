// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import TimelineScrubber from "./TimelineScrubber";

afterEach(cleanup);

const months = [
  { month: "2026-05", count: 4 },
  { month: "2026-01", count: 2 },
  { month: "2004-03", count: 9 },
  { month: null, count: 1 },
];

it("jumps to a year's newest month, opens the current year's months and offers the undated", () => {
  const onJump = vi.fn();
  const onUndated = vi.fn();
  render(<TimelineScrubber months={months} current={null} onJump={onJump} onUndated={onUndated} />);
  expect(screen.getByRole("button", { name: "Jan" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Mar" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "2004" }));
  expect(onJump).toHaveBeenCalledWith("2004-03");
  fireEvent.click(screen.getByRole("button", { name: "No date" }));
  expect(onUndated).toHaveBeenCalled();
});
