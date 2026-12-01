// Offline identification for a paired phone: the hub's active suggestion model and the YOLOv8n
// detector, plus the reference vectors of every species on the installed checklists and the
// person's own, so a photo gets species suggestions with no signal. Off until the person asks for
// the download (a 300 MB model); not offered on phones under 4 GB of memory.
import {
  EMBED_PIPELINE_VERSION,
  EMBEDDING_MODEL_VERSION,
  CLIP_SPACE,
  ID_SPACE,
  rankCandidates,
  type SpeciesSuggestion,
} from "@lifer/shared";
import type { Db } from "../store/db";
import type { Settings } from "../store/settings";
import type { HubApi } from "../sync/hubApi";
import {
  ensureModel,
  loadModelState,
  modelBytes,
  removeModel,
  type Manifest,
  type ModelFs,
  type ModelSpec,
} from "../search/modelDownload";
import { photoVectors, type Models, type Pixels } from "./pipeline";
import {
  candidateEntries,
  clearRefs,
  loadRefState,
  loadStored,
  projected,
  refStats,
  regionAtPoint,
  syncReferences,
  type RefMatrix,
  type Scorer,
} from "./refStore";

export const IMAGE_MODEL: ModelSpec = {
  manifestPath: "/companion/v1/model/image",
  key: "id.model",
  version: (m) => String(m.modelVersion),
};

/** Suggestions shown: the top pick and up to four more. */
const LIMIT = 5;
/** Below this the model and the candidates don't fit beside the app (about 600 MB at peak). */
export const MIN_MEMORY = 4 * 1024 ** 3;
/** The session and candidates are let go this long after the last photo. */
const IDLE_MS = 60_000;

export type IdPhase =
  "unsupported" | "off" | "idle" | "downloading" | "syncing" | "waiting" | "ready" | "unavailable" | "error";

export interface IdStatus {
  phase: IdPhase;
  /** Bytes downloaded, or species fetched, so far. */
  done: number;
  total: number;
  /** The model and detector on the phone. */
  modelBytes: number;
  /** What the hub's model would take, once known: for the download offer. */
  offerBytes: number | null;
  species: number;
  refBytes: number;
}

export interface Identification {
  suggestions: SpeciesSuggestion[];
  vectors: [Float32Array, Float32Array];
  modelVersion: string;
  regionKey: string | null;
  /** Milliseconds for the vectors (decode, detect, two embeddings) and for the ranking. */
  ms: { vectors: number; rank: number };
}

export interface PhotoMeta {
  takenAt: Date | null;
  lat: number | null;
  lon: number | null;
}

export interface IdDeps {
  db: Db;
  fs: ModelFs;
  api: () => HubApi | null;
  settings: () => Settings;
  metered: () => Promise<boolean>;
  /** Total memory of the phone in bytes, or null when the system won't say. */
  memory: () => number | null;
  pixels: Pixels & { release(): void };
  loadModels: () => Promise<Models & Scorer & { release(): Promise<void> }>;
  idleMs?: number;
}

export const spaceOf = (modelVersion: string) => (modelVersion === EMBEDDING_MODEL_VERSION ? CLIP_SPACE : ID_SPACE);

