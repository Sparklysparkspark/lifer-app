# Speed review, December 2026

## Summary

Lifer is slow in a few specific places, and none of them is the size of the library. The owner's library is small (124 photos in the local preview mirror; 46 in the docker `lifer` DB). The time goes to five things:

1. **Catalog-wide SQL on every Collection and species page load.** The Collection queries scan all 134k species to return a few thousand rows: 220 ms warm and 370 to 775 ms cold, at any library size. On the species page, one hotspot lookup takes 334 ms to 2.3 s because a 25-million-row table has no index that starts with `species_id`.
2. **Collection waits on things it barely needs.** Before it asks for species it waits for the full pack index (7.35 MB of JSON, 663 ms on the first call after launch) and the full region list (1.7 MB). On mount, the grid also calls `/storage-volumes`, which runs a `diskutil` subprocess per drive (196 ms). That call also writes a row, which throws away Collection's ETag cache.
3. **The photo library is on an SMB share over Tailscale.** Each uncached file check costs about 23 ms. The species page checks every original live on every open, through Node's default pool of 4 file threads, the same threads that serve thumbnails.
4. **The web app does too much at launch.** The entry script is 1.36 MB. At 3 seconds it preloads another 2.1 MB in one burst. About 75 polling requests a minute keep running while the window is hidden.
5. **Species detail and Review pages pay React's 300 ms reveal delay on first open**, because they are plain `lazy()` pages.

Already fine (measured): embedded Postgres starts in 13 to 36 ms, the API answers health in about 1 s, JIT is already off in the API pool, CLIP and ONNX run off the main thread, big lists are virtualized, and the web cache reuses ETags.

Quick wins below are each a few lines. Together they should take roughly 0.5 to 1 s off the first Collection paint, and 0.3 to 2 s off each species page open.

## How this was measured

- **API:** I built the real Fastify app in-process from `apiRoutes.ts` against the docker `lifer` DB (134k species, 2.38M `region_species` rows, 25M hotspot rows). Every pooled connection was forced to `default_transaction_read_only`, so no write was possible. All 156 parameterless GET routes plus sample ids were timed, cold then warm, and each SQL statement was logged with its duration. Heavy queries were re-run with `EXPLAIN (ANALYZE, BUFFERS)` inside `BEGIN READ ONLY`.
- **Web:** production build with sourcemaps; bytes per module were attributed with source-map-explorer.
- **Desktop:** startup timings come from `app-data/postgres-data/start.log` and from running the built API against `lifer_test`. SMB costs were measured on the live mount: stat, read, and folder walk.
- **Limits:**
  - The docker DB is a few migrations behind (`taken_at_offset_minutes` is missing). `/collection`, `/stats`, `/gallery/search` and some others returned 500 in the harness. For `/collection` and `/regions/:id/species` I patched that one column out of the SQL and timed it by hand.
  - Library-scale routes (Gallery, Stats, Search) could not be stressed with only 46 photos. Nothing below depends on library size unless it says so.

## Quick wins

Ranked by user-visible gain divided by effort.

### 1. Species page: index the hotspot lookup by species

- **What's slow:** every species page open runs `SELECT region_id FROM region_species_hotspots WHERE species_id = $1 GROUP BY region_id ORDER BY SUM(point_count) DESC LIMIT 1`.
- **Evidence:**
  - Red Fox: 2,289 ms cold, 66 ms warm. Whole route 2,716 ms cold, 85 ms warm.
  - Pileated Woodpecker: 334 ms.
  - The table is 25.4M rows and 6.9 GB, so on a laptop most species opens are cold.
- **Root cause:** the only usable index is `(region_id, species_id)`. Postgres 18 skip-scans it across 6,438 region prefixes ("Index Searches: 6438") and then reads about 25,000 heap rows. Queries at `apps/api/src/species/detail.ts:86` and `:123`.
- **Fix:** one migration, `CREATE INDEX ... ON region_species_hotspots (species_id) INCLUDE (region_id, point_count)`. The catalog seed and publish steps need to keep it.
- **Gain:** that query should drop to a few ms, saving 0.3 to 2.3 s on every species open.

