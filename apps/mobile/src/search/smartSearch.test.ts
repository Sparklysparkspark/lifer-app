import { describe, expect, it } from "vitest";
import { migratedDb } from "../store/testDb";
import { DEFAULT_SETTINGS } from "../store/settings";
import type { HubApi } from "../sync/hubApi";
import type { ModelFs } from "./modelDownload";
import { SmartSearch } from "./smartSearch";
import { unit } from "./vectorTestUtil";

describe("smart search", () => {
  it("loads the new text encoder after the hub changes model", async () => {
    let version = "clip-v1";
    const fs: ModelFs = {
      prepare: async () => undefined,
      size: async () => 1,
      fetchRange: async () => 206,
      sha256: async () => version,
      rename: async () => undefined,
      remove: async () => undefined,
      clear: async () => undefined,
    };
    const api = {
      get: async (p: string) =>
        p.endsWith("/model/text")
          ? {
              available: true,
              textModelVersion: version,
              files: [{ name: "encoder", size: 1, sha256: version, url: "/api/x" }],
            }
          : { imageModelVersion: version, dimension: 768, items: [], removed: [], last: null, next: null },
      target: (p: string) => ({ url: `https://hub/api${p}`, headers: {} }),
    } as unknown as HubApi;
    const loaded: string[] = [];
    const smart = new SmartSearch({
      db: await migratedDb(),
      fs,
      api: () => api,
      settings: () => ({ ...DEFAULT_SETTINGS, smartSearch: true }),
      metered: async () => false,
      loadEmbedder: async () => (
        loaded.push(version),
        { embedTexts: async (t) => t.map(() => unit([1])), release: async () => undefined }
      ),
    });
    await smart.refresh();
    await smart.search("heron");
    version = "clip-v2";
    await smart.refresh();
    await smart.search("heron");
    expect(loaded).toEqual(["clip-v1", "clip-v2"]);
  });
});
