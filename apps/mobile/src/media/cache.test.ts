import { describe, expect, it } from "vitest";
import { migratedDb } from "../store/testDb";
import { DEFAULT_SETTINGS, type Settings } from "../store/settings";
import { applyCaptureChanges } from "../store/library";
import {
  FULL_LIFETIME_MS,
  MediaHttpError,
  cached,
  clearKind,
  downloadsAllowed,
  enforceThumbCap,
  fetchFull,
  fetchMedia,
  planEviction,
  galleryReferenceId,
  hubPath,
  mediaPath,
  referenceId,
  squareId,
  showcaseMissing,
  ESTIMATED_SHOWCASE_BYTES,
  pruneShowcase,
  saveShowcase,
  showcaseEstimates,
  usage,
  type MediaDeps,
  type MediaFs,
} from "./cache";
import { MediaQueue } from "./queue";
import { MEDIA_SLOTS, MediaService } from "./service";

async function setup(over: Partial<Settings> = {}, fsOver: Partial<MediaFs> = {}) {
  const db = await migratedDb();
  const files = new Map<string, number>();
  let clock = 1_000_000;
  const fs: MediaFs = {
    download: async (t, path) => (files.set(path, 100), 100),
    remove: async (p) => void files.delete(p),
    ensureDir: async () => undefined,
    ...fsOver,
  };
  const deps: MediaDeps = {
    db,
    fs,
    dirs: { thumb: "/c/thumb", view: "/c/view", phone: "/d/showcase", full: "/c/full" },
    target: (p) => ({ url: `https://hub/api${p}`, headers: {} }),
    now: () => clock,
    settings: () => ({ ...DEFAULT_SETTINGS, ...over }),
    metered: async () => false,
  };
  return { db, deps, files, tick: (ms: number) => (clock += ms) };
}

describe("eviction", () => {
  it("removes least recently used first until under the cap", () => {
    const rows = [
      { photo_id: "a", kind: "thumb" as const, bytes: 40, last_used: 3 },
      { photo_id: "b", kind: "thumb" as const, bytes: 40, last_used: 1 },
      { photo_id: "c", kind: "thumb" as const, bytes: 40, last_used: 2 },
    ];
    expect(planEviction(rows, 80).map((r) => r.photo_id)).toEqual(["b"]);
    expect(planEviction(rows, 0)).toHaveLength(3);
    expect(planEviction(rows, 1000)).toEqual([]);
  });

  it("enforces the cap on thumbnails only and deletes the files", async () => {
    const { deps, files, tick } = await setup();
    for (const id of ["a", "b", "c"]) {
      await fetchMedia(deps, "thumb", id);
      tick(10);
    }
    await fetchMedia(deps, "phone", "showcase1");
    expect(await enforceThumbCap(deps, 250)).toHaveLength(1);
    expect(files.has("/c/thumb/a.img")).toBe(false);
    expect(files.has("/d/showcase/showcase1.webp")).toBe(true);
    expect(await usage(deps.db)).toMatchObject({ thumb: 200, phone: 100 });
  });

  it("removes the copy it planned to, not another kind of the same photo", async () => {
    const { deps, tick } = await setup();
    await fetchMedia(deps, "thumb", "a");
    tick(10);
    await fetchMedia(deps, "view", "a");
    tick(10);
    await fetchMedia(deps, "thumb", "a");
    expect((await enforceThumbCap(deps, 150)).map((r) => r.kind)).toEqual(["view"]);
    expect(await cached(deps, "view", "a")).toBeNull();
    expect(await cached(deps, "thumb", "a")).not.toBeNull();
  });
});

