// A tiny ONNX graph, encoded by hand so no file ships with the app: stored float16 vectors [n, dim]
// widened to double and multiplied by the photo's vectors [dim, k], giving each stored vector's dot
// product with each photo vector [n, k]. onnxruntime runs it natively, where Hermes takes seconds
// for the same 50 million multiplications. Double, because a float16 times a float32 is exact in
// double, so only the summing order differs from Hermes, and that vanishes in the float32 rounding.

const FLOAT16 = 10;
const DOUBLE = 11;
const utf8 = (s: string) => new TextEncoder().encode(s);

function varint(n: number): number[] {
  const out: number[] = [];
  while (n > 127) {
    out.push((n & 127) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}

const cat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

// Protobuf fields: a number (wire type 0), or bytes, a string or a message (wire type 2).
const num = (field: number, n: number) => new Uint8Array([...varint(field << 3), ...varint(n)]);
const bytes = (field: number, b: Uint8Array) =>
  cat([new Uint8Array([...varint((field << 3) | 2), ...varint(b.length)]), b]);
const str = (field: number, s: string) => bytes(field, utf8(s));

/** ValueInfoProto: a tensor input or output; a string dimension is symbolic. */
const tensor = (name: string, elem: number, dims: (number | string)[]) =>
  cat([
    str(1, name),
    bytes(
      2,
      bytes(
        1,
        cat([num(1, elem), bytes(2, cat(dims.map((d) => bytes(1, typeof d === "string" ? str(2, d) : num(1, d)))))]),
      ),
    ),
  ]);

/** NodeProto with an optional integer attribute. */
const node = (op: string, inputs: string[], output: string, attr?: [string, number]) =>
  cat([
    ...inputs.map((i) => str(1, i)),
    str(2, output),
    str(4, op),
    ...(attr ? [bytes(5, cat([str(1, attr[0]), num(3, attr[1]), num(20, 2)]))] : []),
  ]);

/** Inputs `m` (float16 [n, dim]) and `q` (double [dim, k]); output `dots` (double [n, k]). */
export function dotGraph(dim: number): Uint8Array {
  const graph = cat([
    bytes(1, node("Cast", ["m"], "wide", ["to", DOUBLE])),
    bytes(1, node("MatMul", ["wide", "q"], "dots")),
    str(2, "dots"),
    bytes(11, tensor("m", FLOAT16, ["n", dim])),
    bytes(11, tensor("q", DOUBLE, [dim, "k"])),
    bytes(12, tensor("dots", DOUBLE, ["n", "k"])),
  ]);
  // IR version 8, opset 13: understood by every onnxruntime this app or its tests load.
  return cat([num(1, 8), bytes(7, graph), bytes(8, num(2, 13))]);
}

/** The photo's vectors as the graph's `q`, rounded to float32 like the Hermes path: dimension-major,
 *  so row i holds each vector's i-th value. */
export function queryMatrix(frames: ArrayLike<number>[], dim: number): Float64Array {
  const k = frames.length;
  const q = new Float64Array(dim * k);
  frames.forEach((f, j) => {
    for (let i = 0; i < dim; i++) q[i * k + j] = Math.fround(f[i]);
  });
  return q;
}
