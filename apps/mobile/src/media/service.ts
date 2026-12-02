// What screens talk to: photos by id, from disk when saved and from the hub when not, never
// blocking. Saved copies are remembered in memory so a grid cell knows its picture synchronously.
import type { Db } from "../store/db";
import { featuredPhotoIds } from "../store/library";
import { SPECIES_SQL } from "../store/marks";
import { toCrop, type Crop } from "../photos/crop";
import {
  cached,
  clearKind,
  downloadsAllowed,
  dropStaleSquares,
  enforceThumbCap,
  fetchFull,
  fetchMedia,
  forgetMedia,
  mediaPath,
  referenceId,
  showcaseMissing,
  squareId,
  touch,
  type FullResult,
  type MediaDeps,
  type MediaKind,
  type SquareKind,
} from "./cache";
import { settled } from "../sync/yield";
import { MediaQueue } from "./queue";

type Listener = (path: string) => void;

/** Downloads from the hub at once, all kinds together: its phone listener refuses a phone's ninth connection
 *  (429), and sync needs room too. */
export const MEDIA_SLOTS = 4;

export class MediaService {
  private known = new Map<string, string>();
  private watchers = new Map<string, Set<Listener>>();
  private queue: MediaQueue;
  private done = 0;
  private meteredAt = 0;
  private meteredNow = false;
  private running = false;
  private squares = new Map<string, Promise<string | null>>();
  private free = MEDIA_SLOTS;
  private waiting: Array<() => void> = [];
  /** Reference pictures (species not photographed yet) and background saving wait behind the person's own photos. */
  private waitingLow: Array<() => void> = [];

  constructor(
    private readonly d: MediaDeps,
    /** Whether a hub is paired and answering; without one nothing is requested. */
    private readonly hasHub: () => boolean,
  ) {
    this.queue = new MediaQueue((id) => this.fetchThumb(id));
    this.queue.subscribe((id, path) => this.set("thumb", id, path));
  }

  /** Remembers every saved thumbnail and display copy, so the first screen and the viewer paint with no waiting. */
  async load(): Promise<void> {
    const rows = await this.d.db.all<{ photo_id: string; kind: MediaKind; path: string }>(
      "SELECT photo_id, kind, path FROM media WHERE kind IN ('thumb', 'view', 'phone')",
    );
    for (const r of rows) this.known.set(`${r.kind}:${r.photo_id}`, mediaPath(this.d, r.kind, r.photo_id));
  }

  /** Runs one hub download within MEDIA_SLOTS; `low` ones go only when no own photo is waiting. */
  private async slot<T>(job: () => Promise<T>, low = false): Promise<T> {
    // A woken waiter checks again: a new download may have taken the slot first.
    while (this.free === 0 || (low && this.waiting.length > 0))
      await new Promise<void>((resolve) => (low ? this.waitingLow : this.waiting).push(resolve));
    this.free--;
    try {
      return await job();
    } finally {
      this.free++;
      (this.waiting.shift() ?? this.waitingLow.shift())?.();
    }
  }

  private set(kind: MediaKind, id: string, path: string): void {
    this.known.set(`${kind}:${id}`, path);
    this.watchers.get(`${kind}:${id}`)?.forEach((l) => l(path));
  }

  private async allowed(): Promise<boolean> {
    if (this.d.now() - this.meteredAt > 30_000) {
      this.meteredNow = await this.d.metered();
      this.meteredAt = this.d.now();
    }
    return downloadsAllowed({ settings: this.d.settings, metered: async () => this.meteredNow });
  }

  private async fetchThumb(id: string): Promise<string> {
    if (!this.hasHub() || !(await this.allowed())) throw new Error("not now");
    const path = await this.slot(() => fetchMedia(this.d, "thumb", id), id.startsWith("ref~"));
    if (++this.done % 100 === 0) void enforceThumbCap(this.d).catch(() => undefined);
    return path;
  }

  /** The saved thumbnail's path, or null. Asks for it to be fetched when it is not saved. */
  thumb(id: string): string | null {
    const path = this.known.get(`thumb:${id}`) ?? null;
    if (!path) this.queue.request(id);
    return path;
  }

  /** The saved thumbnail's path, or null, without asking for it: for warming the image cache ahead of need. */
  thumbSaved(id: string): string | null {
    return this.known.get(`thumb:${id}`) ?? null;
  }

  /** The folder saved thumbnails are in, for a native grid that reads them itself (file names: mediaPath). */
  get thumbDir(): string {
    return this.d.dirs.thumb;
  }

  /** Tells the cell when its picture arrives. */
  watch(id: string, fn: Listener): () => void {
    const key = `thumb:${id}`;
    const set = this.watchers.get(key) ?? new Set();
    set.add(fn);
    this.watchers.set(key, set);
    return () => {
      set.delete(fn);
      this.queue.cancel(id);
    };
  }

