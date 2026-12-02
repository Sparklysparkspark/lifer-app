// Every local model (CLIP and identification image encoders, the YOLOv8n animal detector, CLIP's
// text encoder) and its preprocessing, run on a worker thread because onnxruntime blocks the
// calling thread. inference.ts is the main-thread side (queue, priorities, timeouts).
//
// Imports only config-free modules (logging, image limits) so the desktop inference sidecar can
// reuse it as is.
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import sharp, { type FormatEnum } from "sharp";
import type { InferenceSession, Tensor } from "onnxruntime-node";
import type { PreTrainedTokenizer, CLIPTextModelWithProjection } from "@huggingface/transformers";
import { log } from "../lib/log.js";
import { imageInput, maxImagePixels } from "../lib/imageLimits.js";
import { DECODED_FORMATS, sniffPhotoFormat } from "../uploads/formats.js";
import { decodedJpegBuffer } from "../uploads/decodedJpeg.js";
import { summarizeScene, type SceneShares } from "./sceneSummary.js";
import {
  CLIP_INPUT_SIZE,
  CLIP_MEAN,
  clipTensor,
  countAnimals,
  coverCrop,
  detailGeometry,
  DETECT_SIZE,
  detectSubject,
  l2Normalize,
  laplacianVariance,
  letterboxGeometry,
  mergeTileDetections,
  MIN_CARD_CROP_PERCENT,
  normalizedTensor,
  pickSubject,
  readAnimalDetector,
  readYolo,
  subjectCropRect,
  SUBJECT_FRAMING_MIN,
  unitTensor,
  type CropRect as Rect,
  type Detection,
  type DetectionOutcome,
  type DetectionPass,
  type SubjectPresence,
} from "@lifer/shared";

export {
  countAnimals,
  l2Normalize,
  laplacianVariance,
  mergeTileDetections,
  pickSubject,
  readAnimalDetector,
  subjectCropRect,
  SUBJECT_FRAMING_MIN,
  type Detection,
  type SubjectPresence,
};

// Loading sharp on this thread turns libvips' process-wide cache back on, undoing image.ts on the
// main thread; that cache keeps originals open, which on Windows blocks editing them.
sharp.cache(false);

// ---------------------------------------------------------------------------------------------
// Protocol shared with inference.ts
// ---------------------------------------------------------------------------------------------

/** Either the file's bytes or a path the worker reads itself (keeps big buffers off the queue). */
export type ImageInput = { bytes: Uint8Array } | { path: string };

/** An encoded photo: its bytes, or the path of one too big to read into memory (imageInput). */
type ImageData = Uint8Array | string;

function openImage(image: ImageData) {
  return sharp(image, { limitInputPixels: maxImagePixels() });
}

// A format sharp can't decode, or decodes in the wrong colours, is read through the same working
// JPEG the previews are made from (decodedJpeg.ts).
async function decodableInput(filePath: string): Promise<ImageData> {
  const format = await sniffPhotoFormat(filePath);
  return format && DECODED_FORMATS.has(format) ? decodedJpegBuffer(format, filePath) : imageInput(filePath);
}

/** An ONNX Runtime execution provider: "cpu", "cuda", "webgpu", "dml", or one with options. */
export type ProviderSpec = string | { name: string; [option: string]: unknown };

export interface EmbedTarget {
  /** The .onnx file of a CLIP-family image encoder (224 px input, CLIP normalization). */
  modelPath: string;
  /** Where it runs (acceleration.ts); the CPU when absent. */
  providers?: ProviderSpec[];
  /** Thrown for this target when the file isn't there. */
  missingMessage: string;
  /** Crop to the detected animal first (suggestion-time vectors), else the whole photo. */
  crop: boolean;
  /** Grey out the detected animal and read what's left (the background vector). Fails for a photo
   *  with no animal found, or one the animal fills too much of to leave a background. */
  maskSubject?: boolean;
}

export interface TextModelSpec {
  modelId: string;
  revision: string;
  cacheDir: string;
  missingMessage: string;
}

/** The subject box and light of one photo, for Gallery search by composition and light. */
export interface PhotoFrame {
  /** Best animal box [x1, y1, x2, y2] as fractions of the upright photo, or null. */
  box: [number, number, number, number] | null;
  /** Every animal the detector found, the subject first, in the same form: the import screen numbers them. */
  boxes: Array<[number, number, number, number]>;
  unsure: boolean;
  /** 0 to 1: how much to trust the box for framing (see SUBJECT_FRAMING_MIN). 0 with no box. */
  confidence: number;
  /** Upright width / height. */
  aspect: number;
  light: { luma: number; warmth: number; highlights: number; shadows: number; saturation: number };
}

export interface CardCrop {
  x: number;
  y: number;
  size: number;
}

