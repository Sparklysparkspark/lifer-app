import { beforeEach, describe, expect, it, vi } from "vitest";

// Each job records its name, so a run gives the jobs in the order they started.
const h = vi.hoisted(() => {
  const calls: string[] = [];
  const job =
    (name: string, result: unknown = undefined) =>
    () => {
      calls.push(name);
      return result;
    };
  return {
    calls,
    job,
    asyncJob: (name: string, value: unknown = 0) => job(name, Promise.resolve(value)),
    seedFails: false,
  };
});
const { job, asyncJob } = h;

vi.mock("@lifer/core/config.js", () => ({ SINGLE_USER_MODE: true }));
vi.mock("@lifer/core/db.js", () => ({ pool: {} }));
vi.mock("../species/catalogSeedUpdate.js", () => ({
  waitForFirstBootCatalog: async () => {},
  seedCatalogIfEmpty: async () => {
    h.calls.push("seedCatalogIfEmpty");
    if (h.seedFails) throw new Error("no seed");
    return { seeded: true };
  },
  foldNestedPackCopies: asyncJob("foldNestedPackCopies"),
}));
vi.mock("../species/embeddingBackfill.js", () => ({ runEmbeddingBackfill: asyncJob("runEmbeddingBackfill") }));
vi.mock("../collection/defaultCardCrop.js", () => ({ preferEditedCoversLater: job("preferEditedCoversLater") }));
vi.mock("../collection/coverClip.js", () => ({ coverClipsLater: job("coverClipsLater") }));
vi.mock("../species/otherTaxaSpecies.js", () => ({ topUpOtherTaxaGalleries: asyncJob("topUpOtherTaxaGalleries") }));
vi.mock("../regions/rollup.js", () => ({ ensureRegionRollup: asyncJob("ensureRegionRollup") }));
vi.mock("../species/relinkReferenceFiles.js", () => ({
  relinkCachedReferenceFiles: asyncJob("relinkCachedReferenceFiles"),
}));
vi.mock("../species/galleryEmbeddingsAsset.js", () => ({
  ensureGalleryEmbeddingsOnStartup: job("ensureGalleryEmbeddingsOnStartup"),
}));
vi.mock("../species/modelDownloadJob.js", () => ({ ensureIdModelOnStartup: job("ensureIdModelOnStartup") }));
vi.mock("../species/withheldPhotos.js", () => ({ startWithheldPhotoFetch: job("startWithheldPhotoFetch") }));
vi.mock("../species/speciesLists/worker.js", () => ({ kickSpeciesLists: job("kickSpeciesLists") }));
vi.mock("../species/portraitScoring.js", () => ({ startReferencePhotoScoring: job("startReferencePhotoScoring") }));
vi.mock("../offlinePacks/download.js", () => ({
  resumePendingPackHotspots: asyncJob("resumePendingPackHotspots"),
  ensureHotspotSpeciesIndex: asyncJob("ensureHotspotSpeciesIndex"),
}));
vi.mock("../library/setAside.js", () => ({ startSetAsideRetries: job("startSetAsideRetries") }));
vi.mock("../collection/tree.js", () => ({ startTreeWarming: job("startTreeWarming") }));
vi.mock("../auth/session.js", () => ({ getOrCreateLocalUser: async () => ({ id: "u1" }) }));
vi.mock("./collectionState.js", () => ({ syncCollectionStateOnStartup: asyncJob("syncCollectionStateOnStartup") }));

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;

async function load() {
  vi.resetModules();
  h.calls.length = 0;
  h.seedFails = false;
  return import("./wildlifeWork.js");
}

describe("startWildlifeWork", () => {
  beforeEach(() => vi.clearAllMocks());

  it("loads the species catalog, then starts every Wildlife job in startup's order, once", async () => {
    const { startWildlifeWork, wildlifeLoad } = await load();
    expect(startWildlifeWork(log)).toBe(true);
    expect(startWildlifeWork(log)).toBe(false);
    await wildlifeLoad.settled();
    expect(wildlifeLoad.status.error).toBeNull();
    expect(h.calls).toEqual([
      "seedCatalogIfEmpty",
      "startTreeWarming",
      "runEmbeddingBackfill",
      "preferEditedCoversLater",
      "coverClipsLater",
      "foldNestedPackCopies",
      "syncCollectionStateOnStartup",
      "relinkCachedReferenceFiles",
      "ensureGalleryEmbeddingsOnStartup",
      "ensureIdModelOnStartup",
      "startWithheldPhotoFetch",
      "kickSpeciesLists",
      "topUpOtherTaxaGalleries",
      "startReferencePhotoScoring",
      "ensureRegionRollup",
      "resumePendingPackHotspots",
      "ensureHotspotSpeciesIndex",
      "startSetAsideRetries",
    ]);
  });

  it("does nothing when startup already started Wildlife's work", async () => {
    const { markWildlifeWorkStarted, startWildlifeWork } = await load();
    markWildlifeWorkStarted();
    expect(startWildlifeWork(log)).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("starts no job when the catalog load fails, and tries again next time", async () => {
    const { startWildlifeWork, wildlifeLoad } = await load();
    h.seedFails = true;
    startWildlifeWork(log);
    await wildlifeLoad.settled();
    expect(wildlifeLoad.status.error).toBeTruthy();
    expect(h.calls).toEqual(["seedCatalogIfEmpty"]);
    h.seedFails = false;
    expect(startWildlifeWork(log)).toBe(true);
    await wildlifeLoad.settled();
    expect(h.calls).toContain("startSetAsideRetries");
  });
});