describe("downloads", () => {
  it("finds a saved copy in today's folders after iOS moved the app's container", async () => {
    const { deps } = await setup();
    await fetchMedia(deps, "thumb", "a");
    const moved = { ...deps, dirs: { ...deps.dirs, thumb: "/new-container/thumb" } };
    expect(await cached(moved, "thumb", "a")).toBe("/new-container/thumb/a.img");
    const service = new MediaService(moved, () => true);
    await service.load();
    expect(service.thumb("a")).toBe("/new-container/thumb/a.img");
  });

  it("is MR14: Wi-Fi only refuses a metered connection", async () => {
    const { deps } = await setup({ wifiOnly: true });
    expect(await downloadsAllowed({ ...deps, metered: async () => true })).toBe(false);
    expect(await downloadsAllowed(deps)).toBe(true);
    expect(
      await downloadsAllowed({ settings: () => ({ ...DEFAULT_SETTINGS, wifiOnly: false }), metered: async () => true }),
    ).toBe(true);
  });

  it("serves a cached copy without downloading again, and records nothing for a failed download", async () => {
    let calls = 0;
    const { deps } = await setup({}, { download: async () => (calls++, Promise.reject(new Error("net"))) });
    await expect(fetchMedia(deps, "thumb", "x")).rejects.toThrow();
    expect(await usage(deps.db)).toEqual({ thumb: 0, phone: 0, full: 0 });
    const ok = await setup();
    await fetchMedia(ok.deps, "thumb", "x");
    const spy = ok.deps.fs.download;
    ok.deps.fs.download = async (...a) => (calls++, spy(...a));
    calls = 0;
    await fetchMedia(ok.deps, "thumb", "x");
    expect(calls).toBe(0);
  });

  it("full size lives an hour, then is purged by the next request", async () => {
    const { deps, files, tick } = await setup();
    expect((await fetchFull(deps, "p1")).ok).toBe(true);
    tick(FULL_LIFETIME_MS + 1);
    await fetchFull(deps, "p2");
    expect(files.has("/c/full/p1.jpg")).toBe(false);
    expect(files.has("/c/full/p2.jpg")).toBe(true);
  });

  it("tells offline from unavailable for full size", async () => {
    const off = await setup({}, { download: async () => Promise.reject(new Error("net")) });
    expect(await fetchFull(off.deps, "p")).toEqual({ ok: false, reason: "offline" });
    const gone = await setup({}, { download: async () => Promise.reject(new MediaHttpError(409)) });
    expect(await fetchFull(gone.deps, "p")).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("showcase", () => {
  const cap = (id: string, name: string, rating: number | null, photo = `p-${id}`) => ({
    id,
    deletedAt: null,
    hiddenAt: null,
    scientificName: name,
    takenAt: "2026-01-01T00:00:00Z",
    tags: [],
    qualityRating: rating,
    locationLabel: null,
    regionId: null,
    photo: { id: photo, width: 1, height: 1, kind: "image" },
  });

  it("is one cover per species plus Featured, minus what is already saved", async () => {
    const { deps, db } = await setup();
    await applyCaptureChanges(db, [cap("1", "A a", 3), cap("2", "A a", 5), cap("3", "B b", null)], []);
    await fetchMedia(deps, "phone", "p-2");
    const plan = await showcaseMissing(deps, ["p-feat"]);
    expect(plan.total).toBe(3);
    expect(plan.ids.sort()).toEqual(["p-3", "p-feat"]);
  });

  it("can be limited to Featured and cleared", async () => {
    const { deps, db } = await setup({ showcaseScope: "featured" });
    await applyCaptureChanges(db, [cap("1", "A a", 3)], []);
    expect((await showcaseMissing(deps, ["f"])).ids).toEqual(["f"]);
    await fetchMedia(deps, "phone", "f");
    await clearKind(deps, "phone");
    expect((await usage(db)).phone).toBe(0);
  });
});

describe("showcase sizes", () => {
  const cap = (id: string, name: string, photo = `p-${id}`, rating: number | null = null) => ({
    id,
    deletedAt: null,
    hiddenAt: null,
    scientificName: name,
    takenAt: `2026-01-0${id}T00:00:00Z`,
    tags: [],
    qualityRating: rating,
    locationLabel: null,
    regionId: null,
    photo: { id: photo, width: 1, height: 1, kind: "image" },
  });

  it("asks the hub for the large copy or the original, each under its own file name", () => {
    expect(hubPath("phone", "abc")).toBe("/photos/abc/phone");
    expect(hubPath("phone", "abc", "large")).toBe("/photos/abc/large");
    expect(hubPath("phone", "abc", "full")).toBe("/photos/abc/full");
    const d = { dirs: { thumb: "/t", view: "/v", phone: "/p", full: "/f" } };
    expect(mediaPath(d, "phone", "abc")).toBe("/p/abc.webp");
    expect(mediaPath(d, "phone", "abc", "large")).toBe("/p/abc.large.webp");
    expect(mediaPath(d, "phone", "abc", "full")).toBe("/p/abc.full.jpg");
  });

  it("swaps a copy only once the new size is saved, and keeps the old one when the download fails", async () => {
    let fail = false;
    const { deps, files } = await setup(
      { showcaseSize: "large" },
      { download: async (_t, path) => (fail ? Promise.reject(new Error("net")) : (files.set(path, 300), 300)) },
    );
    await applyCaptureChanges(deps.db, [cap("1", "A a")], []);
    await fetchMedia(deps, "phone", "p-1");
    expect((await showcaseMissing(deps, [])).ids).toEqual(["p-1"]);
    fail = true;
    await expect(saveShowcase(deps, "p-1", "large")).rejects.toThrow();
    expect(files.has("/d/showcase/p-1.webp")).toBe(true);
    expect(files.has("/d/showcase/p-1.large.webp")).toBe(false);
    expect(await cached(deps, "phone", "p-1")).toBe("/d/showcase/p-1.webp");
    fail = false;
    expect(await saveShowcase(deps, "p-1", "large")).toBe("/d/showcase/p-1.large.webp");
    expect([...files.keys()]).toEqual(["/d/showcase/p-1.large.webp"]);
    expect(await cached(deps, "phone", "p-1")).toBe("/d/showcase/p-1.large.webp");
    expect((await showcaseMissing(deps, [])).ids).toEqual([]);
    expect((await usage(deps.db)).phone).toBe(300);
  });

  it("counts every choice and uses measured sizes once enough copies are saved", async () => {
    const { deps } = await setup();
    await applyCaptureChanges(deps.db, [cap("1", "A a"), cap("2", "A a"), cap("3", "B b")], []);
    const est = await showcaseEstimates(deps, ["p-2", "p-feat"]);
    expect(est.counts).toEqual({ featured: 2, best: 3, all: 4 });
    expect(est.perPhoto).toEqual(ESTIMATED_SHOWCASE_BYTES);
    for (let i = 0; i < 20; i++) await saveShowcase(deps, `x${i}`, "full");
    await fetchMedia(deps, "phone", "sq~species~A_a~p-1~centre");
    expect((await showcaseEstimates(deps, [])).perPhoto).toEqual({ ...ESTIMATED_SHOWCASE_BYTES, full: 100 });
  });

  it("every photo is the whole library, newest after covers and Featured, never hidden photos or videos", async () => {
    const { deps } = await setup({ showcaseScope: "all" });
    await applyCaptureChanges(
      deps.db,
      [cap("1", "A a"), cap("2", "B b"), cap("3", "B b"), { ...cap("4", "B b"), hiddenAt: "2026-02-01T00:00:00Z" }],
      [],
    );
    await applyCaptureChanges(
      deps.db,
      [{ ...cap("5", "C c"), photo: { id: "v-5", width: 1, height: 1, kind: "video" } }],
      [],
    );
    const { ids } = await showcaseMissing(deps, []);
    expect(ids).not.toContain("p-4");
    expect(ids).not.toContain("v-5");
    expect(ids).toContain("p-2");
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("narrowing drops photos left out, never the squares", async () => {
    const { deps, files } = await setup();
    await fetchMedia(deps, "phone", "keep");
    await saveShowcase(deps, "gone", "large");
    await fetchMedia(deps, "phone", "sq~species~A_a~p-1~centre");
    expect(await pruneShowcase(deps, ["keep"])).toEqual(["gone"]);
    expect(files.has("/d/showcase/gone.large.webp")).toBe(false);
    expect(files.size).toBe(2);
  });
});

describe("filling the showcase", () => {
  const featured = async (db: Awaited<ReturnType<typeof migratedDb>>, ids: string[]) =>
    applyCaptureChanges(
      db,
      ids.map((id, i) => ({
        id: `c${i}`,
        deletedAt: null,
        hiddenAt: null,
        scientificName: "A a",
        takenAt: "2026-01-01T00:00:00Z",
        tags: [],
        qualityRating: 5,
        locationLabel: null,
        regionId: null,
        photo: { id, width: 1, height: 1, kind: "image" },
      })),
      [],
    );

  it("stops when the phone is nearly full, keeping what it has", async () => {
    const { deps, files } = await setup({ showcaseScope: "all" });
    await featured(deps.db, ["a", "b"]);
    const media = new MediaService({ ...deps, freeBytes: () => 10 * 1024 ** 2 }, () => true);
    await media.fillShowcase();
    expect(files.size).toBe(0);
    await new MediaService({ ...deps, freeBytes: () => null }, () => true).fillShowcase();
    expect(files.has("/d/showcase/a.webp")).toBe(true);
  });

  it("saves screen size when the hub cannot make the larger one and the phone has none", async () => {
    const { deps, files } = await setup(
      { showcaseScope: "all", showcaseSize: "full" },
      {
        download: async (t, path) =>
          t.url.endsWith("/full") ? Promise.reject(new MediaHttpError(409)) : (files.set(path, 100), 100),
      },
    );
    await featured(deps.db, ["a"]);
    const media = new MediaService(deps, () => true);
    await media.fillShowcase();
    expect(files.has("/d/showcase/a.webp")).toBe(true);
    expect(await media.showcaseStatus()).toMatchObject({ missing: 1 });
  });

  it("opens a kept original as full size offline, and never shares it", async () => {
    const { deps } = await setup();
    await saveShowcase(deps, "a", "full");
    await fetchMedia(deps, "view", "a");
    const media = new MediaService(deps, () => false);
    expect(await media.full("a")).toEqual({ ok: true, path: "/d/showcase/a.full.jpg" });
    expect(await media.display("a")).toBe("/d/showcase/a.full.jpg");
    expect(await media.shareable("a")).toBe("/c/view/a.webp");
    expect(await media.full("b")).toEqual({ ok: false, reason: "offline" });
  });
});

describe("MediaQueue", () => {
  it("runs a few at a time, each photo once, and tells listeners", async () => {
    const started: string[] = [];
    const release: (() => void)[] = [];
    const q = new MediaQueue((id) => new Promise((res) => (started.push(id), release.push(() => res(`/p/${id}`)))), 2);
    const done: string[] = [];
    q.subscribe((id) => done.push(id));
    for (const id of ["a", "b", "c", "c"]) q.request(id);
    expect(started).toEqual(["a", "b"]);
    release[0]();
    await new Promise((r) => setTimeout(r, 0));
    expect(done).toEqual(["a"]);
    expect(started).toEqual(["a", "b", "c"]);
  });

  it("does not hammer a photo that just failed", async () => {
    let t = 0;
    let n = 0;
    const q = new MediaQueue(
      async () => (n++, Promise.reject(new Error("x"))),
      1,
      () => t,
      1000,
    );
    q.request("a");
    await new Promise((r) => setTimeout(r, 0));
    q.request("a");
    await new Promise((r) => setTimeout(r, 0));
    expect(n).toBe(1);
    t = 2000;
    q.request("a");
    await new Promise((r) => setTimeout(r, 0));
    expect(n).toBe(2);
  });
});

describe("hub connections", () => {
  it("a failed photo still on screen is tried again after the wait; one that left is not", async () => {
    const tries: string[] = [];
    const q = new MediaQueue(async (id) => (tries.push(id), Promise.reject(new Error("429"))), 4, Date.now, 5);
    q.request("shown");
    q.request("gone");
    await new Promise((r) => setTimeout(r, 0));
    q.cancel("gone");
    await new Promise((r) => setTimeout(r, 30));
    expect(tries.filter((id) => id === "shown").length).toBeGreaterThan(1);
    expect(tries.filter((id) => id === "gone")).toEqual(["gone"]);
    q.cancel("shown");
  });

  it("thumbnails, squares and display copies together stay within MEDIA_SLOTS downloads", async () => {
    let open = 0;
    let most = 0;
    const release: (() => void)[] = [];
    const { deps } = await setup(
      {},
      {
        download: (_t, _path) =>
          new Promise((res) => {
            most = Math.max(most, ++open);
            release.push(() => (open--, res(100)));
          }),
      },
    );
    const service = new MediaService(deps, () => true);
    const photo = (n: number) => `0c8e5c1e-1b2c-4d3e-8f90-a1b2c3d4e5f${n}`;
    for (let n = 0; n < 4; n++) service.thumb(`t${n}`);
    const jobs = [
      ...[0, 1, 2, 3].map((n) => service.square("species", `S${n}`, photo(n), null)),
      ...[0, 1, 2, 3].map((n) => service.display(`d${n}`)),
    ];
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 5));
      release.splice(0).forEach((done) => done());
    }
    expect(most).toBe(MEDIA_SLOTS);
    expect((await Promise.all(jobs)).every(Boolean)).toBe(true);
  });

  it("the person's own photos go before reference pictures of species not photographed yet", async () => {
    const order: string[] = [];
    const release: (() => void)[] = [];
    const { deps } = await setup(
      {},
      {
        download: (t: { url: string }) =>
          new Promise((res) => {
            order.push(t.url.includes("reference") ? "ref" : "own");
            release.push(() => res(100));
          }),
      },
    );
    const service = new MediaService(deps, () => true);
    const own = (n: number) => `0c8e5c1e-1b2c-4d3e-8f90-a1b2c3d4e5f${n}`;
    // Slots full of own photos, then a reference picture queues before two more own photos.
    const first = [0, 1, 2, 3].map((n) => service.display(own(n)));
    await new Promise((r) => setTimeout(r, 5));
    const later = [
      service.display(referenceId("Turdus migratorius")),
      service.display(own(4)),
      service.display(own(5)),
    ];
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 5));
      release.splice(0).forEach((done) => done());
    }
    await Promise.all([...first, ...later]);
    expect(order).toEqual(["own", "own", "own", "own", "own", "own", "ref"]);
  });
});

