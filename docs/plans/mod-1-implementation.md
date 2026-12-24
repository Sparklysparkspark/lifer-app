# MOD-1 implementation plan: Core and Wildlife split, invisible

Status: plan, 2026-12-22. No code changed. Breaks down MOD-1 from [One archive app with modes](./modular-photo-apps.md)
("Architecture: core plus modes", "Phases"). Task prefix `MOD1-`.

**Goal.** Lifer looks and behaves exactly as today. Underneath, the code gains the seams every later mode needs:
a mode on every photo, a modes setting per person, Wildlife's background work and pages behind that setting, shared
features reading every mode, sync carrying photos without a species, and place data that loads without species.

**How we know it's invisible.** Every existing API, web and integration test passes unchanged, a screenshot pass of
every main page matches before and after, a real-shaped database migrates with identical `captures` rows, and
startup does the same work in the same time for a Wildlife install. Each seam also gets one new test that flips it
(a `general` photo inserted by the test, or `modes = '{general}'`) to prove the seam works, since nothing in MOD-1
can create a non-wildlife photo on its own.

**Models.** Opus 5.5 builds and reviews schema, sync, data, engine and file-writing work. Sonnet 5.5 builds simple
UI wiring and docs, with the review split from the 1.0 plan (Opus reviews anything touching data or startup).

## Standing rules for every task

- Commits: organised, themed commits on main, no branches or PRs, no AI attribution. Never `git add -A`, never
  stash; `git add -p` for any file another session may also touch.
- The other helper's set-aside, Lightroom, folder tree and Review work is committed (2026-12-23), so wave 4's files
  are free.
- Migrations and integration tests run with `DATABASE_URL` pointing at `lifer_test`, never `lifer`.
- Any API server started outside vitest (screens harness, manual checks) runs with `HOME` set to a scratch folder.
- No rebuild of the desktop dev app while any worker is editing `apps/web` or `apps/api`.
- No em dashes in code, comments, copy or docs. Short why-comments only.
- UI tasks follow `docs/plans/ux-rules.md`; nothing in MOD-1 should look different, so the HIG check is "matches
  the before screenshot".

## Migration numbers

| Number | File                     | Task    |
| ------ | ------------------------ | ------- |
| 240    | `240_capture_domain.sql` | MOD1-01 |
| 241    | `241_user_modes.sql`     | MOD1-02 |

Main's latest before MOD-1 is `239_collection_version_region_view_tables.sql`. 235 and 237 were never used; leave
the gaps. **The vehicles branch must renumber:** its `240_vehicles.sql` collides with MOD-1's 240 and duplicates
its domain column and views. When VEH-1 is rebased (MOD-6), its migration becomes the next free number above 241
(242 or later, whatever main holds then), drops its own `captures_all.domain`, CHECK and view statements (240
already did them, with `general` and `sports` allowed too), and replaces `users.vehicles_enabled` with
`'vehicles' = ANY(users.modes)`. `npm run check:migrations` catches a duplicate number but not duplicated DDL, so the
rebase must remove those statements by hand.

## Waves

Tasks in one wave edit disjoint files and can run in parallel. A wave starts when the one before it is committed.

| Wave | Tasks                                   | Workers          | Why this order                                                    |
| ---- | --------------------------------------- | ---------------- | ----------------------------------------------------------------- |
| 1    | MOD1-01, MOD1-02 (one worker, in order) | 1 Opus           | The schema and the setting everything else reads                  |
| 2    | MOD1-03 to MOD1-07                      | 3 Opus, 2 Sonnet | Gating, seed split, sync and the web shell, all on separate files |
| 3    | MOD1-08 to MOD1-11                      | 4 Opus           | Shared features move to `library_captures`, one area per worker   |
| 4    | MOD1-12, MOD1-13                        | 1 Sonnet, 1 Opus | Files the other helper owns today; starts after their commit      |
| 5    | MOD1-14                                 | 1 Opus           | Verification pass over the whole of MOD-1                         |

---

## Wave 1: foundation

### MOD1-01 Capture domain and the two views (migration 240)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `packages/data-pipeline/migrations/240_capture_domain.sql` (new);
  `packages/shared/src/modes.ts` (new: `MODES = ["wildlife", "vehicles", "general", "sports"] as const` and
  `type Mode`), exported from `packages/shared/src/index.ts`;
  `packages/data-pipeline/src/migration240.integration.test.ts` (new);
  `docs/docs/contributing/data-model.md` and `database-migrations.md` (a short paragraph on the two views).
