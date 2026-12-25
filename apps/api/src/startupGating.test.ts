import { beforeEach, describe, expect, it, vi } from "vitest";

// Every startup job is a spy that records its name, so a run gives the jobs in the order they started.
const h = vi.hoisted(() => {
  const calls: string[] = [];
  const job =
    (name: string, result: unknown = undefined) =>
    (..._args: unknown[]) => {
      calls.push(name);
      return result;
    };
  const asyncJob = (name: string, value: unknown = undefined) => job(name, Promise.resolve(value));
  return { calls, job, asyncJob, users: [] as string[][] };
});
const { job, asyncJob } = h;

vi.mock("@lifer/core/config.js", () => ({ SINGLE_USER_MODE: true }));
vi.mock("@lifer/core/db.js", () => ({
  pool: { query: async () => ({ rows: [...new Set(h.users.flat())].map((mode) => ({ mode })) }) },
}));
vi.mock("@lifer/core/lib/libraryFolder.js", () => ({ watchLibraryFolder: job("watchLibraryFolder") }));
vi.mock("@lifer/core/localSettings.js", () => ({
  readLocalSettings: () => ({ scanLibraryOnStart: true }),
  writeLocalSettings: job("writeLocalSettings"),
}));
vi.mock("./storageVolumes/networkShares.js", () => ({ initNetworkShares: asyncJob("initNetworkShares") }));
vi.mock("./species/embeddingBackfill.js", () => ({
  runEmbeddingBackfill: asyncJob("runEmbeddingBackfill"),
  runPictureVectorBackfill: asyncJob("runPictureVectorBackfill"),
}));
vi.mock("./captures/takenAtLocal.js", () => ({ backfillTakenAtOffsets: asyncJob("backfillTakenAtOffsets") }));
vi.mock("./originals/health.js", () => ({ scheduleArchiveHealth: job("scheduleArchiveHealth") }));
vi.mock("./movedPhotos/relink.js", () => ({ scheduleMovedPhotos: job("scheduleMovedPhotos") }));
vi.mock("./uploads/versionGrouping.js", () => ({ scheduleVersionGrouping: job("scheduleVersionGrouping") }));
vi.mock("./photos/hdr/renditions.js", () => ({ scheduleHdrRenditions: job("scheduleHdrRenditions") }));
vi.mock("./smartTags/suggestionPass.js", () => ({
  scheduleSmartTagSuggestions: job("scheduleSmartTagSuggestions"),
}));
vi.mock("./collection/defaultCardCrop.js", () => ({ preferEditedCoversLater: job("preferEditedCoversLater") }));
vi.mock("./collection/coverClip.js", () => ({ coverClipsLater: job("coverClipsLater") }));
vi.mock("./species/catalogSeedUpdate.js", () => ({
  seedCatalogIfEmpty: asyncJob("seedCatalogIfEmpty", { seeded: false }),
  foldNestedPackCopies: asyncJob("foldNestedPackCopies"),
}));
vi.mock("./species/otherTaxaSpecies.js", () => ({ topUpOtherTaxaGalleries: asyncJob("topUpOtherTaxaGalleries") }));
vi.mock("./regions/rollup.js", () => ({ ensureRegionRollup: asyncJob("ensureRegionRollup") }));
vi.mock("./albums/suggestions.js", () => ({ warmAlbumSuggestions: asyncJob("warmAlbumSuggestions") }));
vi.mock("./settings/assets.js", () => ({ startAssetAutoDownloads: asyncJob("startAssetAutoDownloads") }));
vi.mock("./species/relinkReferenceFiles.js", () => ({
  relinkCachedReferenceFiles: asyncJob("relinkCachedReferenceFiles", 0),
}));
vi.mock("./species/galleryEmbeddingsAsset.js", () => ({
  ensureGalleryEmbeddingsOnStartup: job("ensureGalleryEmbeddingsOnStartup"),
}));
vi.mock("./species/modelDownloadJob.js", () => ({ ensureIdModelOnStartup: job("ensureIdModelOnStartup") }));
vi.mock("./species/withheldPhotos.js", () => ({ startWithheldPhotoFetch: job("startWithheldPhotoFetch") }));
vi.mock("./species/speciesLists/worker.js", () => ({ kickSpeciesLists: job("kickSpeciesLists") }));
vi.mock("./species/portraitScoring.js", () => ({ startReferencePhotoScoring: job("startReferencePhotoScoring") }));
vi.mock("./offlinePacks/download.js", () => ({
  resumePendingPackHotspots: asyncJob("resumePendingPackHotspots"),
  ensureHotspotSpeciesIndex: asyncJob("ensureHotspotSpeciesIndex"),
}));
vi.mock("./trips/moveFiles.js", () => ({ resumeTripFileMove: asyncJob("resumeTripFileMove") }));
vi.mock("./species/accelerationSetup.js", () => ({ startAccelerationSelection: job("startAccelerationSelection") }));
vi.mock("./library/watchedFolders.js", () => ({ startWatchedFolders: job("startWatchedFolders") }));
vi.mock("./uploads/filingQueue.js", () => ({ startFilingQueue: job("startFilingQueue") }));
vi.mock("./library/routes.js", () => ({
  resumeLibraryJobs: asyncJob("resumeLibraryJobs"),
  pumpInPlace: job("pumpInPlace"),
  startLibraryRescan: job("startLibraryRescan", true),
}));
vi.mock("./library/rawCatchUp.js", () => ({ queueRawCatchUp: asyncJob("queueRawCatchUp") }));
vi.mock("./integrations/lightroom/routes.js", () => ({
  applyAfterImport: asyncJob("applyAfterImport"),
  startLightroomSync: job("startLightroomSync"),
}));
vi.mock("./imports/importJobs.js", () => ({ resumeFolderJobs: asyncJob("resumeFolderJobs") }));
vi.mock("./library/setAside.js", () => ({ startSetAsideRetries: job("startSetAsideRetries") }));
vi.mock("./library/appStaging.js", () => ({ startAppImportTidy: job("startAppImportTidy") }));
vi.mock("./integrations/immich/sync.js", () => ({ startImmichSync: job("startImmichSync") }));
vi.mock("./publish/run.js", () => ({ startPublishing: job("startPublishing") }));
vi.mock("./collection/tree.js", () => ({ startTreeWarming: job("startTreeWarming") }));
vi.mock("./auth/session.js", () => ({ getOrCreateLocalUser: async () => ({ id: "u1" }) }));
vi.mock("./lib/collectionState.js", () => ({
  syncCollectionStateOnStartup: asyncJob("syncCollectionStateOnStartup"),
}));
vi.mock("./lib/libraryRecords.js", () => ({ saveTripRecordsOnStartup: asyncJob("saveTripRecordsOnStartup") }));

