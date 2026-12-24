// Background work started once the server is listening. Wildlife's jobs run only when some account
// has Wildlife on (lib/modes.ts); the rest is core and runs for every mode.
import type { FastifyBaseLogger } from "fastify";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { pool } from "@lifer/core/db.js";
import { watchLibraryFolder } from "@lifer/core/lib/libraryFolder.js";
import { readLocalSettings, writeLocalSettings } from "@lifer/core/localSettings.js";
import { installHasMode } from "./lib/modes.js";
import { initNetworkShares } from "./storageVolumes/networkShares.js";
import { runEmbeddingBackfill } from "./species/embeddingBackfill.js";
import { backfillTakenAtOffsets } from "./captures/takenAtLocal.js";
import { scheduleArchiveHealth } from "./originals/health.js";
import { scheduleMovedPhotos } from "./movedPhotos/relink.js";
import { scheduleVersionGrouping } from "./uploads/versionGrouping.js";
import { scheduleHdrRenditions } from "./photos/hdr/renditions.js";
import { scheduleSmartTagSuggestions } from "./smartTags/suggestionPass.js";
import { preferEditedCoversLater } from "./collection/defaultCardCrop.js";
import { coverClipsLater } from "./collection/coverClip.js";
import { foldNestedPackCopies, seedCatalogIfEmpty } from "./species/catalogSeedUpdate.js";
import { topUpOtherTaxaGalleries } from "./species/otherTaxaSpecies.js";
import { ensureRegionRollup } from "./regions/rollup.js";
import { warmAlbumSuggestions } from "./albums/suggestions.js";
import { startAssetAutoDownloads } from "./settings/assets.js";
import { relinkCachedReferenceFiles } from "./species/relinkReferenceFiles.js";
import { ensureGalleryEmbeddingsOnStartup } from "./species/galleryEmbeddingsAsset.js";
import { ensureIdModelOnStartup } from "./species/modelDownloadJob.js";
import { startWithheldPhotoFetch } from "./species/withheldPhotos.js";
import { kickSpeciesLists } from "./species/speciesLists/worker.js";
import { startReferencePhotoScoring } from "./species/portraitScoring.js";
import { ensureHotspotSpeciesIndex, resumePendingPackHotspots } from "./offlinePacks/download.js";
import { resumeTripFileMove } from "./trips/moveFiles.js";
import { startAccelerationSelection } from "./species/accelerationSetup.js";
import { startWatchedFolders } from "./library/watchedFolders.js";
import { startFilingQueue } from "./uploads/filingQueue.js";
import { pumpInPlace, resumeLibraryJobs, startLibraryRescan } from "./library/routes.js";
import { queueRawCatchUp } from "./library/rawCatchUp.js";
import { applyAfterImport } from "./integrations/lightroom/routes.js";
import { resumeFolderJobs } from "./imports/importJobs.js";
import { startSetAsideRetries } from "./library/setAside.js";
import { startAppImportTidy } from "./library/appStaging.js";
import { startImmichSync } from "./integrations/immich/sync.js";
import { startTreeWarming } from "./collection/tree.js";
import { getOrCreateLocalUser } from "./auth/session.js";
import { syncCollectionStateOnStartup } from "./lib/collectionState.js";
import { saveTripRecordsOnStartup } from "./lib/libraryRecords.js";

// How long background upkeep waits after the catalog is ready: the first screens load first.
const STARTUP_QUIET_MS = 8_000;

