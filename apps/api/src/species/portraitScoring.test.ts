import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ wildlife: true }));
const score = vi.fn(async () => ({ scored: 0 }));
vi.mock("@lifer/core/species/referencePortrait.js", () => ({ scorePendingReferencePhotos: () => score() }));
vi.mock("../lib/modes.js", () => ({ installHasMode: async () => h.wildlife }));

const { startReferencePhotoScoring } = await import("./portraitScoring.js");

describe("reference photo scoring", () => {
  afterEach(() => vi.useRealTimers());

  it("skips its hourly run while Wildlife is off, and runs again once it's on", async () => {
    vi.useFakeTimers();
    startReferencePhotoScoring();
    await vi.advanceTimersByTimeAsync(0);
    expect(score).toHaveBeenCalledTimes(1);
    h.wildlife = false;
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(score).toHaveBeenCalledTimes(1);
    h.wildlife = true;
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(score).toHaveBeenCalledTimes(2);
  });
});