const { forgetModes } = await import("./lib/modes.js");
const { startBackgroundJobs } = await import("./startupJobs.js");

const WILDLIFE_JOBS = [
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
];

const log = { warn: vi.fn(), info: vi.fn() } as never;

async function runStartup(modes: string[][]): Promise<string[]> {
  h.users = modes;
  h.calls.length = 0;
  forgetModes();
  vi.useFakeTimers();
  await startBackgroundJobs(log);
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  return [...h.calls];
}

describe("startup background jobs", () => {
  beforeEach(() => vi.useRealTimers());

  it("starts every job, in today's order, with a Wildlife account", async () => {
    expect(await runStartup([["wildlife"]])).toEqual([
      "watchLibraryFolder",
      "startWatchedFolders",
      "startLightroomSync",
      "startFilingQueue",
      "resumeFolderJobs",
      "resumeLibraryJobs",
      "startTreeWarming",
      "initNetworkShares",
      "runEmbeddingBackfill",
      "backfillTakenAtOffsets",
      "scheduleArchiveHealth",
      "scheduleMovedPhotos",
      "scheduleVersionGrouping",
      "scheduleHdrRenditions",
      "scheduleSmartTagSuggestions",
      "preferEditedCoversLater",
      "coverClipsLater",
      "startAccelerationSelection",
      "seedCatalogIfEmpty",
      "startLibraryRescan",
      "writeLocalSettings",
      "pumpInPlace",
      "applyAfterImport",
      "queueRawCatchUp",
      "foldNestedPackCopies",
      "syncCollectionStateOnStartup",
      "saveTripRecordsOnStartup",
      "relinkCachedReferenceFiles",
      "ensureGalleryEmbeddingsOnStartup",
      "ensureIdModelOnStartup",
      "startAssetAutoDownloads",
      "startWithheldPhotoFetch",
      "kickSpeciesLists",
      "topUpOtherTaxaGalleries",
      "startReferencePhotoScoring",
      "ensureRegionRollup",
      "warmAlbumSuggestions",
      "resumePendingPackHotspots",
      "ensureHotspotSpeciesIndex",
      "resumeTripFileMove",
      "startSetAsideRetries",
      "startAppImportTidy",
      "startImmichSync",
      "startPublishing",
    ]);
  });

  it("starts the Wildlife jobs before the first account exists", async () => {
    const calls = await runStartup([]);
    expect(WILDLIFE_JOBS.filter((j) => !calls.includes(j))).toEqual([]);
  });

  it("starts no Wildlife job and every core job with only a General account", async () => {
    const wildlife = await runStartup([["wildlife"]]);
    const general = await runStartup([["general"]]);
    expect(general.filter((j) => WILDLIFE_JOBS.includes(j))).toEqual([]);
    // Picture vectors are core: without Wildlife they start where Wildlife's catch-up would.
    expect(general).toEqual(
      wildlife
        .map((j) => (j === "runEmbeddingBackfill" ? "runPictureVectorBackfill" : j))
        .filter((j) => !WILDLIFE_JOBS.includes(j)),
    );
  });
});
