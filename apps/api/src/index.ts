import path from "node:path";
import { constants as zlibConstants } from "node:zlib";
import { existsSync, mkdirSync } from "node:fs";
import Fastify, { type FastifyError } from "fastify";
import cookie from "@fastify/cookie";
import compress from "@fastify/compress";
import multipart from "@fastify/multipart";
import staticFiles from "@fastify/static";
import helmet from "@fastify/helmet";
import {
  APP_DATA_DIR,
  APP_VERSION,
  desktopModeStartupError,
  MAX_JSON_BODY_BYTES,
  MAX_UPLOAD_BYTES,
  RATE_LIMIT_PER_MINUTE,
  PORT,
  SINGLE_USER_MODE,
  WEB_DIST_DIR,
  MAPS_DIR,
  TRUST_PROXY,
} from "@lifer/core/config.js";
import { desktopRequestGate } from "./auth/desktopGate.js";
import { recoverInterruptedStorageMigration } from "./settings/routes.js";
import { libraryMoveGate } from "./settings/storageMove.js";
import { apiRoutes, apiVersionAlias } from "./apiRoutes.js";
import { Type } from "typebox";
import { installSchemas, replyToValidationError } from "./lib/schema.js";
import { syncLibraryRootsFromEnv } from "./storageVolumes/syncLibraryRoots.js";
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
import { startWithheldPhotoFetch, stopWithheldPhotoFetch } from "./species/withheldPhotos.js";
import { kickSpeciesLists, stopSpeciesLists } from "./species/speciesLists/worker.js";
import { startReferencePhotoScoring } from "./species/portraitScoring.js";
import { ensureHotspotSpeciesIndex, resumePendingPackHotspots } from "./offlinePacks/download.js";
import { resumeTripFileMove } from "./trips/moveFiles.js";
import { startAccelerationSelection } from "./species/accelerationSetup.js";
import { pool, warmPool } from "@lifer/core/db.js";
import { stopInference } from "@lifer/core/species/inference.js";
import { closeExiftool } from "./uploads/exif.js";
import { diskFullBody } from "./lib/importSpace.js";
import { cspDirectives } from "./csp.js";
import { friendlyFsErrorMessage } from "./lib/friendlyFsError.js";
import { registerRateLimit } from "./lib/rateLimit.js";
import { checkWritableDir } from "./lib/writableDir.js";
import { startEventLoopWatchdog } from "./lib/eventLoopWatchdog.js";
import { startParentWatchdog } from "./lib/parentWatchdog.js";
import { LibraryFolderUnavailableError, watchLibraryFolder } from "@lifer/core/lib/libraryFolder.js";
import { startWatchedFolders } from "./library/watchedFolders.js";
import { startFilingQueue } from "./uploads/filingQueue.js";
import { pumpInPlace, resumeLibraryJobs, startLibraryRescan } from "./library/routes.js";
import { queueRawCatchUp } from "./library/rawCatchUp.js";
import { applyAfterImport } from "./integrations/lightroom/routes.js";
import { resumeFolderJobs } from "./imports/importJobs.js";
import { startSetAsideRetries } from "./library/setAside.js";
import { startAppImportTidy } from "./library/appStaging.js";
import { startImmichSync } from "./integrations/immich/sync.js";
import { readLocalSettings, writeLocalSettings } from "@lifer/core/localSettings.js";
import { startTreeWarming } from "./collection/tree.js";
import { getOrCreateLocalUser } from "./auth/session.js";
import { registerCollectionStateSaving, syncCollectionStateOnStartup } from "./lib/collectionState.js";
import { registerLibraryRecordSaving, saveTripRecordsOnStartup } from "./lib/libraryRecords.js";
import { isBlockedCrossSiteWrite } from "@lifer/core/lib/requestGuard.js";
import { startMaintenance } from "./lib/maintenance.js";
import { log } from "@lifer/core/lib/log.js";
import { servesWebApp } from "./lib/spaFallback.js";
import { registerHealthRoute } from "./lib/health.js";
import { trustProxyHint } from "./lib/trustProxyHint.js";
import { encryptStoredInatTokens } from "./inaturalist/tokenStore.js";
import { encryptStoredShareTokens } from "./shares/routes.js";
import { buildReport, isUndiciPausedParserAssert, saveCrashReport } from "./crashReports/report.js";

