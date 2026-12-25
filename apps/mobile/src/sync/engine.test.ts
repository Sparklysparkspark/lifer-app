import { describe, expect, it } from "vitest";
import { memoryDb, migratedDb } from "../store/testDb";
import { MIGRATIONS, migrate } from "../store/migrations";
import { editMark, getMark } from "../store/marks";
import { applyAlbums, libraryPhotos } from "../store/library";
import { listAlbums, listCollection } from "../store/browse";
import { deleteMeta, getMeta } from "../store/meta";
import { getPhotoModes, setPhotoModes } from "../store/photoModes";
import { listRegions, saveRegion } from "../store/regions";
import { getRegionTree } from "./regionTree";
import { backoffMs, resolveConflict, runSync, type HubMark, type SyncApi } from "./engine";
import { HubError, HubUnreachable } from "./hubApi";

const NOW = new Date("2026-10-25T10:00:00Z");
const hubMark = (name: string, over: Partial<HubMark> = {}): HubMark => ({
  scientificName: name,
  state: null,
  coverPhotoId: null,
  firstCollected: null,
  bestQuality: null,
  cardCropX: null,
  cardCropY: null,
  cardCropSize: null,
  isTarget: false,
  updatedAt: "2026-10-01T00:00:00.000000Z",
  ...over,
});
const capture = (n: number) => ({
  id: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
  updatedAt: `2026-10-01T00:00:${String(n % 60).padStart(2, "0")}.000000Z`,
  deletedAt: null,
  hiddenAt: null,
  scientificName: "Cygnus olor",
  takenAt: "2026-09-01T00:00:00Z",
  tags: [],
  qualityRating: null,
  locationLabel: null,
  regionId: null,
  photo: { id: `p${n}`, width: 1, height: 1, kind: "image" },
});

/** A tiny hub: paged feeds from arrays, marks with versions. */
function fakeHub(
  opts: {
    captures?: ReturnType<typeof capture>[];
    marks?: HubMark[];
    offline?: boolean;
    regions?: { regionId: string | null; name: string; packIds: string[]; speciesCount: number }[];
    smart?: { id: string; captureIds: string[] }[];
    covers?: { id: string; coverPhotoId: string | null }[];
    checklists?: Record<string, object[]>;
    failChecklists?: string[];
    tree?: { id: string; name: string; parentId: string | null; depth: number; speciesCount: number }[];
  } = {},
) {
  const calls: string[] = [];
  const marks = new Map((opts.marks ?? []).map((m) => [m.scientificName, m]));
  const captures = opts.captures ?? [];
  let version = 0;
  const api: SyncApi = {
    async get(path: string) {
      calls.push(path);
      if (opts.offline) throw new HubUnreachable();
      const url = new URL(`http://x${path}`);
      if (url.pathname === "/sync/changes") {
        const from = Number(url.searchParams.get("after")?.slice(-12) ?? -1);
        const rest = captures.filter((c) => Number(c.id.slice(-12)) > from).slice(0, 500);
        const last = rest.at(-1);
        const cur = last ? { since: last.updatedAt, after: last.id } : null;
        return { items: rest, purged: [], last: cur, next: rest.length === 500 ? cur : null } as never;
      }
      if (url.pathname === "/sync/user-species") return { items: [...marks.values()] } as never;
      if (url.pathname === "/sync/preferences")
        return {
          nameDisplay: null,
          namingStyles: [],
          sensitive: { enabled: true, added: [], removed: [], iucnStatuses: [] },
          geoprivacy: { spotDefault: "open" },
          regions: opts.regions ?? [],
        } as never;
      if (url.pathname === "/companion/v1/albums/smart")
        return { albums: opts.smart ?? [], ...(opts.covers ? { covers: opts.covers } : {}) } as never;
      if (url.pathname.endsWith("/checklist") && opts.failChecklists?.includes(url.pathname.split("/")[3]))
        throw new HubUnreachable();
      if (url.pathname.endsWith("/checklist"))
        return {
          regionId: url.pathname.split("/")[3],
          name: "Norfolk",
          items: opts.checklists?.[url.pathname.split("/")[3]] ?? [
            {
              scientificName: "Cygnus olor",
              commonName: "Mute Swan",
              taxonClass: "aves",
              tier: "common",
              isVagrant: false,
              sensitiveByDefault: false,
            },
          ],
        } as never;
      if (url.pathname === "/sync/region-tree") return { regions: opts.tree ?? [] } as never;
      if (url.pathname === "/sync/search-vocab")
        return {
          regions: [{ id: "c", name: "Wonderland", parentId: null }],
          species: [
            {
              scientificName: "Cygnus olor",
              taxonOrder: "anseriformes",
              family: "anatidae",
              aliases: ["mute"],
              codes: ["mutswa"],
            },
          ],
        } as never;
      if (url.pathname === "/gallery") return { items: [], nextCursor: null } as never;
      return { items: [], purged: [], last: null, next: null } as never;
    },
    async post(path: string, body: unknown) {
      calls.push(path);
      if (opts.offline) throw new HubUnreachable();
      const applied: Record<string, string> = {};
      const conflicts: HubMark[] = [];
      for (const i of (body as { items: (HubMark & { baseUpdatedAt: string | null })[] }).items) {
        const mine = marks.get(i.scientificName);
        if (mine && mine.updatedAt !== i.baseUpdatedAt) {
          conflicts.push(mine);
          continue;
        }
        const next = { ...i, updatedAt: `2026-10-25T00:00:00.00000${++version}Z` };
        marks.set(i.scientificName, next);
        applied[i.scientificName] = next.updatedAt;
      }
      return { applied, conflicts } as never;
    },
  };
  return { api, calls, marks };
}

