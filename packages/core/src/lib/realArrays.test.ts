import { describe, expect, it } from "vitest";
import { decodeRealArray } from "./realArrays.js";

// Bytes Postgres returns for array_send of each array.
const hex = (s: string) => Buffer.from(s, "hex");

describe("decodeRealArray", () => {
  it("reads one dimension as a Float32Array", () => {
    // '{0.5,-1.25}'::real[]
    const v = decodeRealArray(hex("0000000100000000000002bc0000000200000001000000043f00000000000004bfa00000"));
    expect(v).toBeInstanceOf(Float32Array);
    expect(Array.from(v as Float32Array)).toEqual([0.5, -1.25]);
  });

  it("reads two dimensions (array_agg of vectors) as one Float32Array per row", () => {
    // array_agg of '{1,2}' and '{3,4}'
    const rows = decodeRealArray(
      hex(
        "0000000200000000000002bc00000002000000010000000200000001000000043f800000000000044000000000000004404000000000000440800000",
      ),
    ) as Float32Array[];
    expect(rows.map((r) => Array.from(r))).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it("reads an empty array", () => {
    expect((decodeRealArray(hex("0000000000000000000002bc")) as Float32Array).length).toBe(0);
  });
});