export type InferenceRequest =
  | {
      op: "analyze";
      image: ImageInput;
      /** Content hash, for the detection memo. Null skips it. */
      key: string | null;
      targets: EmbedTarget[];
      detectorPath: string;
      detectorProviders?: ProviderSpec[];
      presence: boolean;
      cardCrop: boolean;
      /** Run detection (or reuse it) only to report subjectUnsure. */
      subject?: boolean;
      /** Report the subject box and light stats (PhotoFrame). */
      frame?: boolean;
    }
  | { op: "text"; texts: string[]; model: TextModelSpec; allowDownload: boolean }
  | {
      op: "warm";
      models: Array<{ modelPath: string; providers?: ProviderSpec[] }>;
      detector: { modelPath: string; providers?: ProviderSpec[] } | null;
      text: TextModelSpec | null;
    }
  | { op: "release"; modelPath: string | null }
  /** Scene classes and colours of the whole photo (sceneModel.ts). Always on the CPU. */
  | { op: "scene"; image: ImageInput; modelPath: string; missingMessage: string }
  /** Times a model on a backend and returns its output for a fixed input (accelerationSelect.ts). */
  | { op: "probe"; modelPath: string; providers: ProviderSpec[]; dims: number[]; runs: number };

export interface ProbeResult {
  probe: true;
  /** Median milliseconds per run. */
  ms: number;
  vector: Float32Array;
}

export interface AnalyzeResult {
  /** One per target, in order: the L2-normalized vector, or why it couldn't be computed. */
  vectors: Array<Float32Array | { error: string }>;
  presence: SubjectPresence | null;
  cardCrop: CardCrop | null;
  /** Whether the detector was unsure of the subject (see DetectionOutcome), when it ran. */
  subjectUnsure: boolean | null;
  /** With `frame`: the subject box and light stats. */
  frame?: PhotoFrame | null;
}

export interface SceneResult {
  /** Percent of the frame per ADE20K class (SCENE_LABELS), 1% and up. */
  labels: SceneShares;
  /** Percent of the frame per colour name (SCENE_COLORS), 1% and up. */
  colors: SceneShares;
}

export type InferenceResult = AnalyzeResult | Float32Array[] | ProbeResult | SceneResult | null;

export interface RunHooks {
  /** Called right before and after every model run, so the caller can time just the run. */
  runStarted(label: string): void;
  runEnded(): void;
}

export type WorkerMessage =
  | { type: "ready" }
  | { type: "result"; id: number; result: InferenceResult }
  | { type: "error"; id: number; message: string }
  | { type: "run-start"; id: number; label: string }
  | { type: "run-end"; id: number };

// ---------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------

// Loading a session takes seconds, so it stays loaded while in use and is released when idle.
const IDLE_UNLOAD_MS = 15 * 60 * 1000;
// One model runs at a time, so it gets every core but one, leaving one for the API thread.
const CORES = os.availableParallelism?.() ?? os.cpus().length;
const INTRA_OP_THREADS = Math.max(1, CORES - 1);
// On a few cores, threads waiting for work sleep instead of spinning, which would take the cores
// the API and the screen need between steps.
const SPIN_CONFIG = CORES <= 4 ? { session: { intra_op: { allow_spinning: "0" } } } : undefined;
// Models run below the API's priority, so a long import never makes the app itself slow.
const BACKGROUND_NICE = 10;

type Ort = typeof import("onnxruntime-node");
let ortModule: Promise<Ort> | null = null;
const ort = () => {
  // Lifer never phones home; onnxruntime-node's usage data is on unless disabled before loading.
  process.env.ORT_DISABLE_TELEMETRY = "1";
  return (ortModule ??= process.env.LIFER_ORT_MODULE
    ? Promise.resolve(createRequire(import.meta.url)(process.env.LIFER_ORT_MODULE) as Ort)
    : import("onnxruntime-node"));
};

interface SessionEntry {
  session: Promise<InferenceSession>;
  timer: ReturnType<typeof setTimeout> | null;
}
const sessions = new Map<string, SessionEntry>();

async function createSession(
  modelPath: string,
  providers: ProviderSpec[],
  extra: InferenceSession.SessionOptions = {},
): Promise<InferenceSession> {
  const { InferenceSession } = await ort();
  return InferenceSession.create(modelPath, {
    intraOpNumThreads: INTRA_OP_THREADS,
    interOpNumThreads: 1,
    graphOptimizationLevel: "all",
    ...(SPIN_CONFIG && { extra: SPIN_CONFIG }),
    // The CPU is always listed last, so a step the GPU can't run falls back to it.
    executionProviders: [...providers.filter((p) => p !== "cpu"), "cpu"] as never,
    ...extra,
  });
}

const sessionKey = (modelPath: string, providers?: ProviderSpec[]) =>
  `${modelPath}|${JSON.stringify(providers ?? ["cpu"])}`;

