import { describe, expect, it } from "vitest";
import { lensName } from "./exif.js";

describe("lensName", () => {
  it("keeps a real lens and drops cameras' placeholders", () => {
    expect(lensName("RF100-500mm F4.5-7.1 L IS USM")).toBe("RF100-500mm F4.5-7.1 L IS USM");
    expect(lensName("1-65535mm")).toBeNull();
    expect(lensName("----")).toBeNull();
    expect(lensName("Unknown (0xffff)")).toBeNull();
    expect(lensName("")).toBeNull();
    expect(lensName(undefined)).toBeNull();
  });
});