describe("reference photos", () => {
  it("travel through the photo cache under a ref id and fetch from the phone reference routes", () => {
    const id = referenceId("Turdus migratorius");
    expect(id).toBe("ref~Turdus_migratorius");
    expect(referenceId("Larus × hybrid")).toBe("ref~Larus___hybrid");
    expect(hubPath("thumb", id)).toBe("/companion/v1/reference/Turdus_migratorius/thumb");
    expect(hubPath("view", id)).toBe("/companion/v1/reference/Turdus_migratorius/display");
    const g = galleryReferenceId("0c8e5c1e-1b2c-4d3e-8f90-a1b2c3d4e5f6");
    expect(hubPath("thumb", g)).toBe("/species/reference-gallery-photo/0c8e5c1e-1b2c-4d3e-8f90-a1b2c3d4e5f6/thumb");
    expect(hubPath("view", g)).toBe("/species/reference-gallery-photo/0c8e5c1e-1b2c-4d3e-8f90-a1b2c3d4e5f6/display");
    expect(hubPath("thumb", "abc")).toBe("/photos/abc/thumb");
    expect(mediaPath({ dirs: { thumb: "/t", view: "/v", phone: "/p", full: "/f" } }, "thumb", id)).toBe(
      "/t/ref_Turdus_migratorius.img",
    );
  });
});

