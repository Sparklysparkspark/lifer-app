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
    writeSrgb(
      out,
      i,
      m[0]! * r + m[1]! * g + m[2]! * b,
      m[3]! * r + m[4]! * g + m[5]! * b,
      m[6]! * r + m[7]! * g + m[8]! * b,
    );
  }
  return out;
}

// Linear sRGB-primaries light (SDR white = 1) to 8-bit sRGB, rolled off above the shoulder.
function writeSrgb(out: Buffer, i: number, r: number, g: number, b: number): void {
  const lr = Math.max(r, 0);
  const lg = Math.max(g, 0);
  const lb = Math.max(b, 0);
  const peak = Math.max(lr, lg, lb);
  const scale =
    peak <= SHOULDER ? 1 : (SHOULDER + (1 - SHOULDER) * (1 - Math.exp(-(peak - SHOULDER) / (1 - SHOULDER)))) / peak;
  out[i] = Math.round(encode(Math.min(lr * scale, 1)) * 255);
  out[i + 1] = Math.round(encode(Math.min(lg * scale, 1)) * 255);
  out[i + 2] = Math.round(encode(Math.min(lb * scale, 1)) * 255);
}

// A mid grey a frame's average is brought to, and the most a dark frame is lifted.
const TARGET_MEAN = 0.18;
const MAX_GAIN = 16;

/** Linear 16-bit camera RGB (ProRes RAW, debayered by ffmpeg, before any white balance or curve) to
 *  8-bit sRGB: grey-world white balance, exposure to an 18% mean, then the same roll-off.
 *  shortcut: never checked against real ProRes RAW footage; tune once a sample clip is to hand. */
export function rawToSdr(rgb: Uint16Array): Buffer {
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    sr += rgb[i]!;
    sg += rgb[i + 1]!;
    sb += rgb[i + 2]!;
  }
  const out = Buffer.alloc(rgb.length);
  if (sg === 0) return out;
  // Red and blue scaled to green's average; then one exposure gain for the frame.
  const kr = sr > 0 ? sg / sr : 1;
  const kb = sb > 0 ? sg / sb : 1;
  const mean = sg / (rgb.length / 3) / 65535;
  const gain = Math.min(TARGET_MEAN / mean, MAX_GAIN) / 65535;
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    writeSrgb(out, i, rgb[i]! * kr * gain, rgb[i + 1]! * gain, rgb[i + 2]! * kb * gain);
  }
  return out;
}