export async function startBackgroundJobs(log: FastifyBaseLogger): Promise<void> {
  // Unknown counts as Lifer's default, Wildlife on, so a failed lookup never drops its upkeep.
  const wildlife = await installHasMode("wildlife").catch(() => true);

  // Logs when the library folder goes missing under a running server.
  watchLibraryFolder();
  if (SINGLE_USER_MODE) startWatchedFolders();
  // Files waiting for a drive move onto it once it is connected.
  startFilingQueue();
  // Imports cut short by a quit carry on (paused ones stay paused), then setup's kept folders still to
  // import, once the species lists are in, and a Lightroom catalogue's marks after its photos.
  void Promise.all([resumeFolderJobs(), resumeLibraryJobs()])
    .catch((err: unknown) => log.warn({ err }, "Couldn't carry on with the imports running at quit"))
    .finally(() => {
      pumpInPlace();
      void applyAfterImport();
      void queueRawCatchUp().catch((err: unknown) => log.warn({ err }, "Couldn't queue the RAW catch-up"));
    });
  // The first start after merging the library into another library's folder imports that one's photos.
  if (SINGLE_USER_MODE && readLocalSettings().scanLibraryOnStart) {
    void getOrCreateLocalUser()
      .then((user) => {
        if (startLibraryRescan(user.id)) writeLocalSettings({ scanLibraryOnStart: undefined });
      })
      .catch((err) => log.warn({ err }, "Scanning the merged library failed"));
  }
  // Tree of life is a 10+ MB answer built in seconds; its default view stays built in the background.
  if (SINGLE_USER_MODE && wildlife) startTreeWarming(async () => (await getOrCreateLocalUser()).id, log);
  // Which network share each mount point came from, so a share mounted under a new name still resolves.
  if (SINGLE_USER_MODE) initNetworkShares().catch((err) => log.warn({ err }, "Reading the network shares failed"));

  // Background, best-effort startup work: never delays listening, and a failure only means the
  // feature waits for the next restart (or a manual retry in Settings).
  if (wildlife) {
    runEmbeddingBackfill().catch((err) => log.warn({ err }, "Species-suggestion embedding backfill failed to start"));
  }
  backfillTakenAtOffsets().catch((err) => log.warn({ err }, "Filling in photos' time zone offsets failed"));
  scheduleArchiveHealth();
  // A quiet look for photos the user moved or renamed, a few minutes after launch.
  scheduleMovedPhotos();
  scheduleVersionGrouping();
  // HDR renditions for the viewer, for new imports and photos already in the library (photos/hdr).
  scheduleHdrRenditions();
  // Smart tag suggestions from stored signals, kept in the database only for now (smartTags/).
  scheduleSmartTagSuggestions();
  if (wildlife) {
    // Automatic covers still on a RAW's preview move to an edit made since (lib/autoCovers.ts).
    preferEditedCoversLater(null);
    // Video cover loops still to render, and files no cover uses any more (collection/coverClip.ts).
    coverClipsLater(null);
  }
  // Moves species matching, and search's CLIP model, onto a GPU when this machine has a faster one
  // that gives the same answers. Core, since search needs it in every mode.
  startAccelerationSelection();

  // Seed an empty catalog (a fresh install); a no-op when the catalog already has data.
  seedCatalogIfEmpty(pool)
    .then((result) => {
      if (result.seeded) log.info({ merged: result.merged }, "Auto-seeded an empty catalog on first boot");
    })
    .catch((err) => log.warn({ err }, "Catalog auto-seed failed. Settings > Update can still be run manually."))
    // After the seed, since gallery vectors attach to catalog photos.
    .finally(async () => {
      if (wildlife) {
        // Undoes province copies an older pack install nested under a same-named province.
        await foldNestedPackCopies(pool).catch((err) => log.warn({ err }, "Couldn't fold nested province copies"));
        // The collection-state restore matches species by name, so it needs the catalog in place.
        syncCollectionStateOnStartup().catch((err) => log.warn({ err }, "collection state sync failed"));
      }
      saveTripRecordsOnStartup().catch((err) => log.warn({ err }, "trip records save failed"));
      if (wildlife) {
        await relinkCachedReferenceFiles(pool)
          .then((n) => {
            if (n) log.info({ relinked: n }, "Linked cached reference photos to a fresh database");
          })
          .catch((err) => log.warn({ err }, "Couldn't link cached reference photos"));
      }
      // Background upkeep waits until the first screens have loaded, so it never competes with them.
      setTimeout(() => {
        if (wildlife) {
          ensureGalleryEmbeddingsOnStartup(pool);
          ensureIdModelOnStartup(pool, log);
        }
        // A new install gets species recognition and the offline map without asking (autoDownloads.ts).
        void startAssetAutoDownloads(pool, log);
        if (wildlife) {
          // Picks up photos packs couldn't include that are still left to fetch.
          startWithheldPhotoFetch("startup");
          // Carries on with lists from iNaturalist that were waiting or cut short by a quit.
          kickSpeciesLists();
          // Fills species added from iNaturalist up to a full gallery, for matching (otherTaxaSpecies.ts).
          topUpOtherTaxaGalleries().catch((err) => log.warn({ err }, "Couldn't top up Other Taxa galleries"));
          // Lists eggs, nests, maps and the like after the photos of the animal itself.
          startReferencePhotoScoring();
          // Builds the Tree of life's region rollup after an update or a catalog change (regions/rollup.ts).
          void ensureRegionRollup();
        }
        // So New smart album opens with its suggestions already counted (albums/suggestions.ts).
        warmAlbumSuggestions().catch((err) => log.warn({ err }, "Couldn't count album suggestions"));
        if (wildlife) {
          // Finishes packs whose hotspots never landed (the app quit between a pack's two steps).
          resumePendingPackHotspots().catch((err) => log.warn({ err }, "Couldn't resume pending pack hotspots"));
          ensureHotspotSpeciesIndex().catch((err) => log.warn({ err }, "Couldn't index hotspots by species"));
        }
        // Carries on moving a trip's files when the app quit partway through.
        resumeTripFileMove().catch((err) => log.warn({ err }, "Couldn't resume moving a trip's files"));
        // Photos an import set aside, tried again with newer matching or a newer catalog, now and after
        // each catalog update or a drive coming back (library/setAside.ts).
        if (wildlife) startSetAsideRetries();
        // Staged copies of app imports nothing needs any more (library/appStaging.ts).
        startAppImportTidy();
        // Each linked Immich, hourly (integrations/immich/sync.ts).
        startImmichSync();
      }, STARTUP_QUIET_MS).unref();
    });
}