### 2. Collection: stop waiting on the full pack index

- **What's slow:** with "Nearby water" ticked (the default), the first species fetch waits for `GET /offline-packs/index` (`apps/web/src/pages/CollectionPage.tsx:163-169`).
- **Evidence:**
  - 7.35 MB raw, 752 KB gzipped.
  - 663 ms on the first call after each API start (it loads the 30 MB `pack-index-cache.json`), then 47 to 76 ms.
  - Over a remote link, 752 KB is the biggest single response on the page.
- **Root cause:** Collection only needs to know which packs are downloaded, but the gate reads the whole catalog of packs.
- **Fix:** gate on `downloaded_packs` (a few rows) or a small endpoint shaped like `/offline-packs/updates-summary`, which answers in 3 ms. Fetch the full index only on the Packs page.
- **Gain:** about 0.1 to 0.7 s off the first Collection paint after each launch, plus about 750 KB less over the wire in remote mode.

### 3. `/storage-volumes`: cache the drive list and stop writing on read

- **What's slow:** 196 ms warm and 213 ms cold, with 1 ms of SQL.
- **Root cause:**
  - It runs `diskutil info` (or `df` / `findmnt`) per drive on every call (`apps/api/src/storageVolumes/volumeIdentity.ts:20-61`).
  - `GroupedSpeciesGrid.tsx:242` calls it on every Collection mount, only to learn whether more than one drive is in use (`useStorageVolumes.ts:12-24`).
  - Worse, the route runs `UPDATE storage_volumes SET last_seen_at = now()` for every connected drive (`apps/api/src/storageVolumes/routes.ts:72-77`). `storage_volumes` is one of the 22 tables whose writes bump `collection_data_version` (migration 111). So when the user has a registered drive, opening Collection invalidates Collection's own ETag, and the next visit re-runs the 220 ms query instead of getting a 304.
- **Fix:**
  - Cache the mounted-volume list for about 30 s.
  - Write `last_seen_at` only when the mount path changes, or at most hourly.
  - Give the grid a cached count instead of the full listing.
- **Gain:** about 200 ms of server work per Collection visit. With a registered drive, Collection revisits become 304s again.
- **Unverified:** whether the owner has a registered drive. That needs the embedded DB, which I did not query.

### 4. Make Species detail and Review preloadable

- **What's slow:** `App.tsx:45` and `:71` use plain `lazy()`.
- **Root cause:** per `apps/web/src/lib/preloadablePage.ts:3-5`, a pending lazy page always suspends, and React holds it for its 300 ms reveal throttle. Species detail is the most-opened page from Collection.
- **Fix:** wrap both in `preloadablePage` and preload them with the others, or on hover over a species card.
- **Gain:** 300 ms on the first species open and the first Review open each session.

### 5. Spread out the 3-second preload burst

- **What's slow:** `App.tsx:79-90` imports about 2.1 MB of JavaScript at once, 3 s after launch, just when the user starts scrolling:
  - the pmtiles and maplibre chunk, 1,122 KB
  - Stats (mostly recharts), 500 KB
  - Settings groups, 163 KB
  - about 250 KB of other pages
- **Fix:**
  - Drop `PhotoMap` and `StatsPage` from the list and preload them on sidebar hover.
  - Load the rest one per idle callback.
- **Gain:** removes a parse and compile burst. Not measured in the WebView; expect a 100 to 300 ms hitch on slower machines.

### 6. Stop polling while the window is hidden

- **What's slow:** about 80 requests a minute while idle, and about 75 of them keep running while Lifer is hidden:
  - import jobs every 5 s (`apps/web/src/lib/importJobs.ts:41`)
  - `HostOpenListener` and `PairingConsentModal` every 2 s
  - `VersionNotice` every 20 s
  - `MovedPhotosTray` every 30 s
  - `LibraryFolderBanner` every 60 s
