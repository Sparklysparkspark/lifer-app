import { describe, expect, it } from "vitest";
import { matchPace } from "./matchPace.js";

const GB = 1024 ** 3;
const fast = { gpu: false, cores: 10, memoryBytes: 24 * GB, recentMs: null };

describe("matchPace", () => {
  it("is slow for CPU-only matching on few cores or little memory", () => {
    expect(matchPace({ ...fast, cores: 2 })).toBe("slow");
    expect(matchPace({ ...fast, memoryBytes: 8 * GB })).toBe("slow");
    expect(matchPace(fast)).toBe("normal");
  });

  it("trusts a GPU unless photos are actually taking long", () => {
    expect(matchPace({ ...fast, gpu: true, cores: 2, memoryBytes: 8 * GB })).toBe("normal");
    expect(matchPace({ ...fast, gpu: true, recentMs: 4500 })).toBe("slow");
  });
});