export class OfflineId {
  private snapshot: IdStatus = {
    phase: "idle",
    done: 0,
    total: 0,
    modelBytes: 0,
    offerBytes: null,
    species: 0,
    refBytes: 0,
  };
  private listeners = new Set<() => void>();
  private usable: string | null = null;
  private running: Promise<void> | null = null;
  private stopRequested = false;
  private models: Promise<Models & Scorer & { release(): Promise<void> }> | null = null;
  private candidates: Promise<RefMatrix> | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly d: IdDeps) {}

  getStatus = (): IdStatus => this.snapshot;
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private set(patch: Partial<IdStatus>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** Unknown memory counts as enough: unknown is not none. */
  get supported(): boolean {
    const m = this.d.memory();
    return m === null || m >= MIN_MEMORY;
  }

  /** Whether a photo can be matched on the phone right now. */
  get ready(): boolean {
    return this.usable !== null;
  }

  private allowed = async () => !(this.d.settings().offlineIdWifiOnly && (await this.d.metered()));

  /** Reads what is already on the phone. */
  async load(): Promise<void> {
    const [model, refs, stats] = await Promise.all([
      loadModelState(this.d.db, IMAGE_MODEL),
      loadRefState(this.d.db),
      refStats(this.d.db),
    ]);
    const on = this.d.settings().offlineId && this.supported;
    this.usable = on && model?.complete && refs?.complete && refs.modelVersion === model.version ? model.version : null;
    this.set({
      phase: !this.supported ? "unsupported" : !on ? "off" : this.usable ? "ready" : "idle",
      modelBytes: await modelBytes(this.d.db, this.d.fs, IMAGE_MODEL),
      species: stats.species,
      refBytes: stats.bytes,
    });
  }

  /** Asks the hub what the download would be, for the offer. Quiet when it can't say. */
  async probe(): Promise<void> {
    const api = this.d.api();
    if (!api || this.snapshot.offerBytes !== null || !this.supported) return;
    try {
      const m = await api.get<Manifest>(IMAGE_MODEL.manifestPath, 10_000);
      if (!m.available || m.pipelineVersion !== EMBED_PIPELINE_VERSION) return this.set({ offerBytes: 0 });
      this.set({ offerBytes: m.files.reduce((n, f) => n + f.size, 0) });
    } catch {
      // Offline: the offer shows without a size.
    }
  }

  /** Brings the model and the species up to date. One run at a time; a wait for Wi-Fi is just a wait. */
  async refresh(): Promise<void> {
    const api = this.d.api();
    if (!this.supported) return this.set({ phase: "unsupported" });
    if (!this.d.settings().offlineId) return this.set({ phase: "off" });
    if (!api || this.running) return;
    this.stopRequested = false;
    this.running = this.update(api).finally(() => (this.running = null));
    return this.running;
  }

  private async update(api: HubApi): Promise<void> {
    try {
      const manifest = await api.get<Manifest>(IMAGE_MODEL.manifestPath);
      // A hub whose photo preparation differs from this app's would give vectors that don't compare.
      if (manifest.available && manifest.pipelineVersion !== EMBED_PIPELINE_VERSION) {
        this.usable = null;
        return this.set({ phase: "unavailable" });
      }
      const result = await ensureModel(
        {
          db: this.d.db,
          fs: this.d.fs,
          api,
          allowed: this.allowed,
          stopped: () => this.stopRequested,
          onProgress: (done, total) => this.set({ phase: "downloading", done, total }),
        },
        IMAGE_MODEL,
        manifest,
      );
      const bytes = await modelBytes(this.d.db, this.d.fs, IMAGE_MODEL);
      if (result !== "ready") {
        this.usable = null;
        return this.set({ phase: result === "stopped" ? "off" : result, modelBytes: bytes });
      }
      const version = IMAGE_MODEL.version(manifest);
      if (this.usable !== version) this.dropLoaded();
      this.set({ phase: this.usable === version ? "ready" : "syncing", done: 0, total: 0, modelBytes: bytes });
      const refs = await syncReferences(
        {
          db: this.d.db,
          api,
          allowed: async () => !this.stopRequested && (await this.allowed()),
          onProgress: (done, total) => this.usable !== version && this.set({ done, total }),
        },
        version,
      );
      if (refs.changed > 0) this.candidates = null;
      const stats = await refStats(this.d.db);
      this.usable = refs.complete && !this.stopRequested ? version : null;
      this.set({
        phase: this.usable ? "ready" : this.stopRequested ? "off" : "waiting",
        species: stats.species,
        refBytes: stats.bytes,
      });
    } catch {
      this.set({ phase: this.usable ? "ready" : "error" });
    }
  }

  private dropLoaded(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const models = this.models;
    this.models = null;
    this.candidates = null;
    void models?.then((m) => m.release()).catch(() => undefined);
    try {
      this.d.pixels.release();
    } catch {
      // nothing held
    }
  }

  private armIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.dropLoaded(), this.d.idleMs ?? IDLE_MS);
  }

  /** Suggestions for one photo. Throws when the phone can't match it (no model, out of memory). */
  async identify(uri: string, meta: PhotoMeta): Promise<Identification> {
    const version = this.usable;
    if (!version) throw new Error("Offline identification isn't ready");
    if (this.idle) clearTimeout(this.idle);
    try {
      let t = Date.now();
      this.models ??= this.d.loadModels();
      this.candidates ??= loadStored(this.d.db);
      const models = await this.models;
      const { vectors } = await photoVectors(this.d.pixels, models, uri);
      const vectorMs = Date.now() - t;
      t = Date.now();
      const regionKey =
        meta.lat !== null && meta.lon !== null ? await regionAtPoint(this.d.db, meta.lat, meta.lon) : null;
      const stored = await this.candidates;
      const p = projected(stored, vectors, await models.dots(stored, vectors));
      const entries = await candidateEntries(this.d.db, p.species, regionKey);
      const suggestions = rankCandidates(
        entries,
        new Map(),
        p.frames,
        LIMIT,
        meta.takenAt,
        spaceOf(version),
        null,
        false,
      );
      return {
        suggestions,
        vectors,
        modelVersion: version,
        regionKey,
        ms: { vectors: vectorMs, rank: Date.now() - t },
      };
    } catch (e) {
      // A failed load (memory, a broken file) is tried afresh next time.
      this.dropLoaded();
      throw e;
    } finally {
      this.armIdle();
    }
  }

  /** Stops a download and drops the model and every stored species. The caller turns the setting off. */
  async remove(): Promise<void> {
    this.stopRequested = true;
    this.usable = null;
    this.dropLoaded();
    // A download in flight finishes its chunk first, so nothing is written after the folder goes.
    await this.running?.catch(() => undefined);
    await removeModel(this.d.db, this.d.fs, IMAGE_MODEL);
    await clearRefs(this.d.db);
    this.set({ phase: "off", done: 0, total: 0, modelBytes: 0, species: 0, refBytes: 0 });
  }
}