// How long background upkeep waits after the catalog is ready: the first screens load first.
const STARTUP_QUIET_MS = 8_000;

const desktopModeError = desktopModeStartupError(process.env);
if (desktopModeError) {
  log.error(`[startup] ${desktopModeError}`);
  process.exit(1);
}

// Resolve an interrupted storage-location move before serving any request against DATA_DIR.
await recoverInterruptedStorageMigration();
await syncLibraryRootsFromEnv();

// Named in the log at startup, rather than found by the first upload or catalog update.
const appDataError = await checkWritableDir(APP_DATA_DIR);
if (appDataError) {
  log.error(
    { err: appDataError },
    `[startup] Lifer can't write to ${APP_DATA_DIR}, so uploads, thumbnails and catalog updates will fail. ` +
      "Give that folder to the user Lifer runs as (in Docker, PUID:PGID, 568:568 by default).",
  );
}

startParentWatchdog();

// Secrets older versions stored as plain text (iNaturalist tokens, share links) are re-stored
// encrypted (lib/secretBox.ts) before any request reads them. Reads cope with plain text too, so
// a failure here only delays it to the next start.
await Promise.all([encryptStoredInatTokens(), encryptStoredShareTokens()])
  .then(([inat, shares]) => {
    if (inat || shares) log.info({ inat, shares }, "[startup] Encrypted secrets stored by an older version");
  })
  .catch((err) => log.warn({ err }, "[startup] Couldn't encrypt stored secrets; will retry at the next start"));

// trustProxy: see config.ts TRUST_PROXY.
const app = Fastify({
  loggerInstance: log,
  bodyLimit: MAX_JSON_BODY_BYTES,
  trustProxy: TRUST_PROXY,
  rewriteUrl: apiVersionAlias,
});

// Route these to the app log and a local crash report (crashReports/report.ts), offered on the
// next launch. An uncaught exception may leave state half-updated, so it still exits. A rejection
// repeating in a loop is reported once.
const reportedRejections = new Set<string>();
process.on("unhandledRejection", (reason) => {
  app.log.error({ err: reason }, "Unhandled promise rejection");
  const report = buildReport("server-rejection", reason);
  if (reportedRejections.has(report.message)) return;
  reportedRejections.add(report.message);
  saveCrashReport(report);
});
// The known undici assertion leaves no state half-updated, so the process stays up. Saved as a
// survived error at most hourly so the maintainer still sees it.
let undiciAssertReportedAt = 0;
process.on("uncaughtException", (err) => {
  if (isUndiciPausedParserAssert(err)) {
    app.log.warn({ err }, "Node fetch assertion after a server closed a busy download; kept running");
    if (Date.now() - undiciAssertReportedAt < 60 * 60_000) return;
    undiciAssertReportedAt = Date.now();
    const report = buildReport("server-rejection", err);
    saveCrashReport({ ...report, message: `Handled, kept running. ${report.message}` });
    return;
  }
  app.log.error({ err }, "Uncaught exception, exiting");
  saveCrashReport(buildReport("server-exception", err));
  process.exit(1);
});

// Node as PID 1 ignores unhandled SIGTERM, so Docker would kill it after 10s. The timer caps
// a slow close.
let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info(`${signal} received, shutting down`);
  setTimeout(() => process.exit(0), 5000).unref();
  stopWithheldPhotoFetch();
  void stopSpeciesLists();
  await app.close().catch((err) => app.log.warn({ err }, "Server close failed"));
  await Promise.allSettled([stopInference(), closeExiftool()]);
  await pool.end().catch(() => {});
  process.exit(0);
}
process.on("SIGTERM", (signal) => void shutdown(signal));
process.on("SIGINT", (signal) => void shutdown(signal));