const deps = (db: Awaited<ReturnType<typeof migratedDb>>, api: SyncApi) => ({
  db,
  api,
  now: () => NOW,
  sleep: async () => undefined,
});

describe("pull", () => {
  it("pages through 1,200 captures with a cursor and resumes after it", async () => {
    const db = await migratedDb();
    const hub = fakeHub({ captures: Array.from({ length: 1200 }, (_, i) => capture(i)) });
    const first = await runSync(deps(db, hub.api));
    expect(first).toMatchObject({ reached: true, pulled: 1200 });
    expect((await libraryPhotos(db)).length).toBe(1200);
    expect(await getMeta(db, "cursor.captures")).toBeTruthy();
    const again = await runSync(deps(db, hub.api));
    expect(again.pulled).toBe(0);
  });

  it("a pass from the start drops photos the hub no longer has; a later pass leaves the rest alone", async () => {
    const db = await migratedDb();
    await runSync(deps(db, fakeHub({ captures: [capture(1), capture(2), capture(3)] }).api));
    expect((await libraryPhotos(db)).length).toBe(3);
    // The hub lost capture 2 without a tombstone; an ordinary pass can't see that.
    const hub = fakeHub({ captures: [capture(1), capture(3)] });
    await runSync(deps(db, hub.api));
    expect((await libraryPhotos(db)).length).toBe(3);
    await deleteMeta(db, "cursor.captures");
    await runSync(deps(db, hub.api));
    expect((await libraryPhotos(db)).length).toBe(2);
  });

  it("a pass from the start that is cut off part way still drops lost photos once a later run finishes it", async () => {
    const db = await migratedDb();
    const all = Array.from({ length: 600 }, (_, i) => capture(i));
    await runSync(deps(db, fakeHub({ captures: all }).api));
    await deleteMeta(db, "cursor.captures");
    const hub = fakeHub({ captures: all.filter((_, i) => i !== 3) });
    let pages = 0;
    const flaky: SyncApi = {
      ...hub.api,
      get: async (path) => {
        if (path.startsWith("/sync/changes") && ++pages >= 2) throw new HubUnreachable();
        return hub.api.get(path);
      },
    };
    expect((await runSync(deps(db, flaky))).reached).toBe(true);
    expect((await libraryPhotos(db)).length).toBe(600);
    await runSync(deps(db, hub.api));
    expect((await libraryPhotos(db)).length).toBe(599);
  });

  it("drops a mark the hub deleted, but not a queued edit or one the hub never had", async () => {
    const db = await migratedDb();
    const hub = fakeHub({
      marks: [hubMark("Anas acuta", { state: "collected" }), hubMark("Grus grus", { state: "seen" })],
    });
    await runSync(deps(db, hub.api));
    await editMark(db, "Grus grus", { isTarget: true }, NOW);
    await runSync(deps(db, fakeHub({ offline: true }).api));
    await editMark(db, "Ardea alba", { state: "seen" }, NOW);
    await runSync(deps(db, fakeHub({ offline: true }).api));
    // The hub dropped both of its marks; the two edits are still waiting out their backoff.
    expect((await runSync(deps(db, fakeHub().api))).reached).toBe(true);
    expect(await getMark(db, "Anas acuta")).toBeFalsy();
    expect(await getMark(db, "Grus grus")).toMatchObject({ isTarget: true });
    expect(await getMark(db, "Ardea alba")).toMatchObject({ state: "seen" });
  });

  it("learns a video cover's new loop though the mark's version is unchanged", async () => {
    const db = await migratedDb();
    await runSync(deps(db, fakeHub({ marks: [hubMark("Anas acuta", { state: "seen" })] }).api));
    expect((await getMark(db, "Anas acuta"))?.coverClip).toBeNull();
    // The hub finished rendering: a key, no new updatedAt.
    await runSync(deps(db, fakeHub({ marks: [hubMark("Anas acuta", { state: "seen", coverClipKey: "k2" })] }).api));
    expect((await getMark(db, "Anas acuta"))?.coverClip).toBe("k2");
  });

  it("takes the hub's marks but not over an edit still queued", async () => {
    const db = await migratedDb();
    await editMark(db, "Grus grus", { isTarget: true }, NOW);
    const hub = fakeHub({ offline: true });
    await runSync(deps(db, hub.api));
    const online = fakeHub({ marks: [hubMark("Anas crecca", { state: "seen" })] });
    await runSync(deps(db, online.api));
    expect(await getMark(db, "Anas crecca")).toMatchObject({
      state: "seen",
      hubVersion: "2026-10-01T00:00:00.000000Z",
    });
  });
});

