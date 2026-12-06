import { describe, expect, it } from "vitest";
import { isTap } from "./isTap";

describe("isTap", () => {
  const start = { x: 100, y: 200, at: 0 };
  it("is a quick touch that stays put", () => expect(isTap(start, { x: 104, y: 196, at: 150 })).toBe(true));
  it("is not a drag", () => expect(isTap(start, { x: 100, y: 240, at: 150 })).toBe(false));
  it("is not a long press", () => expect(isTap(start, { x: 100, y: 200, at: 600 })).toBe(false));
});
