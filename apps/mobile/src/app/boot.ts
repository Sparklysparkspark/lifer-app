import { transportFor, loadHub, saveHub, forgetHub, secureKv } from "../connection";
import { expoMediaFs, freeDiskBytes, isMetered, mediaDirs } from "../media/expoMedia";
import { MediaService } from "../media/service";
import { File } from "expo-file-system";
import { Image } from "expo-image";
import { Platform } from "react-native";
import { setIdleGate } from "../sync/yield";
import * as Device from "expo-device";
import { expoModelFs, modelFilePath, modelFsIn } from "../search/modelFs";
import { OfflineId } from "../identify/offlineId";
import { SmartSearch } from "../search/smartSearch";
import { openDb } from "../store/expoDb";
import { DEFAULT_SETTINGS } from "../store/settings";
import type { Boot, Live } from "./AppContext";

// Background sync waits for an idle moment between frames (a transition or scroll is not one), at most 1.5 s.
setIdleGate(() => new Promise((resolve) => requestIdleCallback(() => resolve(), { timeout: 1500 })));

/** Opens the database and reads the saved pairing: local reads only, no network at launch. */
export async function bootApp(): Promise<Boot> {
  const dev =
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- dev tooling stays out of release bundles
    typeof __DEV__ !== "undefined" && __DEV__ ? (require("../dev/fakeHub") as typeof import("../dev/fakeHub")) : null;
  const db = await openDb();
  // An unreadable secure store means unpaired, never a crash.
  const hub = await loadHub(secureKv).catch(() => null);
  const live: Live = { settings: DEFAULT_SETTINGS, api: null };
  // Grid thumbnails stay decoded in memory, so a tile that mounts (a pinch to another column count, a scroll
  // back) draws on its first frame instead of blank. 400 px thumbnails are about 0.4 MB decoded.
  // iOS only: expo-image has no configureCache on Android, where Glide sizes its own memory cache.
  if (Platform.OS === "ios") Image.configureCache({ maxMemoryCost: 300 * 1024 * 1024 });
  const media = new MediaService(
    {
      db,
      fs: dev ? dev.withFakeMedia(expoMediaFs) : expoMediaFs,
      dirs: mediaDirs(),
      target: (path) => live.api!.target(path),
      now: Date.now,
      settings: () => live.settings,
      metered: isMetered,
      freeBytes: freeDiskBytes,
    },
    () => live.api !== null,
  );
  await media.load();
  const smart = new SmartSearch({
    db,
    fs: expoModelFs,
    api: () => live.api,
    settings: () => live.settings,
    metered: isMetered,
    // The runtime loads on the first query, not at launch.
    loadEmbedder: async () =>
      (await import("../search/textEmbedder")).loadTextEmbedder(
        modelFilePath("encoder"),
        await new File(`file://${modelFilePath("tokenizer")}`).text(),
      ),
  });
  const offlineId = new OfflineId({
    db,
    fs: modelFsIn("identify"),
    api: () => live.api,
    settings: () => live.settings,
    metered: isMetered,
    memory: () => Device.totalMemory,
    // The native module and the runtime load on the first photo, not at launch.
    pixels: {
      size: async (uri) => (await import("../identify/runtime")).nativePixels.size(uri),
      read: async (uri, rect, w, h) => (await import("../identify/runtime")).nativePixels.read(uri, rect, w, h),
      release: () => void import("../identify/runtime").then((r) => r.nativePixels.release()),
    },
    loadModels: async () =>
      (await import("../identify/runtime")).loadModels(
        modelFilePath("encoder", "identify"),
        modelFilePath("detector", "identify"),
      ),
  });
  return {
    db,
    media,
    smart,
    offlineId,
    live,
    hub,
    transport: dev ? dev.withFakeHub(transportFor) : transportFor,
    saveHub: (p) => saveHub(secureKv, p),
    forgetHub: () => forgetHub(secureKv),
  };
}
