import { describe, expect, it } from "vitest";
import { InferenceSession, Tensor } from "onnxruntime-node";
import { encodeFloat16 } from "@lifer/shared";
import { VECTOR_DIM } from "../search/vectorStore";
import { dotGraph, queryMatrix } from "./dotGraph";
import { BLOCK_ROWS, dotsInJs, type RefMatrix } from "./refStore";

const random = (n: number) => Float32Array.from({ length: n }, () => Math.random() - 0.5);

describe("the dot product graph", () => {
  it("gives the Hermes path's dot products bit for bit, across blocks", async () => {
    const rows = BLOCK_ROWS + 37;
    const m: RefMatrix = {
      species: [],
      rows,
      blocks: [encodeFloat16(random(BLOCK_ROWS * VECTOR_DIM)), encodeFloat16(random(37 * VECTOR_DIM))],
    };
    const session = await InferenceSession.create(dotGraph(VECTOR_DIM));
    for (const frames of [[random(VECTOR_DIM)], [random(VECTOR_DIM), random(VECTOR_DIM)]]) {
      const k = frames.length;
      const q = new Tensor("float64", queryMatrix(frames, VECTOR_DIM), [VECTOR_DIM, k]);
      const got = new Float32Array(rows * k);
      for (const [b, block] of m.blocks.entries()) {
        const r = await session.run({ m: new Tensor("float16", block, [block.length / VECTOR_DIM, VECTOR_DIM]), q });
        got.set(r.dots.data as Float64Array, b * BLOCK_ROWS * k);
      }
      expect(got).toEqual(dotsInJs(m, frames));
    }
    await session.release();
  });
});
