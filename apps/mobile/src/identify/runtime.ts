// The device side of on-phone matching: the hub's int8 image model and the YOLOv8n detector on
// onnxruntime's CPU execution provider (the desktop's own files), and pixels from the image-pixels
// native module (EXIF orientation, high-quality resampling, no re-encode).
import { requireNativeModule } from "expo-modules-core";
import { InferenceSession, Tensor } from "onnxruntime-react-native";
import { CLIP_INPUT_SIZE, DETECT_SIZE, type CropRect } from "@lifer/shared";
import type { Models, Pixels } from "./pipeline";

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

export interface LoadedModels extends Models {
  release(): Promise<void>;
}

const CPU: InferenceSession.SessionOptions = { executionProviders: ["cpu"], graphOptimizationLevel: "all" };

async function first(session: InferenceSession, input: Float32Array, side: number) {
  const out = await session.run({ [session.inputNames[0]]: new Tensor("float32", input, [1, 3, side, side]) });
  return out[session.outputNames[0]];
}

export async function loadModels(encoderPath: string, detectorPath: string): Promise<LoadedModels> {
  const encoder = await InferenceSession.create(encoderPath, CPU);
  let detector: InferenceSession;
  try {
    detector = await InferenceSession.create(detectorPath, CPU);
  } catch (e) {
    await encoder.release();
    throw e;
  }
  return {
    async detect(input) {
      const t = await first(detector, input, DETECT_SIZE);
      return { data: t.data as Float32Array, dims: t.dims };
    },
    async embed(input) {
      return Float32Array.from((await first(encoder, input, CLIP_INPUT_SIZE)).data as Float32Array);
    },
    async release() {
      await Promise.all([encoder.release(), detector.release()]);
    },
  };
}