describe("search vocabulary", () => {
  it("stores the region tree, aliases, order and family the hub sends", async () => {
    const db = await migratedDb();
    await runSync(deps(db, fakeHub({ captures: [capture(1)] }).api));
    expect(await db.all("SELECT id, name FROM search_regions")).toEqual([{ id: "c", name: "Wonderland" }]);
    expect(await db.all("SELECT aliases, codes FROM species_names")).toEqual([
      { aliases: '["mute"]', codes: '["mutswa"]' },
    ]);
    expect(await db.get("SELECT taxon_order, family FROM species WHERE scientific_name = 'Cygnus olor'")).toEqual({
      taxon_order: "anseriformes",
      family: "anatidae",
    });
  });
});

describe("preconfigured regions and smart albums", () => {
  const region = { regionId: "r1", name: "Norfolk", packIds: ["a"], speciesCount: 1 };

  it("keeps the hub's regions, refetches only when they change, and drops one removed on the hub", async () => {
    const db = await migratedDb();
    const hub = fakeHub({ regions: [region] });
    await runSync(deps(db, hub.api));
    expect(await listRegions(db)).toMatchObject([{ key: "hub:r1", name: "Norfolk", speciesCount: 1 }]);
    await runSync(deps(db, hub.api));
    expect(hub.calls.filter((c) => c.endsWith("/checklist"))).toHaveLength(1);
    await runSync(deps(db, fakeHub({ regions: [{ ...region, speciesCount: 2 }] }).api));
    expect(await getMeta(db, "regionSig.hub:r1")).toBe("a:2");
    await runSync(deps(db, fakeHub({ regions: [] }).api));
    expect(await listRegions(db)).toEqual([]);
  });

  it("names the region it's fetching and remembers the lists it couldn't get until a sync gets them", async () => {
    const db = await migratedDb();
    const second = { regionId: "r2", name: "Canada", packIds: ["b"], speciesCount: 1 };
    const fetching: (string | null)[] = [];
    await runSync({
      ...deps(db, fakeHub({ regions: [region, second], failChecklists: ["r2"] }).api),
      onRegion: (n) => fetching.push(n),
    });
    expect(fetching).toEqual(["Norfolk", "Canada", null]);
    expect(await getMeta(db, "regionFailures")).toEqual(["Canada"]);
    const hub = fakeHub({ regions: [region, second] });
    await runSync(deps(db, hub.api));
    expect(hub.calls.filter((c) => c.endsWith("/checklist"))).toEqual(["/sync/regions/r2/checklist"]);
    expect(await getMeta(db, "regionFailures")).toEqual([]);
  });

  it("keeps a province picked from the hub's tree while the hub lists it, and drops it when the hub does not", async () => {
    const db = await migratedDb();
    const tree = [
      { id: "r1", name: "Norfolk", parentId: null, depth: 2, speciesCount: 5 },
      { id: "bc", name: "British Columbia", parentId: "r1", depth: 3, speciesCount: 3 },
    ];
    await runSync(deps(db, fakeHub({ regions: [region], tree }).api));
    // The person picks BC: kept the same way a mirrored region is.
    await saveRegion(db, { key: "hub:bc", name: "British Columbia", source: "hub", hubRegionId: "bc" }, [], NOW);
    const hub = fakeHub({ regions: [region], tree });
    await runSync(deps(db, hub.api));
    expect((await listRegions(db)).map((r) => r.key).sort()).toEqual(["hub:bc", "hub:r1"]);
    expect(hub.calls).toContain("/sync/regions/bc/checklist");
    await runSync(deps(db, fakeHub({ regions: [region], tree: tree.slice(0, 1) }).api));
    expect((await listRegions(db)).map((r) => r.key)).toEqual(["hub:r1"]);
    expect(await getRegionTree(db)).toEqual(tree.slice(0, 1));
  });

  it("fills a smart album's members from the hub, replacing the last set", async () => {
    const db = await migratedDb();
    await runSync(deps(db, fakeHub({ smart: [{ id: "s1", captureIds: ["c1", "c2"] }] }).api));
    await runSync(deps(db, fakeHub({ smart: [{ id: "s1", captureIds: ["c2", "c3"] }] }).api));
    const rows = await db.all<{ capture_id: string }>(
      "SELECT capture_id FROM album_captures WHERE album_id = 's1' ORDER BY 1",
    );
    expect(rows.map((r) => r.capture_id)).toEqual(["c2", "c3"]);
  });
});

