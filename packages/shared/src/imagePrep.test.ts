import { describe, expect, it } from "vitest";
import { coverCrop, letterboxGeometry, unitTensor } from "./imagePrep.js";

describe("image geometry", () => {
  it("cover-crops a landscape photo to its centred square", () => {
    const { scale, offX, offY, rect } = coverCrop(3000, 2000);
    expect(rect).toEqual({ left: 500, top: 0, width: 2000, height: 2000 });
    expect([scale, offX, offY]).toEqual([0.112, 56, 0]);
  });

  it("letterboxes a portrait photo into 640 px with even grey bars", () => {
    expect(letterboxGeometry(1000, 2000)).toEqual({ scale: 0.32, newWidth: 320, newHeight: 640, padX: 160, padY: 0 });
  });

  it("lays HWC pixels out as CHW in [0,1]", () => {
    expect(unitTensor(Uint8Array.from([255, 0, 51, 0, 255, 102]))).toEqual(Float32Array.from([1, 0, 0, 1, 0.2, 0.4]));
  });
});
