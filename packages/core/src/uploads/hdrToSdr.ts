// HDR (PQ or HLG) pixels to SDR sRGB, for the video frames species matching, posters and saved
// frames read. The photo HDR renditions (api photos/hdr/render.ts) share the signal decoding.

export type HdrTransfer = "pq" | "hlg";

/** The SDR reference white, in nits (ITU-R BT.2408). */
export const SDR_WHITE_NITS = 203;

/** A PQ or HLG signal (0 to 65535) to linear light where SDR white is 1. */
export function signalToLinear(transfer: HdrTransfer): Float32Array {
  const lut = new Float32Array(65536);
  if (transfer === "pq") {
    const [m1, m2, c1, c2, c3] = [0.1593017578125, 78.84375, 0.8359375, 18.8515625, 18.6875];
    for (let i = 0; i < 65536; i++) {
      const e = Math.pow(i / 65535, 1 / m2);
      lut[i] = (Math.pow(Math.max(e - c1, 0) / (c2 - c3 * e), 1 / m1) * 10000) / SDR_WHITE_NITS;
    }
  } else {
    // HLG inverse OETF to scene light; the OOTF (system gamma) is applied per pixel.
    const [a, b, c] = [0.17883277, 0.28466892, 0.55991073];
    for (let i = 0; i < 65536; i++) {
      const e = i / 65535;
      lut[i] = e <= 0.5 ? (e * e) / 3 : (Math.exp((e - c) / a) + b) / 12;
    }
  }
  return lut;
}

/** BT.2100 HLG OOTF for a 1,000 nit display (system gamma 1.2), in nits over SDR white. */
export function hlgGain(r: number, g: number, b: number): number {
  return (1000 * Math.pow(0.2627 * r + 0.678 * g + 0.0593 * b, 0.2)) / SDR_WHITE_NITS;
}

// Linear BT.2020 to linear BT.709 (sRGB's primaries).
const BT2020_TO_709 = [1.6605, -0.5876, -0.0728, -0.1246, 1.1329, -0.0083, -0.0182, -0.1006, 1.1187];
const encode = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
const SHOULDER = 0.8;

/** 16-bit BT.2020 RGB in a PQ or HLG signal to 8-bit sRGB, highlights rolled off above 0.8 with
 *  hue kept (one scale for all three channels, as the photo renditions do). */
export function hdrToSdr(rgb: Uint16Array, transfer: HdrTransfer): Buffer {
  const lut = signalToLinear(transfer);
  const out = Buffer.alloc(rgb.length);
  const m = BT2020_TO_709;
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    let r = lut[rgb[i]!]!;
    let g = lut[rgb[i + 1]!]!;
    let b = lut[rgb[i + 2]!]!;
    if (transfer === "hlg") {
      const gain = hlgGain(r, g, b);
      r *= gain;
      g *= gain;
      b *= gain;
    }
    const lr = Math.max(m[0]! * r + m[1]! * g + m[2]! * b, 0);
    const lg = Math.max(m[3]! * r + m[4]! * g + m[5]! * b, 0);
    const lb = Math.max(m[6]! * r + m[7]! * g + m[8]! * b, 0);
    const peak = Math.max(lr, lg, lb);
    const scale =
      peak <= SHOULDER ? 1 : (SHOULDER + (1 - SHOULDER) * (1 - Math.exp(-(peak - SHOULDER) / (1 - SHOULDER)))) / peak;
    out[i] = Math.round(encode(Math.min(lr * scale, 1)) * 255);
    out[i + 1] = Math.round(encode(Math.min(lg * scale, 1)) * 255);
    out[i + 2] = Math.round(encode(Math.min(lb * scale, 1)) * 255);
  }
  return out;
}