describe("rarity by scope", () => {
  const swan = (localTier: string | null, worldTier: string | null) => ({
    scientificName: "Cygnus olor",
    commonName: "Mute Swan",
    taxonClass: "aves",
    tier: localTier ?? worldTier,
    localTier,
    worldTier,
    isVagrant: false,
    sensitiveByDefault: false,
  });

  it("shows each region its own tier and Everywhere the worldwide one, whichever region synced last", async () => {
    const db = await migratedDb();
    const regions = ["r1", "r2"].map((id) => ({ regionId: id, name: id, packIds: [id], speciesCount: 1 }));
    await runSync(
      deps(
        db,
        fakeHub({ regions, checklists: { r1: [swan("rare", "common")], r2: [swan("uncommon", "common")] } }).api,
      ),
    );
    const tiers = async (key: string | null) =>
      (await listCollection(db, key)).map((r) => [r.tier, r.localTier, r.worldTier]);
    expect(await tiers("hub:r1")).toEqual([["rare", "rare", "common"]]);
    expect(await tiers("hub:r2")).toEqual([["uncommon", "uncommon", "common"]]);
    expect(await tiers(null)).toEqual([["common", null, "common"]]);
  });

  it("refetches kept lists once after the update, so a stored per-region tier gives way to the worldwide one", async () => {
    // What an older phone kept: one region's tier in the species row and the list's signature.
    const db = memoryDb();
    for (const m of MIGRATIONS.slice(0, 6)) await db.exec(m);
    await db.exec("PRAGMA user_version = 6");
    await db.run("INSERT INTO species (scientific_name, tier) VALUES ('Cygnus olor', 'rare')");
    await db.run(
      "INSERT INTO regions (key, name, source, hub_region_id, species_count, bytes, added_at) VALUES ('hub:r1', 'r1', 'hub', 'r1', 1, 1, 'x')",
    );
    await db.run("INSERT INTO region_species (region_key, scientific_name) VALUES ('hub:r1', 'Cygnus olor')");
    await db.run(`INSERT INTO meta (key, value) VALUES ('regionSig.hub:r1', '"r1:1"')`);
    await migrate(db);
    const regions = [{ regionId: "r1", name: "r1", packIds: ["r1"], speciesCount: 1 }];
    await runSync(deps(db, fakeHub({ regions, checklists: { r1: [swan("rare", "common")] } }).api));
    expect((await listCollection(db, null))[0].tier).toBe("common");
    expect((await listCollection(db, "hub:r1"))[0].tier).toBe("rare");
  });

  it("keeps the one tier an older hub sends", async () => {
    const db = await migratedDb();
    const { localTier: _l, worldTier: _w, ...old } = swan("rare", "common");
    await runSync(
      deps(
        db,
        fakeHub({
          regions: [{ regionId: "r1", name: "r1", packIds: ["r1"], speciesCount: 1 }],
          checklists: { r1: [old] },
        }).api,
      ),
    );
    expect((await listCollection(db, null))[0].tier).toBe("rare");
  });
});