- **What changes:** taken from the vehicles branch's `240_vehicles.sql:13-25`, with `general` and `sports` added:
  - `captures_all.domain text NOT NULL DEFAULT 'wildlife' CHECK (domain IN ('wildlife', 'vehicles', 'general', 'sports'))`.
  - `ALTER COLUMN species_id DROP NOT NULL`, plus
    `CONSTRAINT captures_all_species_by_domain CHECK ((domain = 'wildlife') = (species_id IS NOT NULL))`. Add it
    `NOT VALID` and `VALIDATE` it in the same file, so the scan of existing rows takes no lock that blocks reads.
  - `DROP VIEW captures`; `CREATE VIEW captures AS SELECT * FROM captures_all WHERE deleted_at IS NULL AND hidden_at
IS NULL AND domain = 'wildlife'`; `CREATE VIEW library_captures AS SELECT * FROM captures_all WHERE deleted_at IS
NULL AND hidden_at IS NULL`. Both after the `ALTER`s, since `SELECT *` views freeze their column list
    (migrations 098, 130, 227, 236 explain why).
  - The touch trigger from 236 needs no change: a domain change is a real edit and should sync.
  - No new index. The vehicles branch's `captures_all_vehicles` partial index arrives with the feature that needs
    it (MOD-2 or MOD-6).
  - Nothing depends on the `captures` view today (checked on `lifer_test`: no dependent views, no functions), so
    the drop is safe.
- **Test that proves no behaviour change:** the new integration test migrates to 239, inserts wildlife captures
  (live, trashed, hidden), migrates to 240, and checks: `captures` returns exactly the rows it returned before;
  `library_captures` equals `captures`; every row has `domain = 'wildlife'`. Then the guard tests the main plan
  asks for, which stay forever: a `general` row with `species_id NULL` is in `library_captures` and not in
  `captures`; a `wildlife` row without a species and a `general` row with one are both rejected; both views have
  exactly `captures_all`'s columns (fails the day a migration adds a column and forgets to recreate a view).
- **Risks:** the CHECK scans `captures_all` once. On the largest real-shaped library (MOD1-14) this must stay under a
  few seconds; it runs at app start on the desktop's embedded Postgres.

### MOD1-02 The modes setting (migration 241)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `packages/data-pipeline/migrations/241_user_modes.sql` (new); `apps/api/src/lib/modes.ts` (new);
  `apps/api/src/settings/routes.ts` (GET `/settings` at `:122-150` gains `modes`, plus its schema);
  `packages/shared/src/settings.ts` (`modes: Mode[]` on `SettingsResponse`); `apps/web/src/hooks/useModes.ts` (new);
  regenerated `apps/web/src/api/schema.gen.ts` and `openapi.gen.json` via `npm run gen:api-types`.