function getSession(modelPath: string, missingMessage: string, providers?: ProviderSpec[]): Promise<InferenceSession> {
  const key = sessionKey(modelPath, providers);
  const hit = sessions.get(key);
  if (hit) {
    if (hit.timer) clearTimeout(hit.timer);
    hit.timer = null;
    return hit.session;
  }
  const session = (async () => {
    if (!existsSync(modelPath)) throw new Error(missingMessage);
    if (!providers?.some((p) => p !== "cpu")) return createSession(modelPath, []);
    try {
      return await createSession(modelPath, providers);
    } catch (err) {
      // A backend that passed the self-test can stop loading (a driver update); the CPU gives the
      // same answers, only slower.
      log.warn(
        `[inference] Couldn't load ${modelPath} on the GPU, using the CPU: ${(err as Error).message.split("\n")[0]}`,
      );
      return createSession(modelPath, []);
    }
  })();
  const entry: SessionEntry = { session, timer: null };
  sessions.set(key, entry);
  // A failed load isn't cached, so the next call retries (the file may have just arrived).
  session.catch(() => {
    if (sessions.get(key) === entry) sessions.delete(key);
  });
  return session;
}

// Jobs never overlap, so arming this after each one can't unload a session mid-run.
function armIdleUnload(modelPath: string, providers?: ProviderSpec[]): void {
  const key = sessionKey(modelPath, providers);
  const entry = sessions.get(key);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => releaseSessionKey(key), IDLE_UNLOAD_MS);
  entry.timer.unref?.();
}

function releaseSessionKey(key: string): void {
  const entry = sessions.get(key);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  sessions.delete(key);
  entry.session.then((s) => s.release()).catch(() => {});
}

/** Every session of this model file, on any backend. */
function releaseSession(modelPath: string): void {
  for (const key of [...sessions.keys()]) if (key.startsWith(`${modelPath}|`)) releaseSessionKey(key);
}

/** Every output of one run, in session.outputNames order. */
async function runOutputs(
  session: InferenceSession,
  input: Float32Array,
  dims: number[],
  hooks: RunHooks,
  label: string,
): Promise<Tensor[]> {
  const { Tensor } = await ort();
  const tensor = new Tensor("float32", input, dims);
  hooks.runStarted(label);
  try {
    const results = await session.run({ [session.inputNames[0]]: tensor });
    return session.outputNames.map((name) => results[name]);
  } finally {
    hooks.runEnded();
  }
}

async function run(
  session: InferenceSession,
  input: Float32Array,
  dims: number[],
  hooks: RunHooks,
  label: string,
): Promise<Tensor> {
  return (await runOutputs(session, input, dims, hooks, label))[0];
}

// ---------------------------------------------------------------------------------------------
// CLIP-family image encoders
// ---------------------------------------------------------------------------------------------
// The maths (normalization, detector decoding, crop geometry) is in @lifer/shared's imagePrep,
// so the phone prepares photos the same way; this file decodes and resizes with sharp.

// A grayscale file decodes to one channel; the tensor loops expect three.
function toRgb(data: Buffer, channels: number): Buffer {
  if (channels === 3) return data;
  if (channels !== 1) throw new Error(`Unexpected ${channels}-channel image`);
  const out = Buffer.alloc(data.length * 3);
  for (let i = 0; i < data.length; i++) out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = data[i];
  return out;
}