// Restarts the server if it ever freezes, instead of leaving the page down until a manual restart.
startEventLoopWatchdog(app);
// Keeps archived/hidden/seen/target species in the library too, so a fresh install gets them back.
registerCollectionStateSaving(app);
registerLibraryRecordSaving(app);

// Behind a reverse proxy with TRUST_PROXY unset, say once how to fix it (lib/trustProxyHint.ts).
if (!SINGLE_USER_MODE) app.addHook("onRequest", trustProxyHint(app.log, process.env.TRUST_PROXY));

// Cross-site write guard, both modes: a page on another site can still make the browser send
// our cookie on a POST. See lib/requestGuard.ts.
app.addHook("onRequest", async (request, reply) => {
  if (isBlockedCrossSiteWrite(request.method, request.headers, [request.headers.host, request.host])) {
    return reply.code(403).send({ error: "Cross-site request blocked" });
  }
});

app.addHook("onRequest", libraryMoveGate);

// Every error response is { error: string, code?: string } (see integrations/openapi.ts).
// File permission errors (macOS folder access) get one actionable message for every route.
installSchemas(app);
app.setErrorHandler((err, request, reply) => {
  // Schema validation (lib/schema.ts): 400 with what was wrong, or the route's own answer.
  if (replyToValidationError(err as FastifyError, request, reply)) return;
  const code = (err as NodeJS.ErrnoException).code;
  const statusCode = (err as { statusCode?: number }).statusCode ?? 500;
  const full = diskFullBody(err);
  if (full) return reply.code(507).send(full);
  // Says which folder is gone and what to do; the code lets the app bring its banner back.
  if (err instanceof LibraryFolderUnavailableError) {
    return reply.code(503).send({ error: err.message, code: "library_folder_unavailable" });
  }
  if (code === "EPERM" || code === "EACCES" || code === "ENOENT") {
    if (statusCode >= 500) request.log.error({ err }, "File system error");
    return reply.code(statusCode).send({ error: friendlyFsErrorMessage(err) });
  }
  // A 5xx message can carry SQL, paths or stack detail, so it goes to the log only.
  if (statusCode >= 500) {
    request.log.error({ err }, "Request failed");
    return reply.code(statusCode).send({ error: "Internal server error" });
  }
  reply.code(statusCode).send({ error: (err as Error).message || "Request failed" });
});

await app.register(cookie);

// Desktop mode has no sign-in: loopback Host headers, unrelayed requests and, past the public
// routes, the desktop app's own credential only (auth/desktopGate.ts). Registered after the cookie
// plugin, whose own onRequest hook parses the credential cookie.
if (SINGLE_USER_MODE) app.addHook("onRequest", desktopRequestGate(PORT));

// Servers only: see config.ts RATE_LIMIT_PER_MINUTE.
if (!SINGLE_USER_MODE) await registerRateLimit(app, RATE_LIMIT_PER_MINUTE);

// Security headers. ipc: is the desktop shell's bridge. No HSTS, since plain http on a home
// network is supported and a reverse proxy can add it.
await app.register(helmet, {
  contentSecurityPolicy: {
    useDefaults: false,
    directives: cspDirectives(SINGLE_USER_MODE),
  },
  crossOriginEmbedderPolicy: false,
  frameguard: { action: "deny" },
  referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  strictTransportSecurity: false,
});
// Compress text responses on servers. Off in desktop mode, where it would only cost CPU.
// Brotli level 5 is nearly as small as the maximum and much cheaper on a NAS.
if (!SINGLE_USER_MODE) {
  await app.register(compress, {
    threshold: 1024,
    brotliOptions: { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } },
  });
}
// Per-file cap. 0 would make the plugin fall back to bodyLimit, so "no cap" is passed as Infinity.
await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES > 0 ? MAX_UPLOAD_BYTES : Infinity } });

