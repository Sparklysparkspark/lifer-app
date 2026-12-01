import { describe, expect, it } from "vitest";
import { DETECT_SIZE, letterboxGeometry } from "@lifer/shared";
import { greyOf, letterboxed, photoVectors, type Models, type Pixels } from "./pipeline";

/** A 1000x500 photo; the fake decoder records each read. */
function pixels() {
  const reads: { rect: unknown; width: number; height: number }[] = [];
  const px: Pixels = {
    size: async () => ({ width: 1000, height: 500 }),
    read: async (_uri, rect, width, height) => {
      reads.push({ rect, width, height });
      return new Uint8Array(width * height * 3).fill(128);
    },
  };
  return { px, reads };
}

/** A YOLO output with one bird box (cx, cy, w, h in the 640 letterbox), or none. */
function models(box: number[] | null): Models & { embeds: number } {
  const anchors = 10;
  const classes = 80;
  const m = {
    embeds: 0,
    detect: async () => {
      const data = new Float32Array((4 + classes) * anchors);
      if (box) {
        box.forEach((v, i) => (data[i * anchors] = v));
        data[(4 + 14) * anchors] = 0.9; // class 14, bird
      }
      return { data, dims: [1, 4 + classes, anchors] };
    },
    embed: async () => {
      m.embeds++;
      return Float32Array.from({ length: 768 }, (_, i) => (i === m.embeds ? 3 : 0));
    },
  };
  return m;
}

describe("phone pipeline", () => {
  it("letterboxes onto grey and reads luma", () => {
    const out = letterboxed(new Uint8Array([10, 20, 30, 40, 50, 60]), 2, 1, 3, 5);
    expect(out.length).toBe(DETECT_SIZE * DETECT_SIZE * 3);
    expect(out[0]).toBe(114);
    expect(Array.from(out.subarray((5 * DETECT_SIZE + 3) * 3, (5 * DETECT_SIZE + 3) * 3 + 6))).toEqual([
      10, 20, 30, 40, 50, 60,
    ]);
    expect(Array.from(greyOf(new Uint8Array([255, 255, 255, 0, 0, 0])))).toEqual([255, 0]);
  });

  it("a found bird: a padded square crop of it and the cover-cropped whole, both unit length", async () => {
    const { px, reads } = pixels();
    const g = letterboxGeometry(1000, 500);
    // A box centred at photo (500, 250), 200 x 100 photo pixels.
    const m = models([500 * g.scale + g.padX, 250 * g.scale + g.padY, 200 * g.scale, 100 * g.scale]);
    const { vectors, outcome } = await photoVectors(px, m, "file:///p.jpg");
    expect(outcome?.box?.map(Math.round)).toEqual([400, 200, 600, 300]);
    const at224 = reads.filter((r) => r.width === 224);
    expect(at224.map((r) => r.rect)).toEqual([
      { left: 250, top: 0, width: 500, height: 500 },
      { left: 375, top: 125, width: 250, height: 250 },
    ]);
    expect(vectors[0]).not.toEqual(vectors[1]);
    expect(Math.hypot(...vectors[0])).toBeCloseTo(1, 5);
  });

  it("nothing found: the whole photo stands in for the crop", async () => {
    const { px } = pixels();
    const { vectors, outcome } = await photoVectors(px, models(null), "file:///p.jpg");
    expect(outcome?.box).toBeNull();
    expect(vectors[0]).toBe(vectors[1]);
  });

  it("a detector that fails still matches the whole photo", async () => {
    const { px } = pixels();
    const m = models(null);
    m.detect = async () => Promise.reject(new Error("broken"));
    const { vectors, outcome } = await photoVectors(px, m, "file:///p.jpg");
    expect(outcome).toBeNull();
    expect(vectors).toHaveLength(2);
  });
});
