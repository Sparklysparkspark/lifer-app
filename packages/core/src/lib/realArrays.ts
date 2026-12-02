// Postgres real[] read as Float32Arrays from array_send's binary form. pg's text parser makes a JS
// number per element, and a region's candidate vectors (tens of millions of floats) then fill the
// heap with objects whose full GCs stall the event loop for seconds.
import { types, type CustomTypesConfig } from "pg";

const BYTEA_OID = 17;

/** Decodes array_send(real[]): one dimension as a Float32Array, two (array_agg of vectors) as one per row. */
export function decodeRealArray(buf: Buffer): Float32Array | Float32Array[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const ndim = view.getInt32(0);
  if (ndim === 0) return new Float32Array(0);
  // Header: ndim, has-nulls flag, element type, then (length, lower bound) per dimension.
  const width = view.getInt32(12 + (ndim - 1) * 8);
  const rows = ndim === 1 ? 1 : view.getInt32(12);
  let at = 12 + ndim * 8;
  const out = Array.from({ length: rows }, () => {
    const row = new Float32Array(width);
    for (let i = 0; i < width; i++) {
      // Each element is its byte length (-1 for NULL) then the big-endian float.
      const len = view.getInt32(at);
      row[i] = len < 0 ? NaN : view.getFloat32(at + 4);
      at += len < 0 ? 4 : 4 + len;
    }
    return row;
  });
  return ndim === 1 ? out[0] : out;
}

const parseBytea = types.getTypeParser(BYTEA_OID, "text") as (text: string) => Buffer;

/** Per-query `types` decoding every bytea column as array_send(real[]), row by row as rows arrive,
 * so a large result never holds the event loop for one long pass. */
export const realArrayTypes: CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: "text" | "binary") =>
    oid === BYTEA_OID && format !== "binary"
      ? (text: string) => decodeRealArray(parseBytea(text))
      : types.getTypeParser(oid, format)) as CustomTypesConfig["getTypeParser"],
};