// No CORS plugin: Vite proxies /api to this server in dev, and in production this server
// serves the web app itself, so cross-origin requests are never expected.
await app.register(apiRoutes, { prefix: "/api" });

registerHealthRoute(app);

// Set at Docker build time, for the web app's update banner. "dev" never shows an update.
app.get("/version", { schema: { response: { 200: Type.Object({ version: Type.String() }) } } }, async () => ({
  version: APP_VERSION,
}));

// Offline basemap tiles. The folder is created up front so the route works once the map arrives.
// decorateReply: false because the web app registration below owns reply.sendFile().
mkdirSync(MAPS_DIR, { recursive: true });
await app.register(staticFiles, { root: MAPS_DIR, prefix: "/maps/", decorateReply: false });

// Serves the built web app on the same origin. Absent in local dev, where Vite serves it.
if (existsSync(WEB_DIST_DIR)) {
  await app.register(staticFiles, {
    root: WEB_DIST_DIR,
    // Hashed files under assets/ can be cached forever; index.html is always re-checked.
    setHeaders: (res, filePath) => {
      if (filePath.includes(`${path.sep}assets${path.sep}`))
        res.header("Cache-Control", "public, max-age=31536000, immutable");
      else res.header("Cache-Control", "no-cache");
    },
  });
  // SPA fallback: an app route that isn't a static file gets index.html for client routing.
  app.setNotFoundHandler((request, reply) => {
    if (!servesWebApp(request.url)) return reply.code(404).send({ error: "Not found" });
    return reply.sendFile("index.html");
  });
}

