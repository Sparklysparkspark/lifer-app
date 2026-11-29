import { describe, expect, it } from "vitest";
import { hdrToSdr, rawToSdr } from "./hdrToSdr.js";

// PQ code values (of 65535) for 0, 100 and 203 nits, and 4,000 nits for a highlight.
const PQ = {
  black: 0,
  nits100: Math.round(0.5081 * 65535),
  sdrWhite: Math.round(0.5807 * 65535),
  bright: Math.round(0.9026 * 65535),
};
const grey = (v: number) => Uint16Array.from([v, v, v]);

describe("hdrToSdr", () => {
  it("keeps black black, puts SDR white near white, and rolls bright highlights off below clipping", () => {
    expect([...hdrToSdr(grey(PQ.black), "pq")]).toEqual([0, 0, 0]);
    const white = hdrToSdr(grey(PQ.sdrWhite), "pq")[0]!;
    expect(white).toBeGreaterThan(235);
    const mid = hdrToSdr(grey(PQ.nits100), "pq")[0]!;
    expect(mid).toBeGreaterThan(150);
    expect(mid).toBeLessThan(white);
    expect(hdrToSdr(grey(PQ.bright), "pq")[0]!).toBe(255);
  });

  it("reads HLG too, brighter signal brighter out", () => {
    const low = hdrToSdr(grey(Math.round(0.3 * 65535)), "hlg")[0]!;
    const high = hdrToSdr(grey(Math.round(0.75 * 65535)), "hlg")[0]!;
    expect(low).toBeGreaterThan(0);
    expect(high).toBeGreaterThan(low);
  });
});

describe("rawToSdr", () => {
  it("balances a green cast to grey and lifts a dark linear frame toward mid grey", () => {
    // Every pixel the same dim, green-heavy camera RGB, as an unbalanced sensor gives.
    const px = new Uint16Array(300);
    for (let i = 0; i < px.length; i += 3) px.set([1000, 2000, 1300], i);
    const out = rawToSdr(px);
    const [r, g, b] = [out[0]!, out[1]!, out[2]!];
    expect(Math.abs(r - g)).toBeLessThanOrEqual(1);
    expect(Math.abs(b - g)).toBeLessThanOrEqual(1);
    // 18% linear grey in sRGB is about 118 of 255.
    expect(g).toBeGreaterThan(105);
    expect(g).toBeLessThan(130);
  });

  it("leaves a black frame black", () => {
    expect([...rawToSdr(new Uint16Array(6))]).toEqual([0, 0, 0, 0, 0, 0]);
  });
});