  /** The 2048 px copy for the viewer: the showcase's, a recent one, or a fresh one. Null when not reachable.
   *  `fresh` drops the saved copy first, for one the system purged or that will not draw. */
  async display(id: string, fresh = false): Promise<string | null> {
    if (fresh)
      for (const kind of ["phone", "view"] as const) {
        this.known.delete(`${kind}:${id}`);
        await forgetMedia(this.d, kind, id);
      }
    for (const kind of ["phone", "view"] as const) {
      const have = await cached(this.d, kind, id);
      if (have) {
        void touch(this.d, kind, id);
        this.known.set(`${kind}:${id}`, have);
        return have;
      }
    }
    if (!this.hasHub() || !(await this.allowed())) return null;
    try {
      const path = await this.slot(() => fetchMedia(this.d, "view", id), id.startsWith("ref~"));
      this.known.set(`view:${id}`, path);
      return path;
    } catch {
      return null;
    }
  }

  /** The display copy's path if it is known to be saved, with no waiting, so a page opens sharp from its first frame.
   *  An evicted file can still be listed here: the viewer's draw failure asks display(id, true) again. */
  displayNow(id: string): string | null {
    return this.known.get(`phone:${id}`) ?? this.known.get(`view:${id}`) ?? null;
  }

  /**
   * The hub's square cut of a featured photo (1024 px, the user's crop), kept in the showcase.
   * Null when it is not saved and cannot be fetched now: the caller shows the cropped thumbnail.
   * Shares MEDIA_SLOTS, so a fast scroll through a long list does not flood the hub.
   */
  async square(kind: SquareKind, owner: string, photoId: string, crop: Crop | null): Promise<string | null> {
    const id = squareId(kind, owner, photoId, crop);
    const have = await cached(this.d, "phone", id);
    if (have) return have;
    if (!this.hasHub()) return null;
    const pending = this.squares.get(id);
    if (pending) return pending;
    const job = (async () => {
      if (!(await this.allowed())) return null;
      try {
        const path = await this.slot(() => fetchMedia(this.d, "phone", id));
        await dropStaleSquares(this.d, kind, owner, id);
        return path;
      } catch {
        return null;
      }
    })().finally(() => this.squares.delete(id));
    this.squares.set(id, job);
    return job;
  }

  /** Whether the display copy is already on the phone (a full-screen open will not need the network). */
  hasDisplay = async (id: string): Promise<boolean> =>
    !!(await cached(this.d, "phone", id)) || !!(await cached(this.d, "view", id));

  /** View full size: streamed from the hub, kept an hour. Never kept in the showcase. */
  full(id: string): Promise<FullResult> {
    if (!this.hasHub()) return Promise.resolve({ ok: false, reason: "offline" });
    return fetchFull(this.d, id);
  }

  /** Downloads the showcase: Featured and cover photos not yet saved. One run at a time; resumes where it stopped. */
  async fillShowcase(onProgress?: (left: number) => void): Promise<void> {
    if (this.running || !this.hasHub()) return;
    this.running = true;
    try {
      const { ids } = await showcaseMissing(this.d, await featuredPhotoIds(this.d.db));
      for (let i = 0; i < ids.length; i++) {
        if (!this.hasHub() || !(await this.allowed())) break;
        onProgress?.(ids.length - i);
        await settled();
        await this.slot(() => fetchMedia(this.d, "phone", ids[i]), true).catch(() => undefined);
      }
      // The card squares of photographed species, so the Collection stays sharp offline.
      const cards = await this.d.db.all<{
        scientific_name: string;
        cover: string;
        crop_x: number | null;
        crop_y: number | null;
        crop_size: number | null;
      }>(
        `SELECT scientific_name, cover, crop_x, crop_y, crop_size FROM (${SPECIES_SQL}) WHERE cover IS NOT NULL AND photos > 0`,
      );
      for (const c of cards) {
        if (!this.hasHub()) break;
        await settled();
        await this.square(
          "species",
          referenceId(c.scientific_name).slice(4),
          c.cover,
          toCrop(c.crop_x, c.crop_y, c.crop_size),
        );
      }
      onProgress?.(0);
    } finally {
      this.running = false;
    }
  }

  async clear(kind: "thumbs" | "showcase"): Promise<void> {
    if (kind === "showcase") await clearKind(this.d, "phone");
    else {
      await clearKind(this.d, "thumb");
      await clearKind(this.d, "view");
    }
    const gone = kind === "showcase" ? ["phone:"] : ["thumb:", "view:"];
    for (const k of [...this.known.keys()]) if (gone.some((g) => k.startsWith(g))) this.known.delete(k);
  }

  /** How many showcase photos are still to be saved, and how many it holds in all. */
  async showcaseStatus(): Promise<{ missing: number; total: number }> {
    const { ids, total } = await showcaseMissing(this.d, await featuredPhotoIds(this.d.db));
    return { missing: ids.length, total };
  }

  trim = (): Promise<number> => enforceThumbCap(this.d);

  get db(): Db {
    return this.d.db;
  }
}
