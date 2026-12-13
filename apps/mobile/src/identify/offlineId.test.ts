import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EMBED_PIPELINE_VERSION } from "@lifer/shared";
import { migratedDb } from "../store/testDb";
import { DEFAULT_SETTINGS, type Settings } from "../store/settings";
import type { ModelFs } from "../search/modelDownload";
import { encodeVector, unit } from "../search/vectorTestUtil";
import type { HubApi } from "../sync/hubApi";
import { MIN_MEMORY, OfflineId } from "./offlineId";
import { dotsInJs, type RefMatrix } from "./refStore";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const ENCODER = Buffer.from("encoder bytes");
const DETECTOR = Buffer.from("detector bytes");

function world(o: { pipeline?: number; memory?: number | null; metered?: boolean } = {}) {
  let modelVersion = "bioclip-2-v1";
  let onPost = () => undefined as void;
  const files = new Map<string, Buffer>();
  const bodies: Record<string, Buffer> = { encoder: ENCODER, detector: DETECTOR };
  const fs: ModelFs = {
    prepare: async () => undefined,
    size: async (n) => files.get(n)?.length ?? null,
    fetchRange: async (target, from, to, name) => {
      const body = bodies[target.url.split("/").pop()!].subarray(from, to + 1);
      files.set(name, Buffer.concat([from === 0 ? Buffer.alloc(0) : (files.get(name) ?? Buffer.alloc(0)), body]));
      return 206;
    },
    sha256: async (n) => sha(files.get(n)!),
    rename: async (a, b) => (files.set(b, files.get(a)!), void files.delete(a)),
    remove: async (n) => void files.delete(n),
    clear: async () => files.clear(),
  };
  const manifest = () => ({
    available: true,
    space: "id",
    modelVersion,
    pipelineVersion: o.pipeline ?? EMBED_PIPELINE_VERSION,
    files: Object.entries(bodies).map(([name, b]) => ({
      name,
      size: b.length,
      sha256: sha(b),
      url: `/api/companion/v1/model/image/${name}`,
    })),
  });
  const species = ["Aa a", "Bb b"].map((name, k) => ({
    name,
    hash: "h",
    commonName: null,
    genus: name.split(" ")[0],
    family: null,
    order: null,
    taxonClass: "aves",
    refLicense: null,
    ref: encodeVector(unit(k === 0 ? [1, 0] : [0, 1])),
    gallery: [],
    galleryLicenses: [],
    text: null,
  }));
  const api = {
    get: async (p: string) =>
      p.endsWith("/model/image")
        ? manifest()
        : { space: "id", modelVersion, species: species.map((s) => ({ name: s.name, hash: s.hash })) },
    post: async () => (onPost(), { modelVersion, items: species }),
    target: (p: string) => ({ url: `https://hub/api${p}`, headers: {} }),
  } as unknown as HubApi;
  let settings: Settings = { ...DEFAULT_SETTINGS, offlineId: true };
  return {
    files,
    upgrade: (v: string, hook: () => void) => ((modelVersion = v), (onPost = hook)),
    set: (patch: Partial<Settings>) => (settings = { ...settings, ...patch }),
    deps: async () => ({
      db: await migratedDb(),
      fs,
      api: () => api,
      settings: () => settings,
      metered: async () => o.metered ?? false,
      memory: () => (o.memory === undefined ? 6 * 1024 ** 3 : o.memory),
      pixels: {
        size: async () => ({ width: 300, height: 200 }),
        read: async (_u: string, _r: unknown, w: number, h: number) => new Uint8Array(w * h * 3),
        release: () => undefined,
      },
      loadModels: async () => ({
        detect: async () => ({ data: new Float32Array(84 * 4), dims: [1, 84, 4] }),
        embed: async () => unit([0.1, 1]),
        dots: async (m: RefMatrix, f: ArrayLike<number>[]) => dotsInJs(m, f),
        release: async () => undefined,
      }),
    }),
  };
}

describe("offline identification", () => {
  it("downloads the model and the species, then matches a photo on the phone", async () => {
    const w = world();
    const id = new OfflineId(await w.deps());
    await id.refresh();
    expect(id.getStatus()).toMatchObject({ phase: "ready", species: 2, modelBytes: ENCODER.length + DETECTOR.length });
    expect(w.files.get("encoder")).toEqual(ENCODER);
    const r = await id.identify("file:///p.jpg", { takenAt: null, lat: null, lon: null });
    expect(r.suggestions[0].scientific_name).toBe("Bb b");
    expect(r.modelVersion).toBe("bioclip-2-v1");
    await id.remove();
    expect(id.ready).toBe(false);
    expect(id.getStatus()).toMatchObject({ phase: "off", species: 0, modelBytes: 0 });
    expect(w.files.size).toBe(0);
  });

  it("off until asked, waits for Wi-Fi when told to, and refuses a hub that prepares photos differently", async () => {
    const w = world({ metered: true });
    w.set({ offlineId: false });
    const id = new OfflineId(await w.deps());
    await id.refresh();
    expect(id.getStatus().phase).toBe("off");
    w.set({ offlineId: true });
    await id.refresh();
    expect(id.getStatus().phase).toBe("waiting");
    const other = new OfflineId(await world({ pipeline: EMBED_PIPELINE_VERSION + 1 }).deps());
    await other.refresh();
    expect(other.getStatus().phase).toBe("unavailable");
  });

  it("isn't offered under 4 GB of memory; unknown memory counts as enough", async () => {
    const small = new OfflineId(await world({ memory: MIN_MEMORY - 1 }).deps());
    await small.refresh();
    expect(small.getStatus().phase).toBe("unsupported");
    expect(new OfflineId(await world({ memory: null }).deps()).supported).toBe(true);
  });

  it("stops answering while a new model's species are still coming in", async () => {
    const w = world();
    const id = new OfflineId(await w.deps());
    await id.refresh();
    let readyMidSync: boolean | null = null;
    w.upgrade("bioclip-2-v2", () => void (readyMidSync ??= id.ready));
    await id.refresh();
    expect(readyMidSync).toBe(false);
    const r = await id.identify("file:///p.jpg", { takenAt: null, lat: null, lon: null });
    expect(r.modelVersion).toBe("bioclip-2-v2");
  });

  it("can't match before it's ready", async () => {
    const id = new OfflineId(await world().deps());
    await expect(id.identify("file:///p.jpg", { takenAt: null, lat: null, lon: null })).rejects.toThrow();
  });
});