- **What changes:**
  - `users.modes text[] NOT NULL DEFAULT '{wildlife}' CHECK (modes <@ ARRAY['wildlife','vehicles','general','sports']::text[]
AND cardinality(modes) >= 1)`. Existing accounts get Wildlife by the default, with no prompt; new accounts too.
  - `INSTALL_DEFAULT_MODES: Mode[] = ["wildlife"]` in `packages/shared/src/modes.ts`, shared by API and web
    (Lifer's build default; MOD-3 sets it per build). `lib/modes.ts`: `userModes(userId)`, and `installHasMode(mode)`: true when any account has the mode on, or when no account
    exists yet and the install default has it (the catalog seed runs before the first account exists). Cached in
    memory; MOD-1 has no route that changes modes, so the cache never goes stale.
  - No PUT route and no Settings UI. Lifer's modes are locked to Wildlife; tests set the column directly. The Modes
    page and its route come in MOD-3.
  - `useModes()` returns `settings?.modes ?? INSTALL_DEFAULT_MODES`, so Lifer renders Wildlife from the first frame,
    before `/settings` answers. No flash, no extra request.
- **Test that proves no behaviour change:** settings route integration test: GET `/settings` on an existing account
  returns `modes: ["wildlife"]` and every other field unchanged; `check:api-types` passes. Unit tests for
  `installHasMode` (no users, a Wildlife user, only a `{general}` user) and for `useModes` before and after settings
  load.

---

## Wave 2: gating, seed, sync and the web shell

### MOD1-03 Wildlife background work runs only when Wildlife is on

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/index.ts:300-395` only (imports `installHasMode` from MOD1-02);
  `apps/api/src/startupGating.integration.test.ts` (new).
- **What changes:** wrap the Wildlife jobs in one `if (await installHasMode("wildlife"))` block, keeping their
  order, timing and the `STARTUP_QUIET_MS` delay exactly as today:

  | Wildlife (gated)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Core (unchanged)                                                                                                                                                                                                                                                                                                                                                   |
  | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `startTreeWarming`, `runEmbeddingBackfill`, `preferEditedCoversLater`, `coverClipsLater`, `startAccelerationSelection`, the species part of the seed chain (MOD1-04), `foldNestedPackCopies`, `syncCollectionStateOnStartup`, `relinkCachedReferenceFiles`, `ensureGalleryEmbeddingsOnStartup`, `ensureIdModelOnStartup`, `startWithheldPhotoFetch`, `kickSpeciesLists`, `topUpOtherTaxaGalleries`, `startReferencePhotoScoring`, `ensureRegionRollup`, `resumePendingPackHotspots`, `ensureHotspotSpeciesIndex`, `startSetAsideRetries` | `watchLibraryFolder`, watched folders, filing queue, import resume, library rescan, network shares, `backfillTakenAtOffsets`, archive health, moved photos, version grouping, HDR renditions, smart tags, `saveTripRecordsOnStartup`, `startAssetAutoDownloads` (CLIP and the map are core), `warmAlbumSuggestions`, `resumeTripFileMove`, app import tidy, Immich |

  `startAccelerationSelection` is labelled "species matching" in its comment; confirm it doesn't also choose the
  device for search embeddings before gating it, else leave it core. `startSetAsideRetries` is gated here, in
  `index.ts`, without touching `setAside.ts`.

- **Test that proves no behaviour change:** the new test starts the API's startup routine with each job replaced by a
  spy: with a `{wildlife}` account every job starts, in today's order (snapshot of the call order); with only a
  `{general}` account none of the Wildlife column starts and every core job does. This is also the main plan's
  "Wildlife-only install starts no non-wildlife job" guard, the other way round.

### MOD1-04 Catalog seed split: places for every mode, species for Wildlife

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/species/catalogSeedUpdate.ts` (`MERGE_TABLES` at `:61-87`, `seedCatalogIfEmpty` at
  `:1330`); `apps/api/src/species/catalogSeedLoad.integration.test.ts`; `docs/plans/next-catalog-republish.md` (one
  checklist line, see below).
- **What changes:**
  - Name two table sets from `MERGE_TABLES`: `PLACES_TABLES = ["regions", "sea_zones", "gazetteer_places"]` and the
    rest as species. Today's sizes in a full install: regions 69 MB, gazetteer 61 MB (171,771 towns), sea zones
    0.8 MB, against about 3.9 GB for the species tables (`region_species` alone is 2.2 GB).
  - `seedCatalogIfEmpty`: with Wildlife on, exactly today's path (one full load, version recorded, then
    `upgradeRegionLocalities`). With Wildlife off, the existing `onlyTables` path loads `PLACES_TABLES` from the same
    bundled file and records no version, so switching Wildlife on later loads the full seed.
  - **Not in MOD-1:** a separate small places artifact. That changes the publishing pipeline and needs a catalog
    republish, which is held. Add "publish the places part as its own asset in the manifest" to the
    next-republish checklist so it rides along; the master app (MOD-3) is the first build that needs it.
  - Confirm `regions` has no foreign key into the species tables and that `gazetteer_places`' region id remap works
    with only the three tables loaded.