warmPool();
try {
  // Desktop mode signs every request in, so it binds to loopback only.
  await app.listen({ port: PORT, host: SINGLE_USER_MODE ? "127.0.0.1" : "0.0.0.0" });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

startMaintenance(app.log);

// Logs when the library folder goes missing under a running server.
watchLibraryFolder();
if (SINGLE_USER_MODE) startWatchedFolders();
// Files waiting for a drive move onto it once it is connected.
startFilingQueue();
// Imports cut short by a quit carry on (paused ones stay paused), then setup's kept folders still to
// import, once the species lists are in, and a Lightroom catalogue's marks after its photos.
void Promise.all([resumeFolderJobs(), resumeLibraryJobs()])
  .catch((err: unknown) => app.log.warn({ err }, "Couldn't carry on with the imports running at quit"))
  .finally(() => {
    pumpInPlace();
    void applyAfterImport();
    void queueRawCatchUp().catch((err: unknown) => app.log.warn({ err }, "Couldn't queue the RAW catch-up"));
  });
// The first start after merging the library into another library's folder imports that one's photos.
if (SINGLE_USER_MODE && readLocalSettings().scanLibraryOnStart) {
  void getOrCreateLocalUser()
    .then((user) => {
      if (startLibraryRescan(user.id)) writeLocalSettings({ scanLibraryOnStart: undefined });
    })
    .catch((err) => app.log.warn({ err }, "Scanning the merged library failed"));
}
// Tree of life is a 10+ MB answer built in seconds; its default view stays built in the background.
if (SINGLE_USER_MODE) startTreeWarming(async () => (await getOrCreateLocalUser()).id, app.log);
// Which network share each mount point came from, so a share mounted under a new name still resolves.
if (SINGLE_USER_MODE) initNetworkShares().catch((err) => app.log.warn({ err }, "Reading the network shares failed"));

// Background, best-effort startup work: never delays listening, and a failure only means the
// feature waits for the next restart (or a manual retry in Settings).
runEmbeddingBackfill().catch((err) => app.log.warn({ err }, "Species-suggestion embedding backfill failed to start"));
backfillTakenAtOffsets().catch((err) => app.log.warn({ err }, "Filling in photos' time zone offsets failed"));
scheduleArchiveHealth();
// A quiet look for photos the user moved or renamed, a few minutes after launch.
scheduleMovedPhotos();
scheduleVersionGrouping();
// HDR renditions for the viewer, for new imports and photos already in the library (photos/hdr).
scheduleHdrRenditions();
// Smart tag suggestions from stored signals, kept in the database only for now (smartTags/).
scheduleSmartTagSuggestions();
// Automatic covers still on a RAW's preview move to an edit made since (lib/autoCovers.ts).
preferEditedCoversLater(null);
// Video cover loops still to render, and files no cover uses any more (collection/coverClip.ts).
coverClipsLater(null);
// Moves species matching onto a GPU when this machine has a faster one that gives the same answers.
startAccelerationSelection();

// Seed an empty catalog (a fresh install); a no-op when the catalog already has data.
seedCatalogIfEmpty(pool)
  .then((result) => {
    if (result.seeded) app.log.info({ merged: result.merged }, "Auto-seeded an empty catalog on first boot");
  })
  .catch((err) => app.log.warn({ err }, "Catalog auto-seed failed. Settings > Update can still be run manually."))
  // After the seed, since gallery vectors attach to catalog photos.
  .finally(async () => {
    // Undoes province copies an older pack install nested under a same-named province.
    await foldNestedPackCopies(pool).catch((err) => app.log.warn({ err }, "Couldn't fold nested province copies"));
    // The collection-state restore matches species by name, so it needs the catalog in place.
    syncCollectionStateOnStartup().catch((err) => app.log.warn({ err }, "collection state sync failed"));
    saveTripRecordsOnStartup().catch((err) => app.log.warn({ err }, "trip records save failed"));
    await relinkCachedReferenceFiles(pool)
      .then((n) => {
        if (n) app.log.info({ relinked: n }, "Linked cached reference photos to a fresh database");
      })
      .catch((err) => app.log.warn({ err }, "Couldn't link cached reference photos"));
    // Background upkeep waits until the first screens have loaded, so it never competes with them.
    setTimeout(() => {
      ensureGalleryEmbeddingsOnStartup(pool);
      ensureIdModelOnStartup(pool, app.log);
      // A new install gets species recognition and the offline map without asking (autoDownloads.ts).
      void startAssetAutoDownloads(pool, app.log);
      // Picks up photos packs couldn't include that are still left to fetch.
      startWithheldPhotoFetch("startup");
      // Carries on with lists from iNaturalist that were waiting or cut short by a quit.
      kickSpeciesLists();
      // Fills species added from iNaturalist up to a full gallery, for matching (otherTaxaSpecies.ts).
      topUpOtherTaxaGalleries().catch((err) => app.log.warn({ err }, "Couldn't top up Other Taxa galleries"));
      // Lists eggs, nests, maps and the like after the photos of the animal itself.
      startReferencePhotoScoring();
      // Builds the Tree of life's region rollup after an update or a catalog change (regions/rollup.ts).
      void ensureRegionRollup();
      // So New smart album opens with its suggestions already counted (albums/suggestions.ts).
      warmAlbumSuggestions().catch((err) => app.log.warn({ err }, "Couldn't count album suggestions"));
      // Finishes packs whose hotspots never landed (the app quit between a pack's two steps).
      resumePendingPackHotspots().catch((err) => app.log.warn({ err }, "Couldn't resume pending pack hotspots"));
      ensureHotspotSpeciesIndex().catch((err) => app.log.warn({ err }, "Couldn't index hotspots by species"));
      // Carries on moving a trip's files when the app quit partway through.
      resumeTripFileMove().catch((err) => app.log.warn({ err }, "Couldn't resume moving a trip's files"));
      // Photos an import set aside, tried again with newer matching or a newer catalog, now and after
      // each catalog update or a drive coming back (library/setAside.ts).
      startSetAsideRetries();
      // Staged copies of app imports nothing needs any more (library/appStaging.ts).
      startAppImportTidy();
      // Each linked Immich, hourly (integrations/immich/sync.ts).
      startImmichSync();
    }, STARTUP_QUIET_MS).unref();
  });