describe("featured squares", () => {
  const crop = { x: 10, y: 20.5, size: 40 };
  const photo = "0c8e5c1e-1b2c-4d3e-8f90-a1b2c3d4e5f6";

  it("are named by owner, photo and crop, and fetched from the hub's square route into the showcase", () => {
    const id = squareId("species", "Turdus_migratorius", photo, crop);
    expect(id).toBe(`sq~species~Turdus_migratorius~${photo}~10.000_20.500_40.000`);
    expect(squareId("album", "a1", photo, null)).toBe(`sq~album~a1~${photo}~centre`);
    expect(hubPath("phone", id)).toBe(`/companion/v1/square/species/Turdus_migratorius?photo=${photo}`);
    expect(mediaPath({ dirs: { thumb: "/t", view: "/v", phone: "/p", full: "/f" } }, "phone", id)).toBe(
      `/p/sq_species_Turdus_migratorius_${photo}_10.000_20.500_40.000.webp`,
    );
  });

  it("are kept in the showcase, replaced when the crop changes, and refetched only then", async () => {
    const { deps, files, db } = await setup();
    const service = new MediaService(deps, () => true);
    const first = await service.square("species", "Turdus_migratorius", photo, crop);
    expect(first).toContain("/d/showcase/sq_species_");
    expect(await service.square("species", "Turdus_migratorius", photo, crop)).toBe(first);
    expect(files.size).toBe(1);

    const moved = await service.square("species", "Turdus_migratorius", photo, { ...crop, x: 30 });
    expect(moved).not.toBe(first);
    expect(files.has(first!)).toBe(false);
    expect(files.has(moved!)).toBe(true);
    expect((await db.all("SELECT * FROM media WHERE kind = 'phone'")).length).toBe(1);
    expect((await usage(db)).phone).toBe(100);
    // Another species' square is left alone, and the thumbnail cap never touches squares.
    await service.square("species", "Larus_argentatus", photo, null);
    expect(await enforceThumbCap(deps, 0)).toHaveLength(0);
    expect(files.size).toBe(2);
  });

  it("are null with no hub or when the hub answers 404, so the cropped thumbnail stays", async () => {
    const off = await setup();
    expect(await new MediaService(off.deps, () => false).square("album", "a1", photo, null)).toBeNull();
    const refused = await setup({}, { download: async () => Promise.reject(new MediaHttpError(404)) });
    expect(await new MediaService(refused.deps, () => true).square("album", "a1", photo, null)).toBeNull();
  });
});