describe("album covers", () => {
  it("shows the cover the desktop shows, and an older hub leaves the phone's own pick", async () => {
    const db = await migratedDb();
    const capture2 = { ...capture(2), takenAt: "2026-09-02T00:00:00Z" };
    await runSync(deps(db, fakeHub({ captures: [capture(1), capture2] }).api));
    await applyAlbums(db, [{ id: "a1", name: "Swans", coverPhotoId: null }], []);
    await db.run("INSERT INTO album_captures (album_id, capture_id) VALUES ('a1', ?), ('a1', ?)", [
      capture(1).id,
      capture2.id,
    ]);
    await runSync(deps(db, fakeHub().api));
    expect((await listAlbums(db))[0].coverPhotoId).toBe("p2");
    await runSync(deps(db, fakeHub({ covers: [{ id: "a1", coverPhotoId: "p1" }] }).api));
    expect((await listAlbums(db))[0].coverPhotoId).toBe("p1");
  });

  it("drops albums the desktop no longer has, even with no tombstone for them", async () => {
    const db = await migratedDb();
    await applyAlbums(
      db,
      [
        { id: "a1", name: "Swans", coverPhotoId: null },
        { id: "gone", name: "Birds in flight", coverPhotoId: null },
      ],
      [],
    );
    await db.run("INSERT INTO album_captures (album_id, capture_id) VALUES ('gone', 'c1'), ('a1', 'c1')");
    // An older hub without covers can't say, so nothing goes.
    await runSync(deps(db, fakeHub().api));
    expect((await listAlbums(db)).map((a) => a.id).sort()).toEqual(["a1", "gone"]);
    await runSync(deps(db, fakeHub({ covers: [{ id: "a1", coverPhotoId: null }] }).api));
    expect((await listAlbums(db)).map((a) => a.id)).toEqual(["a1"]);
    expect(await db.all("SELECT album_id FROM album_captures WHERE album_id = 'gone'")).toEqual([]);
  });
});

describe("needs a better photo", () => {
  it("keeps the hub's mark, learns it for marks stored before, and sends it back only once known", async () => {
    const db = await migratedDb();
    const hub = fakeHub({ marks: [hubMark("Grus grus", { state: "seen" })] });
    await runSync(deps(db, hub.api));
    expect((await getMark(db, "Grus grus"))?.needsBetterPhoto).toBeNull();
    // Same version, now with the field: taken once to learn it.
    await runSync(deps(db, fakeHub({ marks: [hubMark("Grus grus", { state: "seen", needsBetterPhoto: true })] }).api));
    expect((await getMark(db, "Grus grus"))?.needsBetterPhoto).toBe(true);

    await editMark(db, "Grus grus", { isTarget: true }, NOW);
    await editMark(db, "Anas crecca", { isTarget: true }, NOW);
    const sent: Record<string, unknown>[] = [];
    const api: SyncApi = {
      get: fakeHub().api.get,
      post: async (_p, body) => {
        sent.push(...(body as { items: Record<string, unknown>[] }).items);
        return { applied: {}, conflicts: [] } as never;
      },
    };
    await runSync(deps(db, api));
    expect(sent.find((i) => i.scientificName === "Grus grus")).toMatchObject({ needsBetterPhoto: true });
    expect(JSON.parse(JSON.stringify(sent.find((i) => i.scientificName === "Anas crecca")))).not.toHaveProperty(
      "needsBetterPhoto",
    );
  });
});

