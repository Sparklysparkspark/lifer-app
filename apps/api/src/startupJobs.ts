// Background work started once the server is listening. Wildlife's jobs (lib/wildlifeWork.ts) run
// only when some account has Wildlife on (lib/modes.ts); the rest is core and runs for every mode.
import type { FastifyBaseLogger } from "fastify";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { pool } from "@lifer/core/db.js";
import { watchLibraryFolder } from "@lifer/core/lib/libraryFolder.js";
import { readLocalSettings, writeLocalSettings } from "@lifer/core/localSettings.js";
import { installHasMode } from "./lib/modes.js";
import { markWildlifeWorkStarted, wildlifeSteps } from "./lib/wildlifeWork.js";
import { initNetworkShares } from "./storageVolumes/networkShares.js";
import { backfillTakenAtOffsets } from "./captures/takenAtLocal.js";
import { scheduleArchiveHealth } from "./originals/health.js";
import { scheduleMovedPhotos } from "./movedPhotos/relink.js";
import { scheduleVersionGrouping } from "./uploads/versionGrouping.js";
import { scheduleHdrRenditions } from "./photos/hdr/renditions.js";
import { scheduleSmartTagSuggestions } from "./smartTags/suggestionPass.js";
import { seedCatalogIfEmpty } from "./species/catalogSeedUpdate.js";
import { warmAlbumSuggestions } from "./albums/suggestions.js";
import { startAssetAutoDownloads } from "./settings/assets.js";
import { resumeTripFileMove } from "./trips/moveFiles.js";
import { startAccelerationSelection } from "./species/accelerationSetup.js";
import { startWatchedFolders } from "./library/watchedFolders.js";
import { startFilingQueue } from "./uploads/filingQueue.js";
import { pumpInPlace, resumeLibraryJobs, startLibraryRescan } from "./library/routes.js";
import { queueRawCatchUp } from "./library/rawCatchUp.js";
import { applyAfterImport, startLightroomSync } from "./integrations/lightroom/routes.js";
import { resumeFolderJobs } from "./imports/importJobs.js";
import { startAppImportTidy } from "./library/appStaging.js";
import { startImmichSync } from "./integrations/immich/sync.js";
import { startPublishing } from "./publish/run.js";
import { getOrCreateLocalUser } from "./auth/session.js";
import { runPictureVectorBackfill } from "./species/embeddingBackfill.js";
import { saveTripRecordsOnStartup } from "./lib/libraryRecords.js";

// How long background upkeep waits after the catalog is ready: the first screens load first.
const STARTUP_QUIET_MS = 8_000;

export async function startBackgroundJobs(log: FastifyBaseLogger): Promise<void> {
  // Unknown counts as Lifer's default, Wildlife on, so a failed lookup never drops its upkeep.
  const wildlife = await installHasMode("wildlife").catch(() => true);
  const w = wildlifeSteps(log);
  if (wildlife) markWildlifeWorkStarted();

  // Logs when the library folder goes missing under a running server.
  watchLibraryFolder();
  if (SINGLE_USER_MODE) startWatchedFolders();
  // Keep in step with Lightroom: a catalogue is read again once Lightroom has finished with it.
  if (SINGLE_USER_MODE) startLightroomSync();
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
  if (wildlife) w.treeWarming();
  // Which network share each mount point came from, so a share mounted under a new name still resolves.
  if (SINGLE_USER_MODE) initNetworkShares().catch((err) => log.warn({ err }, "Reading the network shares failed"));

  // Background, best-effort startup work: never delays listening, and a failure only means the
  // feature waits for the next restart (or a manual retry in Settings).
  if (wildlife) w.embeddingBackfill();
  // Picture vectors for every mode; with Wildlife on its own step starts the same job just above.
  else runPictureVectorBackfill().catch((err) => log.warn({ err }, "Picture vector backfill failed to start"));
  backfillTakenAtOffsets().catch((err) => log.warn({ err }, "Filling in photos' time zone offsets failed"));
  scheduleArchiveHealth();
  // A quiet look for photos the user moved or renamed, a few minutes after launch.
  scheduleMovedPhotos();
  scheduleVersionGrouping();
  // HDR renditions for the viewer, for new imports and photos already in the library (photos/hdr).
  scheduleHdrRenditions();
  // Smart tag suggestions from stored signals, kept in the database only for now (smartTags/).
  scheduleSmartTagSuggestions();
  if (wildlife) w.covers();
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
      if (wildlife) await w.afterSeed();
      saveTripRecordsOnStartup().catch((err) => log.warn({ err }, "trip records save failed"));
      if (wildlife) await w.relink();
      // Background upkeep waits until the first screens have loaded, so it never competes with them.
      setTimeout(() => {
        if (wildlife) w.models();
        // A new install gets species recognition and the offline map without asking (autoDownloads.ts).
        void startAssetAutoDownloads(pool, log);
        if (wildlife) w.catalogUpkeep();
        // So New smart album opens with its suggestions already counted (albums/suggestions.ts).
        warmAlbumSuggestions().catch((err) => log.warn({ err }, "Couldn't count album suggestions"));
        if (wildlife) w.hotspots();
        // Carries on moving a trip's files when the app quit partway through.
        resumeTripFileMove().catch((err) => log.warn({ err }, "Couldn't resume moving a trip's files"));
        if (wildlife) w.setAsideRetries();
        // Staged copies of app imports nothing needs any more (library/appStaging.ts).
        startAppImportTidy();
        // Each linked Immich, hourly (integrations/immich/sync.ts).
        startImmichSync();
        // Publish destinations, every 15 minutes (publish/run.ts).
        startPublishing();
        // A library scan for vehicle photos that a quit cut short carries on.
        void installHasMode("vehicles")
          // Loaded only then, so no vehicle code runs for an install without Vehicles.
          .then(async (on) => (on ? (await import("./vehicles/findInLibrary.js")).resumeVehicleScans() : undefined))
          .catch((err: unknown) => log.warn({ err }, "Couldn't carry on looking for vehicle photos"));
      }, STARTUP_QUIET_MS).unref();
    });
}