describe("displayNow", () => {
  it("knows a display copy at once after load or a first display, and forgets it when cleared or refetched", async () => {
    const { deps } = await setup();
    await fetchMedia(deps, "phone", "kept");
    const media = new MediaService(deps, () => true);
    expect(media.displayNow("kept")).toBeNull();
    await media.load();
    expect(media.displayNow("kept")).toBe("/d/showcase/kept.webp");
    expect(media.displayNow("fresh")).toBeNull();
    expect(await media.display("fresh")).toBe("/c/view/fresh.webp");
    expect(media.displayNow("fresh")).toBe("/c/view/fresh.webp");
    await media.clear("thumbs");
    expect(media.displayNow("fresh")).toBeNull();
    expect(media.displayNow("kept")).toBe("/d/showcase/kept.webp");
    await media.clear("showcase");
    expect(media.displayNow("kept")).toBeNull();
  });

  it("drops the remembered path before a fresh fetch, so a purged file is not offered again", async () => {
    const { deps } = await setup();
    const media = new MediaService(deps, () => false);
    await fetchMedia(deps, "view", "x");
    expect(await media.display("x")).toBe("/c/view/x.webp");
    expect(await media.display("x", true)).toBeNull();
    expect(media.displayNow("x")).toBeNull();
  });
});
