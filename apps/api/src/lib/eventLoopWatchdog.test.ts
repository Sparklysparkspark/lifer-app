import { describe, expect, it } from "vitest";
import {
  isEventLoopWatchdogPaused,
  makeStallClock,
  pauseEventLoopWatchdog,
  resumeEventLoopWatchdog,
  withWatchdogPaused,
} from "./eventLoopWatchdog.js";

describe("eventLoopWatchdog pause", () => {
  it("counts nested pauses and resumes only after the last one", () => {
    expect(isEventLoopWatchdogPaused()).toBe(false);
    pauseEventLoopWatchdog();
    pauseEventLoopWatchdog();
    resumeEventLoopWatchdog();
    expect(isEventLoopWatchdogPaused()).toBe(true);
    resumeEventLoopWatchdog();
    expect(isEventLoopWatchdogPaused()).toBe(false);
    resumeEventLoopWatchdog();
    expect(isEventLoopWatchdogPaused()).toBe(false);
  });

  it("withWatchdogPaused resumes even when the work throws", async () => {
    await expect(
      withWatchdogPaused(() => {
        expect(isEventLoopWatchdogPaused()).toBe(true);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(isEventLoopWatchdogPaused()).toBe(false);
  });
});

describe("eventLoopWatchdog stall clock", () => {
  it("counts a frozen main thread, but not the time the computer slept", () => {
    const stalledFor = makeStallClock(15_000, 0);
    expect(stalledFor(2_000, 2_000)).toBe(0);
    // Main thread frozen while the worker keeps ticking.
    expect(stalledFor(4_000, 2_000)).toBe(2_000);
    expect(stalledFor(6_000, 2_000)).toBe(4_000);
    // Fifteen minutes asleep: the worker's tick is late too, so the count starts at the wake.
    expect(stalledFor(906_000, 6_000)).toBe(0);
    expect(stalledFor(908_000, 6_000)).toBe(2_000);
    expect(stalledFor(910_000, 909_000)).toBe(1_000);
  });
});