/** The whole photo resized/cropped to 224x224, exactly as the stored vectors were computed. */
export async function preprocessImage(bytes: ImageData): Promise<Float32Array> {
  const { data, info } = await openImage(bytes)
    .rotate()
    .resize(CLIP_INPUT_SIZE, CLIP_INPUT_SIZE, { fit: "cover" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return clipTensor(toRgb(data, info.channels));
}

async function embedTensor(target: EmbedTarget, floats: Float32Array, hooks: RunHooks): Promise<Float32Array> {
  const session = await getSession(target.modelPath, target.missingMessage, target.providers);
  const out = await run(session, floats, [1, 3, CLIP_INPUT_SIZE, CLIP_INPUT_SIZE], hooks, "embed");
  return l2Normalize(out.data as Float32Array);
}

// ---------------------------------------------------------------------------------------------
// Animal detection (YOLOv8n, COCO)
// ---------------------------------------------------------------------------------------------

// A card crop is a framing shown at a glance, so it gets more breathing room than the tight crop.
const CARD_CROP_PADDING_FRACTION = 0.3;
export { MIN_CARD_CROP_PERCENT };

/** Letterboxes an image into a gray-padded 640x640 canvas (ultralytics' preprocessing), returning
 * [0,1] CHW floats and how to map boxes back. width and height are the upright size. */
async function letterbox(
  bytes: ImageData,
  width: number,
  height: number,
): Promise<{ floats: Float32Array; scale: number; padX: number; padY: number }> {
  const { scale, newWidth, newHeight, padX, padY } = letterboxGeometry(width, height);
  const { data, info } = await openImage(bytes)
    .rotate()
    .resize(newWidth, newHeight, { fit: "fill" })
    .extend({
      top: padY,
      bottom: DETECT_SIZE - newHeight - padY,
      left: padX,
      right: DETECT_SIZE - newWidth - padX,
      background: { r: 114, g: 114, b: 114 },
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { floats: unitTensor(toRgb(data, info.channels)), scale, padX, padY };
}

/** laplacianVariance of each box (in the photo's pixel space), on one greyscale decode. */
async function boxDetail(
  bytes: ImageData,
  size: { width: number; height: number },
  boxes: Detection["box"][],
): Promise<number[]> {
  const { scale, width, height } = detailGeometry(size);
  const { data } = await openImage(bytes)
    .rotate()
    .resize(width, height, { fit: "fill" })
    .removeAlpha()
    .toColourspace("b-w")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return boxes.map((b) => laplacianVariance(data, width, height, b.map((v) => v * scale) as Detection["box"]));
}

/** The animal detector (MegaDetector v6, RT-DETR) has two outputs, logits and boxes; the basic
 *  one has a single YOLO tensor. */
const isAnimalDetector = (session: InferenceSession) => session.outputNames.length === 2;

/** The photo squashed to 640x640 (how the animal detector was trained), as [0,1] CHW floats. */
async function squashed(bytes: ImageData): Promise<Float32Array> {
  const { data, info } = await openImage(bytes)
    .rotate()
    .resize(DETECT_SIZE, DETECT_SIZE, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return unitTensor(toRgb(data, info.channels));
}

/** One pass over an encoded image (the photo, or one tile of it at `offset`). Returns the subject
 * candidates mapped into the photo's space, plus the presence reading. */
async function detectPass(
  session: InferenceSession,
  bytes: ImageData,
  size: { width: number; height: number },
  offset: Rect | null,
  hooks: RunHooks,
): Promise<DetectionPass> {
  const offsetX = offset?.left ?? 0;
  const offsetY = offset?.top ?? 0;
  const shift = (d: Detection): Detection => ({
    ...d,
    box: [d.box[0] + offsetX, d.box[1] + offsetY, d.box[2] + offsetX, d.box[3] + offsetY],
  });
  let read: DetectionPass;
  if (isAnimalDetector(session)) {
    const [logits, boxes] = await runOutputs(
      session,
      await squashed(bytes),
      [1, 3, DETECT_SIZE, DETECT_SIZE],
      hooks,
      "detect",
    );
    read = readAnimalDetector(logits.data as Float32Array, boxes.data as Float32Array, size);
  } else {
    const { floats, ...geometry } = await letterbox(bytes, size.width, size.height);
    const out = await run(session, floats, [1, 3, DETECT_SIZE, DETECT_SIZE], hooks, "detect");
    read = readYolo(out.data as Float32Array, out.dims, size, geometry);
  }
  return { detections: read.detections.map(shift), presence: read.presence };
}

// Each tile is re-encoded in the photo's own format; the photo is decoded once for all tiles.
async function encodeTiles(bytes: ImageData, tiles: Rect[]): Promise<Uint8Array[]> {
  const format = (await openImage(bytes).metadata()).format;
  const { data, info } = await openImage(bytes).rotate().raw().toBuffer({ resolveWithObject: true });
  const raw = { raw: { width: info.width, height: info.height, channels: info.channels } };
  return Promise.all(
    tiles.map(async (tile) => {
      const cut = sharp(data, raw).extract(tile);
      try {
        return await cut.toFormat(format as keyof FormatEnum).toBuffer();
      } catch {
        return await sharp(data, raw).extract(tile).png().toBuffer();
      }
    }),
  );
}

async function detect(
  bytes: ImageData,
  detectorPath: string,
  hooks: RunHooks,
  providers?: ProviderSpec[],
): Promise<DetectionOutcome> {
  const session = await getSession(detectorPath, "The animal detector model is missing", providers);
  try {
    const size = await originalSize(bytes);
    return await detectSubject(size, isAnimalDetector(session), {
      wholePass: () => detectPass(session, bytes, size, null, hooks),
      tilePasses: async (tiles) => {
        const tileBytes = await encodeTiles(bytes, tiles);
        const passes: DetectionPass[] = [];
        for (let i = 0; i < tiles.length; i++)
          passes.push(await detectPass(session, tileBytes[i], tiles[i], tiles[i], hooks));
        return passes;
      },
      detail: (boxes) => boxDetail(bytes, size, boxes),
    });
  } finally {
    armIdleUnload(detectorPath, providers);
  }
}

// Detection is the slowest step and the same photo is detected several times during an import,
// so results are remembered by content hash.
const DETECTION_MEMO_SIZE = 200;
const detectionMemo = new Map<string, DetectionOutcome>();

function rememberDetection(key: string, outcome: DetectionOutcome): void {
  detectionMemo.set(key, outcome);
  if (detectionMemo.size > DETECTION_MEMO_SIZE) detectionMemo.delete(detectionMemo.keys().next().value!);
}

/** Upright pixel size of the original photo (orientations 5-8 are stored a quarter turn off). */
async function originalSize(bytes: ImageData): Promise<{ width: number; height: number }> {
  const meta = await openImage(bytes).metadata();
  const turned = (meta.orientation ?? 1) >= 5;
  return { width: (turned ? meta.height : meta.width) ?? 0, height: (turned ? meta.width : meta.height) ?? 0 };
}

/** A square card crop centered on the subject, as percentages of the photo's width (the crop
 * editor's format). */
export function cardCropFor(outcome: DetectionOutcome): CardCrop | null {
  if (!outcome.box) return null;
  const [x1, y1, x2, y2] = outcome.box;
  const { width, height } = outcome;
  const boxWidth = x2 - x1;
  const boxHeight = y2 - y1;
  const centerX = x1 + boxWidth / 2;
  const centerY = y1 + boxHeight / 2;
  const maxSquare = Math.min(width, height);
  const minPx = (MIN_CARD_CROP_PERCENT / 100) * width;
  const sizePx = Math.min(Math.max(Math.max(boxWidth, boxHeight) * (1 + CARD_CROP_PADDING_FRACTION), minPx), maxSquare);
  const left = Math.min(Math.max(centerX - sizePx / 2, 0), width - sizePx);
  const top = Math.min(Math.max(centerY - sizePx / 2, 0), height - sizePx);
  return { x: (left / width) * 100, y: (top / width) * 100, size: (sizePx / width) * 100 };
}

// The crop is cut from the full-resolution photo and resized once, with no JPEG re-encode between.
async function cropTensor(bytes: ImageData, rect: Rect): Promise<Float32Array> {
  const { data, info } = await openImage(bytes)
    .rotate()
    .extract(rect)
    .resize(CLIP_INPUT_SIZE, CLIP_INPUT_SIZE, { fit: "cover" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return clipTensor(toRgb(data, info.channels));
}

async function analyze(req: Extract<InferenceRequest, { op: "analyze" }>, hooks: RunHooks): Promise<AnalyzeResult> {
  const bytes = "bytes" in req.image ? req.image.bytes : await decodableInput(req.image.path);
  const needsDetection =
    req.presence || req.cardCrop || !!req.subject || !!req.frame || req.targets.some((t) => t.crop || t.maskSubject);

  let outcome: DetectionOutcome | null = null;
  let cropRect: Rect | null = null;
  if (needsDetection) {
    const memo = req.key ? detectionMemo.get(req.key) : undefined;
    try {
      if (memo) outcome = memo;
      else {
        outcome = await detect(bytes, req.detectorPath, hooks, req.detectorProviders);
        if (req.key) rememberDetection(req.key, outcome);
      }
      if (req.targets.some((t) => t.crop) && outcome.box) cropRect = subjectCropRect(outcome);
    } catch {
      // Best effort: without a detection the photo is matched whole.
      outcome = null;
      cropRect = null;
    }
  }

  let fullFrame: Float32Array | null = null;
  const fullFrameTensor = async () => (fullFrame ??= await preprocessImage(bytes));
  let cropFloats: Promise<Float32Array> | null = null;

  const vectors: AnalyzeResult["vectors"] = [];
  for (const target of req.targets) {
    try {
      let floats: Float32Array;
      if (target.maskSubject) {
        const bg = outcome && backgroundBox(outcome);
        if (!bg) throw new Error("No background to read");
        floats = await maskedTensor(bytes, bg, outcome!);
      } else if (target.crop && cropRect) floats = await (cropFloats ??= cropTensor(bytes, cropRect));
      else floats = await fullFrameTensor();
      vectors.push(await embedTensor(target, floats, hooks));
    } catch (err) {
      vectors.push({ error: (err as Error).message });
    } finally {
      armIdleUnload(target.modelPath, target.providers);
    }
  }

  return {
    vectors,
    presence: req.presence ? (outcome?.presence ?? null) : null,
    cardCrop: req.cardCrop && outcome ? cardCropFor(outcome) : null,
    subjectUnsure: needsDetection ? (outcome?.unsure ?? true) : null,
    ...(req.frame ? { frame: await photoFrame(bytes, outcome) } : {}),
  };
}

// The background vector needs the animal to leave this much of the frame, or there's nothing to read.
const BACKGROUND_MAX_SUBJECT_SHARE = 0.6;
// Greyed out a little past the box, so the animal's edges don't count as background.
const BACKGROUND_MASK_PADDING = 0.1;
const LIGHT_SAMPLE_SIZE = 64;

/** The subject box as fractions of the upright photo, padded for masking, or null when there's no
 *  box or it leaves too little background. */
function backgroundBox(outcome: DetectionOutcome): [number, number, number, number] | null {
  if (!outcome.box || outcome.width < 1 || outcome.height < 1) return null;
  const [x1, y1, x2, y2] = outcome.box;
  const share = ((x2 - x1) * (y2 - y1)) / (outcome.width * outcome.height);
  if (share > BACKGROUND_MAX_SUBJECT_SHARE) return null;
  const padX = (x2 - x1) * BACKGROUND_MASK_PADDING;
  const padY = (y2 - y1) * BACKGROUND_MASK_PADDING;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return [
    clamp((x1 - padX) / outcome.width),
    clamp((y1 - padY) / outcome.height),
    clamp((x2 + padX) / outcome.width),
    clamp((y2 + padY) / outcome.height),
  ];
}

/** The whole photo as the stored vectors see it (224 px, centre cover crop), with the box filled
 *  with CLIP's mean colour, which normalizes to zero. */
async function maskedTensor(
  bytes: ImageData,
  box: [number, number, number, number],
  size: { width: number; height: number },
): Promise<Float32Array> {
  const { data, info } = await openImage(bytes)
    .rotate()
    .resize(CLIP_INPUT_SIZE, CLIP_INPUT_SIZE, { fit: "cover" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const rgb = toRgb(data, info.channels);
  // Where the cover crop put the photo: scaled to cover, then centred.
  const { scale, offX, offY } = coverCrop(size.width, size.height);
  const px = (f: number, side: number, off: number) =>
    Math.min(CLIP_INPUT_SIZE, Math.max(0, Math.round(f * side * scale - off)));
  const [left, top] = [px(box[0], size.width, offX), px(box[1], size.height, offY)];
  const [right, bottom] = [px(box[2], size.width, offX), px(box[3], size.height, offY)];
  const fill = CLIP_MEAN.map((m) => Math.round(m * 255));
  for (let y = top; y < bottom; y++)
    for (let x = left; x < right; x++) for (let c = 0; c < 3; c++) rgb[(y * CLIP_INPUT_SIZE + x) * 3 + c] = fill[c];
  return clipTensor(rgb);
}

/** Light stats of a small downscale of the whole photo (see PhotoFrame). */
export function lightStats(rgb: Uint8Array): PhotoFrame["light"] {
  const n = rgb.length / 3;
  let luma = 0;
  let warmth = 0;
  let highlights = 0;
  let shadows = 0;
  let saturation = 0;
  for (let i = 0; i < n; i++) {
    const r = rgb[i * 3];
    const g = rgb[i * 3 + 1];
    const b = rgb[i * 3 + 2];
    const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    luma += l;
    warmth += (r - b) / 255;
    if (l > 0.9) highlights++;
    if (l < 0.1) shadows++;
    const max = Math.max(r, g, b);
    if (max > 0) saturation += (max - Math.min(r, g, b)) / max;
  }
  const round = (v: number) => Math.round((v / Math.max(1, n)) * 1000) / 1000;
  return {
    luma: round(luma),
    warmth: round(warmth),
    highlights: round(highlights),
    shadows: round(shadows),
    saturation: round(saturation),
  };
}

async function photoFrame(bytes: ImageData, outcome: DetectionOutcome | null): Promise<PhotoFrame> {
  const size = outcome ?? (await originalSize(bytes));
  const { data, info } = await openImage(bytes)
    .rotate()
    .resize(LIGHT_SAMPLE_SIZE, LIGHT_SAMPLE_SIZE, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const box = outcome?.box ?? null;
  const frac = (v: number, side: number) => Math.round(Math.min(1, Math.max(0, v / side)) * 10000) / 10000;
  const fractions = (b: [number, number, number, number]): [number, number, number, number] => [
    frac(b[0], size.width),
    frac(b[1], size.height),
    frac(b[2], size.width),
    frac(b[3], size.height),
  ];
  return {
    box: box && fractions(box),
    boxes: (outcome?.boxes ?? []).map(fractions),
    unsure: outcome?.unsure ?? true,
    confidence: Math.round((outcome?.confidence ?? 0) * 1000) / 1000,
    aspect: size.width / Math.max(1, size.height),
    light: lightStats(toRgb(data, info.channels)),
  };
}

// ---------------------------------------------------------------------------------------------
// Scene segmentation (UperNet ConvNeXt-tiny, ADE20K): a class per pixel
// ---------------------------------------------------------------------------------------------

const SCENE_INPUT_SIZE = 512;
const IMAGENET_MEAN = [0.485, 0.456, 0.406];
const IMAGENET_STD = [0.229, 0.224, 0.225];

async function scene(req: Extract<InferenceRequest, { op: "scene" }>, hooks: RunHooks): Promise<SceneResult> {
  const bytes = "bytes" in req.image ? req.image.bytes : await decodableInput(req.image.path);
  // Squashed rather than cropped, so the edges of the frame count too.
  const { data, info } = await openImage(bytes)
    .rotate()
    .resize(SCENE_INPUT_SIZE, SCENE_INPUT_SIZE, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const rgb = toRgb(data, info.channels);
  const session = await getSession(req.modelPath, req.missingMessage);
  try {
    const dims = [1, 3, SCENE_INPUT_SIZE, SCENE_INPUT_SIZE];
    const out = await run(session, normalizedTensor(rgb, IMAGENET_MEAN, IMAGENET_STD), dims, hooks, "scene");
    return summarizeScene(out.data as Uint8Array, rgb);
  } finally {
    armIdleUnload(req.modelPath);
  }
}

// ---------------------------------------------------------------------------------------------
// CLIP text encoder (@huggingface/transformers ships the tokenizer and the paired text model)
// ---------------------------------------------------------------------------------------------

interface TextModel {
  tokenizer: PreTrainedTokenizer;
  textModel: CLIPTextModelWithProjection;
}
let textModel: { key: string; model: Promise<TextModel>; timer: ReturnType<typeof setTimeout> | null } | null = null;

// Everything the text encoder loads, relative to its revision's cache folder.
const TEXT_MODEL_FILES = ["config.json", "tokenizer.json", "tokenizer_config.json", "onnx/text_model_quantized.onnx"];

export function isTextCachePopulated(cacheDir: string): boolean {
  return existsSync(cacheDir) && readdirSync(cacheDir).length > 0;
}

function getTextModel(spec: TextModelSpec, allowDownload: boolean): Promise<TextModel> {
  // Never auto-downloads on ordinary use: the model is an opt-in download (Settings > Offline Data).
  if (!allowDownload && !isTextCachePopulated(spec.cacheDir)) throw new Error(spec.missingMessage);
  const key = `${spec.modelId}@${spec.revision}:${spec.cacheDir}`;
  if (textModel && textModel.key === key) {
    if (textModel.timer) clearTimeout(textModel.timer);
    textModel.timer = null;
    return textModel.model;
  }
  releaseText();
  const model = (async () => {
    const { AutoTokenizer, CLIPTextModelWithProjection, env } = await import("@huggingface/transformers");
    env.cacheDir = spec.cacheDir;
    // A cached revision loads from its folder: the library's tokenizer lookup ignores `revision`
    // and would otherwise go to the network (or fail offline) for a file that's already here.
    const revisionDir = path.join(spec.cacheDir, spec.modelId, spec.revision);
    const cached = TEXT_MODEL_FILES.every((f) => existsSync(path.join(revisionDir, f)));
    const source = cached ? revisionDir : spec.modelId;
    const [tokenizer, loaded] = await Promise.all([
      AutoTokenizer.from_pretrained(source, { revision: spec.revision }),
      CLIPTextModelWithProjection.from_pretrained(source, {
        revision: spec.revision,
        // The int8 file installs have always used, on the CPU like the image models.
        device: "cpu",
        dtype: "q8",
        // "all", like the image models: its fused int8 attention lands closest to the
        // full-precision model (0.990 cosine on average, 0.971 worst), where the onnxruntime 1.14
        // vectors of clip-vit-l14-text-v1 averaged 0.887. The level changes the vectors, so
        // changing it needs a new TEXT_MODEL_VERSION and a backfill of species_text_embeddings.
        session_options: { graphOptimizationLevel: "all", intraOpNumThreads: INTRA_OP_THREADS, interOpNumThreads: 1 },
      }),
    ]);
    return { tokenizer, textModel: loaded };
  })();
  const entry = { key, model, timer: null };
  textModel = entry;
  model.catch(() => {
    if (textModel === entry) textModel = null;
  });
  return model;
}

function armTextIdleUnload(): void {
  if (!textModel) return;
  if (textModel.timer) clearTimeout(textModel.timer);
  textModel.timer = setTimeout(releaseText, IDLE_UNLOAD_MS);
  textModel.timer.unref?.();
}

function releaseText(): void {
  const entry = textModel;
  textModel = null;
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  entry.model.then(({ textModel: m }) => m.dispose()).catch(() => {});
}

async function embedTexts(req: Extract<InferenceRequest, { op: "text" }>, hooks: RunHooks): Promise<Float32Array[]> {
  try {
    const { tokenizer, textModel: model } = await getTextModel(req.model, req.allowDownload);
    const out: Float32Array[] = [];
    for (const text of req.texts) {
      const inputs = tokenizer(text, { padding: true, truncation: true });
      hooks.runStarted("text");
      let output: { text_embeds: { data: ArrayLike<number> } };
      try {
        output = await model(inputs);
      } finally {
        hooks.runEnded();
      }
      out.push(l2Normalize(output.text_embeds.data));
    }
    return out;
  } finally {
    armTextIdleUnload();
  }
}

// ---------------------------------------------------------------------------------------------
// Probe: one model on one backend, for the hardware self-test
// ---------------------------------------------------------------------------------------------

/** A fixed input with photo-like variety, the same on every machine. */
function probeInput(dims: number[]): Float32Array {
  const input = new Float32Array(dims.reduce((a, b) => a * b, 1));
  for (let i = 0; i < input.length; i++) input[i] = Math.sin(i * 0.37) * 1.5;
  return input;
}

async function probe(req: Extract<InferenceRequest, { op: "probe" }>, hooks: RunHooks): Promise<ProbeResult> {
  // Not cached with the sessions in use, and no CPU fallback: a backend under test may fail or misbehave.
  const session = await createSession(req.modelPath, req.providers, { logSeverityLevel: 3 });
  try {
    const input = probeInput(req.dims);
    let out: Tensor | null = null;
    for (let i = 0; i < 2; i++) out = await run(session, input, req.dims, hooks, "probe");
    const times: number[] = [];
    for (let i = 0; i < req.runs; i++) {
      const start = performance.now();
      out = await run(session, input, req.dims, hooks, "probe");
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    return {
      probe: true,
      ms: times[Math.floor(times.length / 2)],
      vector: l2Normalize(Float32Array.from(out!.data as Float32Array)),
    };
  } finally {
    await session.release().catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------------------------

export async function handleRequest(req: InferenceRequest, hooks: RunHooks): Promise<InferenceResult> {
  switch (req.op) {
    case "analyze":
      return analyze(req, hooks);
    case "text":
      return embedTexts(req, hooks);
    case "probe":
      return probe(req, hooks);
    case "scene":
      return scene(req, hooks);
    case "warm": {
      // Each best effort: a model that isn't downloaded simply isn't warmed.
      for (const m of [...req.models, ...(req.detector ? [req.detector] : [])]) {
        if (!existsSync(m.modelPath)) continue;
        await getSession(m.modelPath, "missing", m.providers).catch(() => {});
        armIdleUnload(m.modelPath, m.providers);
      }
      if (req.text && isTextCachePopulated(req.text.cacheDir)) {
        await getTextModel(req.text, false).catch(() => {});
        armTextIdleUnload();
      }
      return null;
    }
    case "release":
      if (req.modelPath) releaseSession(req.modelPath);
      else {
        for (const key of [...sessions.keys()]) releaseSessionKey(key);
        releaseText();
      }
      return null;
  }
}

/** Buffers to hand over instead of copy when posting a result back. */
export function transferablesOf(result: InferenceResult): ArrayBuffer[] {
  if (!result || "labels" in result) return [];
  const vectors = Array.isArray(result) ? result : "probe" in result ? [result.vector] : result.vectors;
  const out: ArrayBuffer[] = [];
  for (const v of vectors) if (v instanceof Float32Array && v.buffer instanceof ArrayBuffer) out.push(v.buffer);
  return out;
}

function lowerPriority(): void {
  try {
    os.setPriority(BACKGROUND_NICE);
  } catch {
    // Not allowed here (a locked-down container): models run at the API's priority.
  }
}

// Serve requests only when started by inference.ts, not in a test runner's own worker thread.
export const WORKER_MARKER = "lifer-inference-worker";
if (process.send && process.env.LIFER_INFERENCE_CHILD === WORKER_MARKER) {
  // A separate process, for a GPU runtime that needs its own library path (inference.ts).
  const send = (msg: WorkerMessage) => process.send!(msg);
  process.on("message", async (msg: { id: number; request: InferenceRequest }) => {
    const hooks: RunHooks = {
      runStarted: (label) => send({ type: "run-start", id: msg.id, label }),
      runEnded: () => send({ type: "run-end", id: msg.id }),
    };
    try {
      send({ type: "result", id: msg.id, result: await handleRequest(msg.request, hooks) });
    } catch (err) {
      send({ type: "error", id: msg.id, message: (err as Error)?.message ?? String(err) });
    }
  });
  // Exits with the API: a leftover process would hold the GPU.
  process.on("disconnect", () => process.exit(0));
  lowerPriority();
  send({ type: "ready" });
} else if (parentPort && (workerData as { marker?: string } | null)?.marker === WORKER_MARKER) {
  const port = parentPort;
  // Linux sets priority per thread, so this lowers only this one and the model threads it starts.
  // Elsewhere it would lower the whole API, so the worker thread keeps the API's priority there.
  if (process.platform === "linux") lowerPriority();
  port.on("message", async (msg: { id: number; request: InferenceRequest }) => {
    const hooks: RunHooks = {
      runStarted: (label) => port.postMessage({ type: "run-start", id: msg.id, label } satisfies WorkerMessage),
      runEnded: () => port.postMessage({ type: "run-end", id: msg.id } satisfies WorkerMessage),
    };
    try {
      const result = await handleRequest(msg.request, hooks);
      port.postMessage({ type: "result", id: msg.id, result } satisfies WorkerMessage, transferablesOf(result));
    } catch (err) {
      port.postMessage({
        type: "error",
        id: msg.id,
        message: (err as Error)?.message ?? String(err),
      } satisfies WorkerMessage);
    }
  });
  port.postMessage({ type: "ready" } satisfies WorkerMessage);
}
