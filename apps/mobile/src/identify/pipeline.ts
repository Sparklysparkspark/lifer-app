// A photo's suggestion vectors on the phone, step for step as the desktop makes them
// (packages/core inferenceWorker.ts analyze): the detector's letterboxed whole-photo pass, tiles when
// that is weak, the sharpest subject, then the padded subject crop and the cover-cropped whole photo,
// each at 224 px through the image model. Pixels and models are injected (runtime.ts on the phone).
import {
  CLIP_INPUT_SIZE,
  DETECT_SIZE,
  clipTensor,
  coverCrop,
  detailGeometry,
  detectSubject,
  l2Normalize,
  laplacianVariance,
  letterboxGeometry,
  readYolo,
  subjectCropRect,
  unitTensor,
  type CropRect,
  type Detection,
  type DetectionOutcome,
  type DetectionPass,
} from "@lifer/shared";

export interface Pixels {
  /** Upright size, EXIF orientation applied. */
  size(uri: string): Promise<{ width: number; height: number }>;
  /** Packed RGB of the upright photo's `rect` (null: all of it) resized to width x height. */
  read(uri: string, rect: CropRect | null, width: number, height: number): Promise<Uint8Array>;
}

export interface Models {
  detect(input: Float32Array): Promise<{ data: Float32Array; dims: readonly number[] }>;
  embed(input: Float32Array): Promise<Float32Array>;
}

export interface PhotoVectors {
  /** The subject crop (the whole photo when nothing was found), then the whole photo. */
  vectors: [Float32Array, Float32Array];
  outcome: DetectionOutcome | null;
}

const GREY = 114;

/** The resized photo centred on a grey 640 square, as ultralytics letterboxes. */
export function letterboxed(rgb: Uint8Array, width: number, height: number, padX: number, padY: number): Uint8Array {
  const out = new Uint8Array(DETECT_SIZE * DETECT_SIZE * 3).fill(GREY);
  for (let y = 0; y < height; y++)
    out.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), ((y + padY) * DETECT_SIZE + padX) * 3);
  return out;
}

/** Luma for the sharpness read (Rec. 709 weights). */
export function greyOf(rgb: Uint8Array): Uint8Array {
  const out = new Uint8Array(rgb.length / 3);
  for (let i = 0; i < out.length; i++)
    out[i] = Math.round(0.2126 * rgb[i * 3] + 0.7152 * rgb[i * 3 + 1] + 0.0722 * rgb[i * 3 + 2]);
  return out;
}

async function detectPass(
  px: Pixels,
  m: Models,
  uri: string,
  rect: CropRect | null,
  size: { width: number; height: number },
): Promise<DetectionPass> {
  const g = letterboxGeometry(size.width, size.height);
  const rgb = await px.read(uri, rect, g.newWidth, g.newHeight);
  const out = await m.detect(unitTensor(letterboxed(rgb, g.newWidth, g.newHeight, g.padX, g.padY)));
  const read = readYolo(out.data, out.dims, size, g);
  const dx = rect?.left ?? 0;
  const dy = rect?.top ?? 0;
  return {
    detections: read.detections.map((d) => ({
      ...d,
      box: [d.box[0] + dx, d.box[1] + dy, d.box[2] + dx, d.box[3] + dy] as Detection["box"],
    })),
    presence: read.presence,
  };
}

export async function detect(px: Pixels, m: Models, uri: string, size: { width: number; height: number }) {
  return detectSubject(size, false, {
    wholePass: () => detectPass(px, m, uri, null, size),
    tilePasses: async (tiles) => {
      const passes: DetectionPass[] = [];
      for (const tile of tiles) passes.push(await detectPass(px, m, uri, tile, tile));
      return passes;
    },
    detail: async (boxes) => {
      const g = detailGeometry(size);
      const grey = greyOf(await px.read(uri, null, g.width, g.height));
      return boxes.map((b) =>
        laplacianVariance(grey, g.width, g.height, b.map((v) => v * g.scale) as Detection["box"]),
      );
    },
  });
}

/** The two vectors a suggestion ranks from. A failed detection matches the whole photo, as on the desktop. */
export async function photoVectors(px: Pixels, m: Models, uri: string): Promise<PhotoVectors> {
  const size = await px.size(uri);
  const outcome: DetectionOutcome | null = await detect(px, m, uri, size).catch(() => null);
  const embed = async (rect: CropRect) =>
    l2Normalize(await m.embed(clipTensor(await px.read(uri, rect, CLIP_INPUT_SIZE, CLIP_INPUT_SIZE))));
  const whole = await embed(coverCrop(size.width, size.height).rect);
  const cropRect = outcome?.box ? subjectCropRect(outcome) : null;
  const crop = cropRect ? await embed(cropRect) : whole;
  return { vectors: [crop, whole], outcome };
}