- **Fix:** reuse `packDownloadStore.ts:43`'s `document.hidden` pause for import jobs, VersionNotice and MovedPhotosTray. The two 2 s desktop polls are deliberate, but could share one request.
- **Gain:** a quieter API and network, which matters most in remote mode over Tailscale. No direct paint gain.

### 7. Raise the libuv thread pool for the desktop API

- **What's slow:**
  - Node runs every `fs` call and every zlib (gzip) job on 4 threads by default, and nothing in the repo sets `UV_THREADPOOL_SIZE`.
  - On the SMB share an uncached stat measured 23 ms and a first 64 KB read 138 ms.
  - The species page checks every capture's original live, concurrently (`apps/api/src/species/detail.ts:319-350`, `checkFile` in `storageVolumes/networkShares.ts:244`), so 4 at a time.
  - Rendition reads for the grid queue behind those checks on the same 4 threads.
- **Estimate (not measured end to end):** a species with 200 captures means 200 checks at 23 ms over 4 threads, about 1.2 s of queued file work per open.
- **Fix:**
  - Set `UV_THREADPOOL_SIZE=16` in the API sidecar's spawn env (`apps/desktop/src-tauri/src/api.rs`) and in the Docker image.
  - Better (a bigger change): cache each original's availability for a few minutes, keyed by path.
- **Gain:** up to 4 times faster live checks, and thumbnails stop waiting behind them.

### 8. Small bundle trims

- `"sideEffects": false` in `packages/shared/package.json` drops 25 KB of `@noble` crypto the web never uses. It enters via `packages/shared/src/index.ts:36`. Check first that no shared module relies on running when imported.
- Load the PhotoVersions and Lightbox panel lazily from `App.tsx:34` (112 KB), and import `tus-js-client` inside the upload function (52 KB, via `useCollectionData.ts:6` and `uploadQueue.ts:3`).
- **Gain:** about 190 KB, or 14 percent, off the 1.36 MB entry script, so a faster parse at every launch.

### 9. Review Compare: fetch suggestions in parallel

- `ReviewPage.tsx:160-172` asks for each photo's suggestions one after another, so N photos cost N round trips.
- **Fix:** run up to 4 at a time.
- **Gain:** Compare fills in about 4 times faster, more over a remote link.

## Bigger projects

### A. Collection and region checklist SQL: start from the candidate species, not the whole catalog

- **Evidence (JIT off, as the API runs them, warm then cold):**

  | Query                                      | Warm   | Cold   |
  | ------------------------------------------ | ------ | ------ |
  | `GET /collection`                          | 221 ms | 367 ms |
  | `GET /collection/count`                    | 128 ms | 166 ms |
  | `GET /regions/:id/species` (United States) | 221 ms | 774 ms |
  | `GET /regions/:id/species/count`           | 113 ms | 372 ms |

  These costs do not depend on library size. A user with 36 species gets 2,759 rows from `/collection`, about 3.4 MB as raw rows.

- **Root cause:**
  - `collectionQuerySql` and `COLLECTION_WHERE` (`apps/api/src/collection/routes.ts:117-160`) start from a parallel seq scan of `species` (128k rows), hash-join traits, rarity and user tables, and only then filter down to owned species plus `unlocked`.
  - The region checklist (`apps/api/src/regions/checklist.ts:434-452`) does the same: seq scan of 133,954 species, hash join to 11,304 US rows, then filtering.
  - `pack_regions` re-resolves all 5,229 regions on every request (about 75 ms cold).
- **Fix:**
  - Build the candidate id set first: owned species, `unlocked`, and user additions. Then join `species` by primary key.
  - Cache `pack_regions` per process, cleared when `downloaded_packs` changes.
  - Give `/regions/:id/species` and its count the same `collectionVersion` ETag that `/collection` already has, so revisits are 304s.
