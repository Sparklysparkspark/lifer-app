import { describe, expect, it } from "vitest";
import { fullSizeUrl } from "./types";

const capture = (original_kind: string, original_available: boolean | null = true) => ({
  photo_id: "p1",
  original_ref: "/lib/a",
  original_kind,
  original_available,
});

describe("fullSizeUrl", () => {
  it("opens a JPEG original as it is, and a RAW at full size only in the viewer", () => {
    expect(fullSizeUrl(capture("jpeg"))).toBe("/api/photos/p1/original");
    expect(fullSizeUrl(capture("raw"))).toBe("/api/photos/p1/display");
    expect(fullSizeUrl(capture("raw"), { renderRaw: true })).toBe("/api/photos/p1/full");
  });

  it("falls back to the display copy when the original's drive is away", () => {
    expect(fullSizeUrl(capture("raw", false), { renderRaw: true })).toBe("/api/photos/p1/display");
  });
});
