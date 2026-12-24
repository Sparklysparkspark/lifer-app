// Wildlife's background work: what runs only with Wildlife on. Startup runs each step at its place
// among the core jobs (startupJobs.ts); turning Wildlife on later in the process loads the species
// catalog and then runs every step in the same order.
import type { FastifyBaseLogger } from "fastify";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { pool } from "@lifer/core/db.js";
import { createJob } from "./job.js";
import { runEmbeddingBackfill } from "../species/embeddingBackfill.js";
import { preferEditedCoversLater } from "../collection/defaultCardCrop.js";
import { coverClipsLater } from "../collection/coverClip.js";
import { foldNestedPackCopies, seedCatalogIfEmpty, waitForFirstBootCatalog } from "../species/catalogSeedUpdate.js";
import { topUpOtherTaxaGalleries } from "../species/otherTaxaSpecies.js";
import { ensureRegionRollup } from "../regions/rollup.js";
import { relinkCachedReferenceFiles } from "../species/relinkReferenceFiles.js";
import { ensureGalleryEmbeddingsOnStartup } from "../species/galleryEmbeddingsAsset.js";
import { ensureIdModelOnStartup } from "../species/modelDownloadJob.js";
import { startWithheldPhotoFetch } from "../species/withheldPhotos.js";
import { kickSpeciesLists } from "../species/speciesLists/worker.js";
import { startReferencePhotoScoring } from "../species/portraitScoring.js";
import { ensureHotspotSpeciesIndex, resumePendingPackHotspots } from "../offlinePacks/download.js";
import { startSetAsideRetries } from "../library/setAside.js";
import { startTreeWarming } from "../collection/tree.js";
import { getOrCreateLocalUser } from "../auth/session.js";
import { syncCollectionStateOnStartup } from "./collectionState.js";

export function wildlifeSteps(log: FastifyBaseLogger) {
  return {
    treeWarming() {
      // Tree of life is a 10+ MB answer built in seconds; its default view stays built in the background.
      if (SINGLE_USER_MODE) startTreeWarming(async () => (await getOrCreateLocalUser()).id, log);
    },
    embeddingBackfill() {
      runEmbeddingBackfill().catch((err) => log.warn({ err }, "Species-suggestion embedding backfill failed to start"));
    },
    covers() {
      // Automatic covers still on a RAW's preview move to an edit made since (lib/autoCovers.ts).
      preferEditedCoversLater(null);
      // Video cover loops still to render, and files no cover uses any more (collection/coverClip.ts).
      coverClipsLater(null);
    },
    // After the catalog seed.
    async afterSeed() {
      // Undoes province copies an older pack install nested under a same-named province.
      await foldNestedPackCopies(pool).catch((err) => log.warn({ err }, "Couldn't fold nested province copies"));
      // The collection-state restore matches species by name, so it needs the catalog in place.
      syncCollectionStateOnStartup().catch((err) => log.warn({ err }, "collection state sync failed"));
    },
    async relink() {
      await relinkCachedReferenceFiles(pool)
        .then((n) => {
          if (n) log.info({ relinked: n }, "Linked cached reference photos to a fresh database");
        })
        .catch((err) => log.warn({ err }, "Couldn't link cached reference photos"));
    },
    // The rest waits until the first screens have loaded.
    models() {
      ensureGalleryEmbeddingsOnStartup(pool);
      ensureIdModelOnStartup(pool, log);
    },
    catalogUpkeep() {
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
    },
    hotspots() {
      // Finishes packs whose hotspots never landed (the app quit between a pack's two steps).
      resumePendingPackHotspots().catch((err) => log.warn({ err }, "Couldn't resume pending pack hotspots"));
      ensureHotspotSpeciesIndex().catch((err) => log.warn({ err }, "Couldn't index hotspots by species"));
    },
    setAsideRetries() {
      // Photos an import set aside, tried again with newer matching or a newer catalog, now and after
      // each catalog update or a drive coming back (library/setAside.ts).
      startSetAsideRetries();
    },
  };
}

let started = false;

/** Turning Wildlife on: the species catalog load, then Wildlife's jobs. Its status is the Modes page's progress. */
export const wildlifeLoad = createJob("wildlife-load");

/** For startup, which runs the steps itself when Wildlife is already on. */
export function markWildlifeWorkStarted(): void {
  started = true;
}

/** Starts Wildlife's work once per process; false when it already started. Periodic jobs check the
 * mode before each run, so turning Wildlife off stops them without a restart. */
export function startWildlifeWork(log: FastifyBaseLogger): boolean {
  if (started) return false;
  started = true;
  const steps = wildlifeSteps(log);
  return wildlifeLoad.start(async () => {
    try {
      // A places-only first boot still loading finishes first; the species then load on top.
      await waitForFirstBootCatalog().catch(() => {});
      await seedCatalogIfEmpty(pool);
    } catch (err) {
      // Turning Wildlife on again tries once more.
      started = false;
      throw err;
    }
    steps.treeWarming();
    steps.embeddingBackfill();
    steps.covers();
    await steps.afterSeed();
    await steps.relink();
    steps.models();
    steps.catalogUpkeep();
    steps.hotspots();
    steps.setAsideRetries();
  });
}