describe("push", () => {
  it("sends a queued mark with its base version and stores the new version", async () => {
    const db = await migratedDb();
    await editMark(db, "Grus grus", { isTarget: true }, NOW);
    const hub = fakeHub();
    const res = await runSync(deps(db, hub.api));
    expect(res.pushed).toBe(1);
    expect((await getMark(db, "Grus grus"))?.hubVersion).toBe(hub.marks.get("Grus grus")?.updatedAt);
    expect(await db.all("SELECT * FROM outbox")).toEqual([]);
  });

  it("keeps an edit made while the push was in flight and sends it next time", async () => {
    const db = await migratedDb();
    await editMark(db, "Grus grus", { state: "seen" }, NOW);
    const hub = fakeHub();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const sent: unknown[] = [];
    const api: SyncApi = {
      get: hub.api.get,
      post: async (path, body) => {
        sent.push(body);
        await gate;
        return hub.api.post(path, body);
      },
    };
    const first = runSync(deps(db, api));
    await new Promise((r) => setTimeout(r, 0));
    await editMark(db, "Grus grus", { state: "collected" }, new Date(NOW.getTime() + 1000));
    release();
    await first;
    expect(await getMark(db, "Grus grus")).toMatchObject({ state: "collected" });
    expect(await db.all("SELECT ref FROM outbox")).toEqual([{ ref: "Grus grus" }]);
    await runSync({ ...deps(db, hub.api), now: () => new Date(NOW.getTime() + 60_000) });
    expect(hub.marks.get("Grus grus")).toMatchObject({ state: "collected" });
    expect(await db.all("SELECT * FROM outbox")).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("takes the hub's copy when the hub changed the mark since (newest wins)", async () => {
    const db = await migratedDb();
    const seen = fakeHub({ marks: [hubMark("Grus grus", { state: "seen" })] });
    await runSync(deps(db, seen.api));
    await editMark(db, "Grus grus", { state: null, isTarget: true }, NOW);
    seen.marks.set("Grus grus", hubMark("Grus grus", { state: "collected", updatedAt: "2026-10-20T00:00:00.000000Z" }));
    const res = await runSync(deps(db, seen.api));
    expect(res.replaced).toBe(1);
    expect(await getMark(db, "Grus grus")).toMatchObject({ state: "collected", isTarget: false });
    expect(await db.all("SELECT * FROM outbox")).toEqual([]);
  });

  it("merges a standalone mark into a library it never saw: stronger state, targets kept, then pushed", async () => {
    const db = await migratedDb();
    await editMark(db, "Grus grus", { state: "seen", isTarget: true }, NOW);
    const hub = fakeHub({ marks: [hubMark("Grus grus", { state: "collected" })] });
    const res = await runSync(deps(db, hub.api));
    expect(res.pushed).toBe(1);
    expect(hub.marks.get("Grus grus")).toMatchObject({ state: "collected", isTarget: true });
  });

  it("keeps edits queued with a growing wait when the hub is unreachable", async () => {
    const db = await migratedDb();
    await editMark(db, "Grus grus", { isTarget: true }, NOW);
    const res = await runSync(deps(db, fakeHub({ offline: true }).api));
    expect(res).toMatchObject({ reached: false, pushed: 0 });
    const row = await db.get<{ attempts: number; next_try_at: string }>("SELECT * FROM outbox");
    expect(row?.attempts).toBe(1);
    expect(row!.next_try_at > NOW.toISOString()).toBe(true);
    // Not due yet: a second run does not try to send it.
    const hub = fakeHub();
    await runSync(deps(db, hub.api));
    expect((await db.get<{ attempts: number }>("SELECT * FROM outbox"))?.attempts).toBe(1);
  });

  it("drops a mark the hub's catalogue lacks instead of retrying forever", async () => {
    const db = await migratedDb();
    await editMark(db, "Nonexistus bird", { state: "seen" }, NOW);
    const api: SyncApi = { get: fakeHub().api.get, post: async () => ({ applied: {}, conflicts: [] }) as never };
    await runSync(deps(db, api));
    expect(await db.all("SELECT * FROM outbox")).toEqual([]);
  });

  it("reports a refused key", async () => {
    const db = await migratedDb();
    const api: SyncApi = {
      get: async () => {
        throw new HubError(401);
      },
      post: async () => {
        throw new HubError(401);
      },
    };
    expect(await runSync(deps(db, api))).toMatchObject({ unauthorized: true });
  });

  it("retries a hub that answers 503 twice, then gives up quietly", async () => {
    const db = await migratedDb();
    let n = 0;
    const api: SyncApi = {
      get: async () => {
        n++;
        throw new HubError(503);
      },
      post: async () => ({}) as never,
    };
    const res = await runSync(deps(db, api));
    expect(res.reached).toBe(false);
    expect(n).toBe(3);
  });
});

describe("conflict rule and backoff", () => {
  it("resolveConflict", () => {
    const local = {
      scientificName: "a b",
      state: "seen" as const,
      isTarget: false,
      coverPhotoId: null,
      firstCollected: null,
      bestQuality: null,
      cardCropX: null,
      cardCropY: null,
      cardCropSize: null,
      needsBetterPhoto: null,
      hubVersion: "v1",
    };
    expect(resolveConflict(local, hubMark("a b", { state: null })).mark.state).toBe(null);
    expect(resolveConflict({ ...local, hubVersion: null }, hubMark("a b", { state: null })).requeue).toBe(true);
  });
  it("backoffMs doubles to a cap", () => {
    expect(backoffMs(1)).toBe(10_000);
    expect(backoffMs(30)).toBe(15 * 60_000);
  });
});

describe("photo modes", () => {
  const general = (n: number) => ({ ...capture(n), scientificName: null, domain: "general" });
  type Row = ReturnType<typeof capture> | ReturnType<typeof general>;
  /** fakeHub plus the account's modes and a feed that holds back photos outside Wildlife below protocol 3. */
  function modesHub(rows: Row[], modes: string[] | number) {
    const base = fakeHub();
    const calls: string[] = [];
    const api: SyncApi = {
      ...base.api,
      async get<T>(path: string): Promise<T> {
        calls.push(path);
        const url = new URL(`http://x${path}`);
        if (url.pathname === "/sync/modes") {
          if (typeof modes === "number") throw new HubError(modes);
          return { modes, changedAt: null } as T;
        }
        if (url.pathname !== "/sync/changes") return base.api.get<T>(path);
        const from = Number(url.searchParams.get("after")?.slice(-12) ?? -1);
        const page = rows.filter((c) => Number(c.id.slice(-12)) > from).slice(0, 500);
        const outside = (c: Row) => "domain" in c;
        const items = page.filter((c) =>
          url.searchParams.get("outsideWildlife") === "true"
            ? outside(c)
            : Number(url.searchParams.get("protocol") ?? 2) >= 3 || !outside(c),
        );
        const last = page.at(-1);
        const cur = last ? { since: last.updatedAt, after: last.id } : null;
        return { items, purged: [], last: cur, next: page.length === 500 ? cur : null } as T;
      },
    };
    return { api, calls, changes: () => calls.filter((c) => c.startsWith("/sync/changes")) };
  }
  const count = async (db: Awaited<ReturnType<typeof migratedDb>>, from: string) =>
    Number((await db.get<{ n: number }>(`SELECT count(*) AS n FROM ${from}`))?.n);

  it("a hub that doesn't know modes gets the requests it got before", async () => {
    const db = await migratedDb();
    const hub = modesHub([capture(1), capture(2)], 404);
    await runSync(deps(db, hub.api));
    await runSync(deps(db, hub.api));
    expect(hub.changes()).toEqual([
      "/sync/changes?limit=500",
      `/sync/changes?since=${encodeURIComponent(capture(2).updatedAt)}&after=${capture(2).id}&limit=500`,
    ]);
    expect(await getMeta(db, "cursor.captures")).toEqual({ since: capture(2).updatedAt, after: capture(2).id });
    expect(await getPhotoModes(db)).toEqual(["wildlife"]);
  });

  it("a Wildlife-only account costs one empty catch-up page, once", async () => {
    const db = await migratedDb();
    await runSync(deps(db, modesHub([capture(1)], 404).api));
    const hub = modesHub([capture(1)], ["wildlife"]);
    await runSync(deps(db, hub.api));
    await runSync(deps(db, hub.api));
    const after = `since=${encodeURIComponent(capture(1).updatedAt)}&after=${capture(1).id}&limit=500`;
    expect(hub.changes()).toEqual([
      "/sync/changes?limit=500&protocol=4&outsideWildlife=true",
      `/sync/changes?${after}&protocol=4`,
      `/sync/changes?${after}&protocol=4`,
    ]);
    expect(await count(db, "captures_all")).toBe(1);
  });

  it("catches up on the photos outside Wildlife an older feed held back", async () => {
    const db = await migratedDb();
    const rows: Row[] = Array.from({ length: 310 }, (_, i) => (i % 31 ? general(i) : capture(i)));
    await runSync(deps(db, modesHub(rows, 404).api));
    expect(await count(db, "captures_all")).toBe(10);

    const hub = modesHub(rows, ["wildlife", "general"]);
    await runSync(deps(db, hub.api));
    expect(await count(db, "captures_all")).toBe(310);
    expect(await count(db, "captures")).toBe(10);
    expect(await count(db, "library_captures")).toBe(310);
    expect(await count(db, "species")).toBe(1);
    expect(await getPhotoModes(db)).toEqual(["general", "wildlife"]);
    expect(await getMeta(db, "cursor.captures")).toMatchObject({ protocol: 4 });

    const before = hub.changes().length;
    await runSync(deps(db, hub.api));
    expect(
      hub
        .changes()
        .slice(before)
        .some((c) => c.includes("outsideWildlife")),
    ).toBe(false);
  });

  it("finishes a catch-up cut off part way on the next run", async () => {
    const db = await migratedDb();
    const rows: Row[] = [capture(0), ...Array.from({ length: 700 }, (_, i) => general(i + 1))];
    await runSync(deps(db, modesHub(rows, 404).api));
    const hub = modesHub(rows, ["wildlife", "general"]);
    let pages = 0;
    const flaky: SyncApi = {
      ...hub.api,
      get: async (path) => {
        if (path.includes("outsideWildlife") && ++pages >= 2) throw new HubUnreachable();
        return hub.api.get(path);
      },
    };
    await runSync(deps(db, flaky));
    expect(await count(db, "captures_all")).toBe(500);
    expect(await getMeta(db, "cursor.captures")).not.toHaveProperty("protocol");
    await runSync(deps(db, hub.api));
    expect(await count(db, "captures_all")).toBe(701);
    expect(await getMeta(db, "cursor.captures")).toMatchObject({ protocol: 4 });
  });

  it("a stale-photo sweep drops a photo outside Wildlife the hub no longer has", async () => {
    const db = await migratedDb();
    await runSync(deps(db, modesHub([capture(1), general(2)], ["wildlife", "general"]).api));
    expect(await count(db, "captures_all")).toBe(2);
    await deleteMeta(db, "cursor.captures");
    await runSync(deps(db, modesHub([capture(1)], ["wildlife", "general"]).api));
    expect(await count(db, "captures_all")).toBe(1);
  });

  it("keeps the modes it has when the hub can't be reached, and 403 from an older desktop means Wildlife", async () => {
    const db = await migratedDb();
    await setPhotoModes(db, ["general"]);
    await runSync(deps(db, fakeHub({ offline: true }).api));
    expect(await getPhotoModes(db)).toEqual(["general"]);
    const hub = modesHub([], 403);
    expect(await runSync(deps(db, hub.api))).toMatchObject({ reached: true, unauthorized: false });
    expect(await getPhotoModes(db)).toEqual(["wildlife"]);
    await setPhotoModes(db, ["general"]);
    await runSync(deps(db, modesHub([], 500).api));
    expect(await getPhotoModes(db)).toEqual(["general"]);
  });
});