- **Gain:** expect 220 ms to drop to roughly 30 to 60 ms (estimate, from the plan's cost split), with 304s on revisits. Medium effort, because the obscurity, archive and sea-zone rules must stay identical; `collectionQuery.integration.test.ts` covers them.
- **Do not reintroduce JIT:** with JIT on, the same `/collection` query took 1,725 ms warm (JIT alone 2.4 s). `packages/core/src/db.ts:15` passes `-c jit=off`, so it is right today. Any new pool or script used interactively must keep that option. The embedded Postgres config could also set `jit = off` as a backstop (`apps/desktop/src-tauri/src/embedded_db.rs:165-185`).

### B. `/regions` (1.7 MB) has no ETag

- 62 ms warm and 1.7 MB raw (245 KB gzipped) for 5,228 rows. It is on Collection's critical path and is fetched again each session (`apps/web/src/hooks/useRegions.ts:5`).
- **Fix:** a stamp ETag like `/regions/boundaries` already uses (count plus xmin sum), or trim the fields the picker does not need.
- **Gain:** about 250 KB and one parse per launch; more in remote mode.

### C. SMB-walking background jobs after launch

From the desktop pass. Each of these pays about 23 ms per file on the Tailscale share and competes with browsing in the first minutes:

- **Watched folders:** after each launch they re-stat every file, because the per-folder cache lives only in memory (`apps/api/src/library/watchedFolders.ts:41,48-60`; polls every 30 s at `:21`). 10,000 files is about 4 minutes of back-to-back SMB calls.
  - **Fix:** persist the folder summaries (mtime, count, bytes, newest).
- **HDR rendition pass:** a 30 s tick reads originals and runs per-pixel Float32 loops on the main thread (`apps/api/src/photos/hdr/render.ts`, `fromLinear` and `fromSignal`).
  - **Fix:** move that math into the existing inference worker.
- **Archive health:** runs 3 minutes after launch, then every 6 hours (`apps/api/src/originals/health.ts:26-27`). It is already rate-capped.
- **General fix:** pause these jobs while interactive requests are in flight.

### D. Tree of life rebuild on the main thread

- `apps/api/src/collection/tree.ts:334` runs `JSON.stringify(buildTree(...))` on the event loop. The code itself describes the result as "10+ MB … built in seconds". The 10 s warm tick (`:363-373`) rebuilds it once data settles after an import.
- Not measured here (small library).
- **Fix:** a longer quiet period before rebuilding, or build it in a worker.

### E. Stats bundle

- `StatsPage` is 500 KB, of which recharts and its d3, redux and immer dependencies are about 450 KB, for 4 charts in `StatsCharts.tsx` and 1 in `PhotoTimeline.tsx`.
- Plain SVG charts would cut about 450 KB. Only worth it once the preload burst (quick win 5) is fixed.

## Things checked and found fine

| Area                       | Measurement or check                                                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Desktop startup            | Postgres is ready in 13 to 36 ms, with no initdb on boot. API health in 0.8 to 1.0 s, mostly module loading. Models and scans start after listen. The window shows a styled loading page meanwhile.                      |
| Health poll and migrations | The health poll is every 300 ms (`api.rs:168`), so 50 ms would save about 125 ms on average. The migration sidecar hashes 232 files each launch, probably a few hundred ms; a stamp check could skip it. Both are small. |
| Off the main thread        | CLIP and ONNX inference run in a worker (`packages/core/src/species/inference.ts:148`). The pack index is parsed in a worker.                                                                                            |
| Web rendering              | The Collection grid, Gallery, Taxa Explorer, Collections and Trip pages are windowed. No app-wide re-render storms were found.                                                                                           |
| Web caching                | `lib/resource.ts` dedupes in-flight requests, keeps 50 answers, and uses ETags.                                                                                                                                          |
| Search                     | Debounced and capped. `/species?q=fox` takes 63 ms warm.                                                                                                                                                                 |
| Remote mode                | No Rust proxying and no per-request handshakes. Images are covered by today's `lifer-preview://` cache. HTTP/1.1's 6 connections per host remain the cap for API calls.                                                  |

## Note on the running dev app

During this review the desktop dev app (`lifer-desktop`, up about 30 hours) had no API child: nothing was listening on port 4310, and the pid in `app-data/api.pid` was dead. If that window is in use, every request fails or hangs, which would feel like slowness on its own. A rebuild and relaunch should clear it. Not investigated further.