- **Test that proves no behaviour change:** the existing seed load and update integration tests pass unchanged (the
  Wildlife path is byte-for-byte today's). New: with only a `{general}` account and the fixture seed, an empty
  catalog loads regions, sea zones and towns, `species` stays empty, no version is recorded, and place search
  (`places/locate.ts`) finds a town.

### MOD1-05 Sync carries photos without a species

- **Model:** Opus 5.5. **Review:** Opus 5.5, plus a read of old-peer compatibility. **Size:** M.
- **Files:** `apps/api/src/sync/changes.ts` (`CAPTURE_COLUMNS` at `:115`, schema at `:26`, `capturesById` at
  `:209`, `listChanges` at `:245`), `sync/push.ts:96`, `sync/pushServer.ts:75-134`, `sync/mirror.ts:120-198`,
  `sync/routes.ts`, `apps/api/src/lib/health.ts:15` (`SYNC_PROTOCOL`), the sync integration tests,
  `docs/docs/contributing/state-and-sync.md`.
- **What changes:**
  - The capture change gains `domain` (optional on the wire; missing means `wildlife`), and `scientificName` becomes
    nullable, allowed null only when `domain` isn't `wildlife`.
  - `changes.ts:209` and `push.ts:96` become `LEFT JOIN species` (`changes.ts:245` already is).
  - Receivers first (tolerant reader): `pushServer.ts` and `mirror.ts` write `domain` and a null species for
    non-wildlife items, and today's species lookup for wildlife items. A wildlife item whose species is unknown is
    skipped exactly as today.
  - `SYNC_PROTOCOL` goes to 3. Senders send non-wildlife rows only to a peer at 3 or later: the desktop reads the
    server's protocol from `/health` before pushing; the server's changes feed takes the client's protocol as a
    query parameter, and a client that sends none (2 or older) never gets a non-wildlife row.
  - Phone sync (`sync/phone.ts`) stays wildlife-only until MOD-7.
- **Test that proves no behaviour change:** every existing sync integration and journey test passes unchanged
  (wildlife rows carry the same payload plus `domain: "wildlife"`). New: a `general` capture inserted on the server
  reaches a protocol 3 desktop mirror with a null species and its domain; a protocol 2 client's feed doesn't contain
  it and its cursor still advances past it; a desktop push of a `general` capture to a protocol 2 server is held back,
  not failed.

### MOD1-06 Web shell: home route, lazy Collection, sidebar, onboarding redirect

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (startup path). **Size:** S.
- **Files:** `apps/web/src/App.tsx` (`:6-7` imports, `:39` Taxa Explorer import, `usePreloadPages` at `:78-100`,
  route `:273`), `apps/web/src/components/AppSidebar.tsx` (`:346-377`), `apps/web/src/pages/CollectionPage.tsx`
  (`:124-129`, `:442-443`), `apps/web/src/pages/collection/useFirstRunRegion.ts:7`,
  `apps/web/src/pages/LoginPage.tsx:80`, and their tests.
- **What changes:**
  - `CollectionPage` and `ExplorerPage` become `preloadablePage(...)`. When `useModes()` includes Wildlife (always,
    in Lifer), `CollectionPage.preload()` starts at module load, in parallel with `/auth/me`, so the first paint of
    `/` waits on nothing new.
  - Home route: `/` renders Collection when Wildlife is on, else `<Navigate to="/gallery" replace />` (MOD-2
    replaces this with Library).
  - Sidebar: the Collection link, the iNaturalist link and the Review link show only with Wildlife on. Gallery, Map,
    Albums, Stats, Settings, plugins and suggested apps are core.
  - `usePreloadPages` skips Species, Review, iNaturalist, packs and the Taxa Explorer, and the country outlines,
    when Wildlife is off.
  - `startsOnboarding` takes `wildlife: boolean` and returns false without it; `LoginPage` sends a new account to
    `/onboarding` only when the account's default modes include Wildlife (always true in MOD-1).
- **Test that proves no behaviour change:** existing `App`, `AppSidebar`, `CollectionPage`, `useFirstRunRegion`
  and `LoginPage` tests pass unchanged. New: with `modes: ["general"]` the sidebar has no Collection, iNaturalist or
  Review link, `/` lands on Gallery, and no onboarding redirect happens. Startup cost is checked in MOD1-14 (first
  paint of `/` and the request waterfall).

### MOD1-07 Stats and the command palette read the setting

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `apps/web/src/pages/StatsPage.tsx` (`CollectionStatsPanel` at `:259`, `CollectionIntelligence` at
  `:288`, species captions at `:125`), `apps/web/src/components/CommandPalette.tsx` (pages list `:121-176`,
  species search `:263`, species groups `:308-349`), and their tests.
- **What changes:** with Wildlife off, Stats hides its species panels and the palette drops species search, recent
  species, the species downloads entry and "Add other taxa". The API's `stats/overview.ts` is untouched; its species
  and core parts split in MOD-2 with core Stats.
- **Test that proves no behaviour change:** existing `StatsPage` and `CommandPalette` tests pass unchanged. New: with
  `modes: ["general"]` neither species panel renders and the palette fires no `/species` request while typing.

---

## Wave 3: shared features move to `library_captures`

### The rule for what moves now

A statement moves in MOD-1 when the feature is core (albums, trips, places, time, tags, files, versions) **and** no
species field reaches its response. Moving such a statement changes no output for Lifer, since every row is wildlife.

A statement that joins `species` and returns names or ids stays on `captures` until MOD-2. Moving it now would
either do nothing (an inner join drops species-less rows anyway) or make response fields nullable, which the web
must then render; that belongs with General's Library page. Wildlife-only features stay on `captures` for good.

Each moved statement gets one test: a `general` capture inserted by the test is included (or, for import identity,
blocks a duplicate), and the existing test for the feature passes unchanged.

### Every reader of the `captures` view, and its decision

76 non-test files in `apps/api/src` and `packages/core/src` read `captures` (`grep -E "(FROM|JOIN) captures\b"`).

| Area                    | File (reads)                                                                                                                                                                                                                       | Decision                                                                                                                                                                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Import identity         | `uploads/photo.ts` (1, fingerprint dedupe `:492`), `uploads/knownFiles.ts` (1), `uploads/videoFrame.ts` (1)                                                                                                                        | **MOD1-08** for `photo.ts` and `knownFiles.ts`. Highest value: without it a later General photo would import twice. `videoFrame.ts` moved back to Wildlife, MOD-2                                                                   |
| Import identity         | `uploads/inspect.ts` (2)                                                                                                                                                                                                           | **MOD1-08** for `:374`; `:251` joins species, MOD-2                                                                                                                                                                                 |
| RAW pairing             | `uploads/rawMatching.ts` (3)                                                                                                                                                                                                       | Wildlife until MOD-2: a RAW pairs only with a photo that has a species, as filing it needs General's rules                                                                                                                          |
| File serving            | `photos/routes.ts` (1, `:299` species cover fallback)                                                                                                                                                                              | Wildlife. File serving already reads `captures_all` with an owner check, so any mode displays                                                                                                                                       |
| Places and GPS          | `captures/locationHistory.ts` (1), `captures/places.ts` (1), `places/placePrivacy.ts` (1), `places/sendHints.ts` (2), `places/suggestions.ts` (2), `places/savedSpots.ts` (5)                                                      | **MOD1-09**                                                                                                                                                                                                                         |
| Time                    | `captures/takenAtLocal.ts` (1), `captures/takenAtShift.ts` (3)                                                                                                                                                                     | **MOD1-09**, except `takenAtShift.ts:49` (species), MOD-2. `takenAtLocal.ts:19` `firstDaysSql` moved back to Wildlife: it sets `first_collected`                                                                                    |
| Albums                  | `albums/routes.ts` (14, none with species), `albums/suggestions.ts` (5)                                                                                                                                                            | **MOD1-10** for album membership (`routes.ts:562`) only. Counts, covers, cover picks and `excluded_count` moved back to Wildlife to match the grids, and `suggestions.ts` with them; all MOD-2                                      |
| Trips                   | `trips/routes.ts` (11), `trips/membership.ts` (5)                                                                                                                                                                                  | **MOD1-10** for `membership.ts` (4 statements). The trip list cover, quad and cover pick in routes moved back to Wildlife with the trip's count and grid; they and the 8 species statements in routes and `membership.ts:97`, MOD-2 |
| Library records         | `lib/libraryRecords.ts` (4)                                                                                                                                                                                                        | **MOD1-10**                                                                                                                                                                                                                         |
| Shares, portfolio       | `shares/routes.ts` (3), `portfolio/routes.ts` (2), `portfolio/content.ts` (1)                                                                                                                                                      | **MOD1-10**                                                                                                                                                                                                                         |
| Tags, versions, trash   | `captures/tags.ts` (2), `captures/versions.ts` (5), `captures/trash.ts` (4)                                                                                                                                                        | **MOD1-10** for `tags.ts` and `versions.ts:686` (suggested pairs). `versions.ts:270`, `:327` (link candidates with a limit), `:148` (species label) and `trash.ts:312` (album cover) stay Wildlife until MOD-2                      |
| Covers                  | `lib/autoCovers.ts` (2)                                                                                                                                                                                                            | Wildlife: `:58` album covers moved back with the album grid (MOD-2); `:33` species covers stay                                                                                                                                      |
| Metadata settings       | `settings/metadataRoutes.ts` (2), `settings/metadataSettings.ts` (1)                                                                                                                                                               | **MOD1-11** for `metadataRoutes.ts` (template preview, any photo); `metadataSettings.ts:276` (species) stays                                                                                                                        |
| Public API, export      | `userdata/routes.ts` (7), `userdata/writeRoutes.ts` (2)                                                                                                                                                                            | **MOD1-11** for `routes.ts:152` (photo files). The species covers (`routes.ts:101`, `:225`) and `writeRoutes.ts:186` (marks write `captures`) moved back to Wildlife; the rest, MOD-2                                               |
| Gallery and search      | `gallery/routes.ts` (12), `gallery/similar.ts` (3), `gallery/sceneRoutes.ts` (4)                                                                                                                                                   | **MOD-2.** The photo grid's responses carry species; they move with nullable species types and General's Library page                                                                                                               |
| Stats                   | `stats/routes.ts` (1), `stats/shotKinds.ts` (1)                                                                                                                                                                                    | **MOD-2** with core Stats                                                                                                                                                                                                           |
| Stats, species          | `stats/overview.ts` (11), `stats/insights.ts` (8), `stats/yearInReview.ts` (8)                                                                                                                                                     | Wildlife; core parts split out in MOD-2                                                                                                                                                                                             |
| Capture edits           | `captures/routes.ts` (4: species tags, reassign, best quality)                                                                                                                                                                     | Wildlife                                                                                                                                                                                                                            |
| Collection              | `collection/collectionItem.ts`, `map.ts`, `routes.ts`, `tree.ts`; `lib/userSpecies.ts`; `lib/collectionState.ts`                                                                                                                   | Wildlife                                                                                                                                                                                                                            |
| Matching                | `captures/identification.ts`, `suggest.ts`, `recheck.ts`, `appearanceSequence.ts`; `uploads/identifyAnimal.ts`; `imports/identifyRoutes.ts`; `uploads/versionGrouping.ts` (`:617`, within one species)                             | Wildlife (version linking per mode is MOD-2)                                                                                                                                                                                        |
| Species and regions     | `species/breeds.ts`, `detail.ts`, `embeddingBackfill.ts`, `frames.ts`, `search.ts`, `speciesSplits.ts`; `regions/checklist.ts`, `routes.ts`; `offlinePacks/index.ts`; `packages/core/src/species/nearDuplicate.ts`, `userIndex.ts` | Wildlife                                                                                                                                                                                                                            |
| Wildlife services       | `inaturalist/routes.ts`, `observationMatch.ts`, `locationUpdate.ts`; `integrations/ebird/routes.ts`; `integrations/routes.ts` (species summary)                                                                                    | Wildlife                                                                                                                                                                                                                            |
| Outside sources         | `integrations/immich/sync.ts` (species tag write-back), `integrations/applePhotos/send.ts` (species keywords)                                                                                                                      | Wildlife for now; Publish (MOD-5) is the per-mode version                                                                                                                                                                           |
| Phone                   | `companion/phoneLibrary.ts` (2), `sync/phone.ts` (2)                                                                                                                                                                               | Wildlife until MOD-7                                                                                                                                                                                                                |
| Folder layout           | `uploads/managedFolders.ts:660` (species folder preview)                                                                                                                                                                           | MOD-2, with per-mode filing                                                                                                                                                                                                         |
| Owned by another helper | `library/reimport.ts:732`, `integrations/lightroom/catalog.ts:235`, `integrations/lightroom/apply.ts:218`                                                                                                                          | **MOD1-13** (wave 4) for `reimport.ts` and `catalog.ts` (file identity, core); `apply.ts:218` is best-quality per species, Wildlife                                                                                                 |

### MOD1-08 Import identity and file serving

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/uploads/photo.ts`, `knownFiles.ts`, `videoFrame.ts`, `inspect.ts`, and their tests;
  `apps/api/src/photos/routes.ts` tests only.
- **What changes:** the statements marked MOD1-08 above read `library_captures`.
- **Test:** existing import, dedupe, RAW pairing and photo-serving tests pass unchanged. New: importing a file whose
  fingerprint matches a test-inserted `general` capture is a duplicate, not a new photo; its photo serves to its owner
  and 404s to another user. Pairing a RAW with a `general` JPEG waits for MOD-2's General filing.

### MOD1-09 Places, GPS and time

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/captures/locationHistory.ts`, `captures/places.ts`, `captures/takenAtLocal.ts`,
  `captures/takenAtShift.ts`, `apps/api/src/places/placePrivacy.ts`, `sendHints.ts`, `suggestions.ts`,
  `savedSpots.ts`, and their tests.
- **What changes:** the statements marked MOD1-09 read `library_captures`.
- **Test:** existing places, bulk placing, undo and time shift tests pass unchanged. New: a `general` capture can be
  placed in bulk and undone, its time shifted, and it counts toward suggested places and a saved spot's photos.

### MOD1-10 Albums, trips, shares, portfolio, tags and versions

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M (the most files).
- **Files:** `apps/api/src/albums/routes.ts`, `albums/suggestions.ts`, `apps/api/src/trips/routes.ts`,
  `trips/membership.ts`, `apps/api/src/lib/libraryRecords.ts`, `lib/autoCovers.ts`, `apps/api/src/shares/routes.ts`,
  `apps/api/src/portfolio/routes.ts`, `portfolio/content.ts`, `apps/api/src/captures/tags.ts`, `captures/versions.ts`,
  `captures/trash.ts`, and their tests.
- **What changes:** the statements marked MOD1-10 read `library_captures`. Album and trip photo grids go through the
  gallery queries, which stay on `captures` until MOD-2, and so do the album and trip counts and covers beside them,
  so what the user sees together always agrees. A short comment on the gallery query says MOD-2 moves them together.
- **Test:** existing album, trip, share, portfolio, tag, version and trash tests pass unchanged. New: a `general`
  capture can join an album (not counted and not its cover until MOD-2), be tagged and grouped as a version of
  another photo, join a trip by date, and is written to the library records file.

### MOD1-11 Metadata preview, public API, and wildlife readers of `captures_all`

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/settings/metadataRoutes.ts`, `apps/api/src/userdata/routes.ts`, `userdata/writeRoutes.ts`;
  plus wildlife files that read `captures_all` directly: `inaturalist/routes.ts`, `observationMatch.ts`,
  `unlink.ts`, `species/otherTaxa.ts`, `detectAndCrop.ts`, `customSpecies.ts`, `speciesLists/store.ts`,
  `integrations/ebird/routes.ts`, `lib/userSpecies.ts`, `lib/collectionState.ts`, `collection/routes.ts`,
  `captures/identification.ts`, `packages/core/src/species/speciesMerges.ts`.
- **What changes:** the MOD1-11 statements read `library_captures`. Then the audit the move rule can't see: 70
  non-test files read `captures_all` directly, which already returns every mode. Most are safe because they join
  species or filter by `species_id`, which drops species-less rows. In the wildlife files listed, any statement that
  counts or lists captures without such a filter gains `AND domain = 'wildlife'`. Core files reading `captures_all`
  (filing, health, originals, smart tags, sync) are correct as they are.
- **Test:** existing tests pass unchanged. New: with a `general` capture present, iNaturalist's unsent count, the
  collection state record, eBird matching and the life list are identical to the same library without it.

---

## Wave 4: after the other helper's commit

### MOD1-12 Review tabs read the setting

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `apps/web/src/pages/ReviewPage.tsx`, `apps/web/src/pages/review/*`, and their tests. Starts only after
  the helper editing Review, set-aside and the folder tree has committed; rebase on their work, don't merge around
  it.
- **What changes:** the species suggestion and set-aside parts of Review show only with Wildlife on. Folders and
  ignored photos are core. With Wildlife off and nothing core waiting, the sidebar link (MOD1-06) is already hidden.
- **Test:** existing Review tests pass unchanged. New: with `modes: ["general"]` no species suggestion request is made.

### MOD1-13 Deferred moves in files the other helper owned

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/library/reimport.ts:732`, `apps/api/src/integrations/lightroom/catalog.ts:235`, and their
  tests. Same start condition as MOD1-12.
- **What changes:** both read `library_captures` (file identity for re-import and Lightroom catalogue matching).
- **Test:** existing re-import and Lightroom import tests pass unchanged. New: a Lightroom catalogue entry for a
  `general` photo's file matches it instead of importing a copy.

---

## Wave 5: verification

### MOD1-14 Prove Lifer is unchanged

- **Model:** Opus 5.5. **Size:** S. Runs after every other task is committed and no worker is editing.

**1. Full suites.**

- `npm test` (scripts, data-pipeline unit, core, api, web, mobile) and `DATABASE_URL=<lifer_test url> npm run
test:integration`. Every test that existed before MOD-1 passes without being edited; a test diff in a pre-existing
  test file is a red flag to explain in the hand-back.
- `npm run check:migrations`, `npm run check:api-types`, the em dash scan and lint.
- `npm run test:e2e:main` and `npm run test:e2e:extreme` (includes the performance spec and its
  `e2e/perf-baseline.json` budgets).

**2. Screenshots of every main page, before and after.**

The screens harness (`e2e/screens/`, `npm run screens`) already shoots every page in `e2e/screens/pages.ts`, for
the extreme, sparse and empty seeds, both themes and every window size. It builds web and API, starts its own scratch
Postgres and serves the production build.

- **Before:** a worktree at the commit just before MOD1-01, in `~/LiferWorktrees/mod1-before`. **After:** main.
- The harness starts an API server outside vitest, so run it with `HOME` pointed at a scratch folder, keeping
  Playwright's browsers and npm's cache where they are:
  `HOME=$SCRATCH PLAYWRIGHT_BROWSERS_PATH=$OLDHOME/Library/Caches/ms-playwright npm_config_cache=$OLDHOME/.npm npm run screens`.
  Point its database at the throwaway container (the default) or at `lifer_test` with `E2E_DATABASE_URL`; never at
  `lifer`.
- The harness writes to `screens/<date>/`; rename it to `screens/mod1-before` and `screens/mod1-after` after each
  run.
- Compare each pair with ImageMagick: `magick compare -metric AE -fuzz 2% before.png after.png diff.png`. Any
  non-zero image is looked at by eye; the only acceptable differences are clocks and dates that moved between runs.
- Also shoot one flipped run (`modes = '{general}'` set on the seeded account) to see the seams work: no
  Collection, iNaturalist or Review in the sidebar, `/` on Gallery, no species panels in Stats. This run has no
  "before".

**3. Migration on a real-shaped database (`lifer_test` only, never `lifer`).**

- Build a real-shaped `lifer_test`: the extreme seed (`e2e/support/extremeLibrary.ts`) for a large library with
  trash, hidden photos, versions, albums and trips, plus the bundled full catalog seed loaded through
  `seedCatalogIfEmpty`, so the catalog tables have real sizes. Migrate it to 239 first.
- Record before: `count(*)` and an `md5(string_agg(id::text, ',' ORDER BY id))` of `captures`; row counts of every
  user table; `EXPLAIN (ANALYZE, BUFFERS)` of the collection, gallery, stats overview and sync changes queries.
- `DATABASE_URL=<lifer_test url> npm run migrate`, timed. 240's CHECK validation and 241 must finish in a few
  seconds on this library.
- Record after: the same hash for `captures` (must match), `library_captures` equal to `captures`, every user table
  count unchanged, and the four plans using the same indexes with timings within noise.
- Run the same on the desktop's embedded Postgres version (a scratch data folder, `HOME` in the scratchpad), since
  that is where real users migrate at app start.

**4. Startup cost unchanged for Wildlife.**

- API: time from process start to `/health` answering, and the list and order of background jobs started (from the
  log, `LOG_LEVEL=debug`), before and after, on the same real-shaped `lifer_test`. Same jobs, same order, time
  within noise. `installHasMode` adds one tiny query at startup; nothing else.
- Web: the performance spec's navigation timings against `e2e/perf-baseline.json`, and the first load of `/` in the
  production build: the Collection chunk must be requested in parallel with `/auth/me`, not after it, and the
  first paint must not move. Record the main bundle size (it shrinks by Collection and the Taxa Explorer) and the
  Collection chunk size.
- A General-only run of the same measurement shows the saving the main plan expects: no catalog species load, no
  pack index or region list request, no hotspot indexing, no tree-of-life warming. Record the numbers for MOD-3.

---

## Risks

| Risk                                                                                               | Guard                                                                                                                       |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| A later migration rebuilds `captures` without the domain filter, leaking other modes into Wildlife | MOD1-01's permanent guard tests: `captures` never returns a non-wildlife row, and both views match `captures_all`'s columns |
| A move to `library_captures` changes Wildlife output by accident                                   | The move rule (no species fields in the response) plus one test per move; every pre-existing test passes unedited           |
| The vehicles branch merges with its own 240 and duplicate DDL                                      | Renumbering note above; MOD-6 removes the duplicated statements and `vehicles_enabled`                                      |
| Sync: an old peer receives a photo with no species and fails its schema                            | Protocol 3, tolerant receivers shipped in the same release, non-wildlife rows held back from peers below 3 (MOD1-05)        |
| Lazy Collection delays first paint                                                                 | Preload at module load when Wildlife is on; waterfall and perf baseline check (MOD1-14)                                     |
| The CHECK's validation scan is slow on a big library at app start                                  | `NOT VALID` then `VALIDATE`; timed on the real-shaped database                                                              |
| `captures_all` direct readers count non-wildlife rows in Wildlife features once MOD-2 creates them | MOD1-11's audit and its "identical with a General photo present" test                                                       |
| Conflicts with the helper editing Review, set-aside, reimport and Lightroom                        | Those files only in wave 4, after their commit; `index.ts` gates set-aside retries without touching `setAside.ts`           |
| The species chain in `index.ts` hides a core job behind the Wildlife gate                          | MOD1-03's call-order snapshot and the General-only job list                                                                 |

## Decisions MOD-1 needs (each with a recommendation)

None blocks wave 1. Items 1 to 3 shape wave 2; the recommendation is what the tasks above assume.

1. **What "someone has Wildlife on" means before any account exists.** The seed loads at first boot, before an
   account. Recommend: the build's install default counts while there is no account (Lifer: Wildlife), via
   `INSTALL_DEFAULT_MODES`; MOD-3 sets it per build.
2. **Does MOD-1 change the sync protocol?** Recommend yes: protocol 3 with `domain` and a nullable species now, so
   receivers are in every install well before MOD-2 creates the first General photo. The alternative (left join
   only) would make old peers reject those rows later.
3. **Seed split in code only, or a separate places file now?** Recommend code only, from the same bundled file. A
   separate places asset needs a catalog republish, which is held; add it to the next-republish checklist.
4. **Which statements move in MOD-1.** Recommend the rule above: only core statements whose responses carry no
   species field. Gallery, similar photos, scenes, core Stats and the species-joined trip and export statements move
   in MOD-2 with General's Library page, when the web can show a photo with no species.
5. **Settings sections.** The main plan's "Switching modes" says Settings sections read the setting, but MOD-1's
   phase list doesn't. Recommend leaving them to MOD-3 with the Modes page: in Lifer nothing would change, and the
   Settings files are busy.
6. **A route to change modes in MOD-1?** Recommend none. Lifer's modes are locked; tests set the column. MOD-3 adds
   the route and the Modes page together.
