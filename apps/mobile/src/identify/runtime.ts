// The device side of on-phone matching: the hub's int8 image model and the YOLOv8n detector on
// onnxruntime's CPU execution provider (the desktop's own files), and pixels from the image-pixels
// native module (EXIF orientation, high-quality resampling, no re-encode).
import { requireNativeModule } from "expo-modules-core";
import { InferenceSession, Tensor } from "onnxruntime-react-native";
import { CLIP_INPUT_SIZE, DETECT_SIZE, type CropRect } from "@lifer/shared";
import { VECTOR_DIM } from "../search/vectorStore";
import { dotGraph, queryMatrix } from "./dotGraph";
import type { Models, Pixels } from "./pipeline";
import { BLOCK_ROWS, type Scorer } from "./refStore";

interface NativePixels {
  size(uri: string): Promise<{ width: number; height: number }>;
  read(uri: string, rect: CropRect | null, width: number, height: number): Promise<Uint8Array>;
  release(): void;
}

const native = () => requireNativeModule<NativePixels>("ImagePixels");

export const nativePixels: Pixels & { release(): void } = {
  size: (uri) => native().size(uri),
  read: (uri, rect, width, height) => native().read(uri, rect, width, height),
  release: () => native().release(),
};

export interface LoadedModels extends Models, Scorer {
  release(): Promise<void>;
}

const CPU: InferenceSession.SessionOptions = { executionProviders: ["cpu"], graphOptimizationLevel: "all" };

async function first(session: InferenceSession, input: Float32Array, side: number) {
  const out = await session.run({ [session.inputNames[0]]: new Tensor("float32", input, [1, 3, side, side]) });
  return out[session.outputNames[0]];
}

/** dotsInJs (refStore.ts) in onnxruntime, bit for bit, block by block (dotGraph.ts): a block's widened copy is 12 MB where the whole
 *  store's would be 200 MB. */
export async function loadScorer(): Promise<Scorer & { release(): Promise<void> }> {
  const session = await InferenceSession.create(dotGraph(VECTOR_DIM), CPU);
  return {
    async dots(m, frames) {
      const k = frames.length;
      const q = new Tensor("float64", queryMatrix(frames, VECTOR_DIM), [VECTOR_DIM, k]);
      const out = new Float32Array(m.rows * k);
      for (let b = 0; b < m.blocks.length; b++) {
        const block = m.blocks[b];
        const r = await session.run({ m: new Tensor("float16", block, [block.length / VECTOR_DIM, VECTOR_DIM]), q });
        out.set(r.dots.data as Float64Array, b * BLOCK_ROWS * k);
      }
      return out;
    },
    release: () => session.release(),
  };
}

export async function loadModels(encoderPath: string, detectorPath: string): Promise<LoadedModels> {
  const encoder = await InferenceSession.create(encoderPath, CPU);
  let detector: InferenceSession;
  let scorer: Awaited<ReturnType<typeof loadScorer>>;
  try {
    detector = await InferenceSession.create(detectorPath, CPU);
  } catch (e) {
    await encoder.release();
    throw e;
  }
  try {
    scorer = await loadScorer();
  } catch (e) {
    await Promise.all([encoder.release(), detector.release()]);
    throw e;
  }
  return {
    dots: scorer.dots,
    async detect(input) {
      const t = await first(detector, input, DETECT_SIZE);
      return { data: t.data as Float32Array, dims: t.dims };
    },
    async embed(input) {
      return Float32Array.from((await first(encoder, input, CLIP_INPUT_SIZE)).data as Float32Array);
    },
    async release() {
      await Promise.all([encoder.release(), detector.release(), scorer.release()]);
    },
  };
}
