# MOD-2 implementation plan: General mode and per-mode filing

Status: plan, 2026-12-24. No code changed. Breaks down MOD-2 from [One archive app with modes](./modular-photo-apps.md)
("General mode", "Core job: archive hygiene", "How a photo moves between modes", "Phases"), on top of
[MOD-1](./mod-1-implementation.md). Task prefix `MOD2-`.

**Goal.** A photo can live in Lifer without a species. General photos import, pair with their RAWs, file into their
own folder layout across drives, group into versions, move to and from Wildlife with their files following, and
show in the Gallery, albums, trips, the map, search and the core of Stats. The Library (timeline and folders) is
where a General photographer browses. Lifer for a wildlife user stays exactly as it is.

**What MOD-2 doesn't do.** There is still no Modes page or route to switch modes (MOD-1 decision 6): General is on
only where a test or the screens harness sets `users.modes`. MOD-3 adds the switch, the mode switcher, the All view
and the per-mode `?mode=` narrowing. No Vehicles or Sports code; their seams are named below so they plug in.

**How we know Lifer is unchanged.** Same bar as MOD-1: every existing test passes unedited, the before and after
screenshot pass of every main page matches for a Wildlife account, a real-shaped database migrates with identical
`captures` rows, and the gallery, album, trip and stats queries for a Wildlife-only account are byte-identical SQL
(see `capturesFor` in MOD2-02). Each General seam gets its own test with `modes = '{general}'` or
`'{wildlife,general}'`.

**Models.** Opus 5.5 builds and reviews schema, filing, imports, file moves, sync and query moves. Sonnet 5.5 builds
UI wiring, copy and docs, with an Opus review wherever the UI decides what data loads or what files move.

## Standing rules for every task

- Commits: organised, themed commits on main, no branches or PRs, no AI attribution. Never `git add -A`, never
  stash; `git add -p` for any file another session may also touch.
- Migrations and integration tests run with `DATABASE_URL` pointing at `lifer_test`, never `lifer`.
- Any API server started outside vitest (screens harness, manual checks) runs with `HOME` set to a scratch folder.
- No rebuild of the desktop dev app while any worker is editing `apps/web` or `apps/api`.
- **Generated API types:** API tasks in one wave don't commit `apps/web/src/api/schema.gen.ts` or
  `openapi.gen.json`. The wave's stabilise pass runs `npm run gen:api-types` once after every API task of the wave is
  committed, so parallel workers never edit those files.
- No em dashes in code, comments, copy or docs. Short why-comments only.
- UI tasks read `docs/plans/ux-rules.md`, name the rules they touch (listed per task), use house components
  (`PhotoGrid`, `PhotoMenu`, `FolderTree`, `Modal`, `SidePanel`, `SegmentedControl`, `EmptyState`), extend them
  instead of styling locally, and finish with the screenshot HIG self-review: light and dark, 390, 1280 and 2560 px,
  extreme seed, for a Wildlife account (must match before) and a General account.
- **Owner principles, as they apply here.** Lifer suggests and the user confirms anything that changes how photos
  are grouped or filed; the follow-through (files moving after a confirmed move) is automatic with Undo. Long work
  (a re-file of thousands of files, adding a set-aside batch as General) is a background job. A drive that isn't
  connected never hides a photo or a folder. Nothing General-only is built where the data can't support it
  everywhere.

## Migration numbers

| Number | File                               | Task    |
| ------ | ---------------------------------- | ------- |
| 243    | `243_mode_filing_rules.sql`        | MOD2-01 |
| 244    | `244_capture_wildlife_species.sql` | MOD2-01 |

Main's latest is `242_analyze_capture_domain.sql`. The vehicles branch's renumbered migration (MOD-6) and Sports'
`<n>_events.sql` take the next free numbers above 244 when they start.

## Waves

Tasks in one wave edit disjoint files and can run in parallel. A wave starts when the one before it is committed
and its stabilise pass (types regenerated, main green) is done.

| Wave | Tasks                                   | Workers          | Why this order                                                           |
| ---- | --------------------------------------- | ---------------- | ------------------------------------------------------------------------ |
| 1    | MOD2-01, MOD2-02 (one worker, in order) | 1 Opus           | Schema, per-mode rules and the helpers every later task calls            |
| 2    | MOD2-03 to MOD2-08                      | 6 Opus           | Filing core and the read moves, one area per worker                      |
| 3    | MOD2-09 to MOD2-14                      | 3 Opus, 3 Sonnet | Imports and Move need wave 2's filing; web needs wave 2's types          |
| 4    | MOD2-15 to MOD2-19                      | 1 Opus, 4 Sonnet | Files wave 3 owned (`PhotoMenu`, `App.tsx`, sync after uploads) and docs |
| 5    | MOD2-20                                 | 1 Opus           | Verification pass over the whole of MOD-2                                |

20 tasks.

---

## Wave 1: foundation

### MOD2-01 Per-mode filing rules and the kept species (migrations 243, 244)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `packages/data-pipeline/migrations/243_mode_filing_rules.sql`,
  `244_capture_wildlife_species.sql` (new); `packages/shared/src/folderLayout.ts`;
  `packages/data-pipeline/src/migration243.integration.test.ts` (new).
- **What changes:**
  - 243: `users.mode_filing_rules jsonb NOT NULL DEFAULT '{}'`, keyed by mode (`general`, later `vehicles` and
    `sports`), each value a `FilingRules` object. Wildlife keeps reading `users.filing_rules` exactly as today, so
    nothing a Lifer user set moves or is rewritten.
  - 244: `captures_all.wildlife_species_id uuid NULL REFERENCES species ON DELETE SET NULL`: the species a photo had
    before it moved out of Wildlife, so moving back restores it (main plan, "How a photo moves between modes").
    Drop and recreate `captures` and `library_captures` after the `ALTER`, as 240 did (`SELECT *` views freeze their
    columns).
  - `folderLayout.ts`: `MODE_DEFAULT_FILING_RULES: Partial<Record<Mode, FilingRules>>` with General's default (the
    owner's decision 1 below; the recommended one is `topFolder: "General"`, layout
    `["year", "dateLabel:YYYY-MM-DD"]`, so `General/2026/2026-03-14 Yosemite`). `TAXON_LEVELS` exported, and
    `levelsAllowedFor(mode)`: taxon levels only for Wildlife. Sports later adds `season`, `event` and `sport` here
    (SPT1-04) and Vehicles its make and model levels; the jsonb column needs no migration for either.
- **Test that proves no behaviour change:** migrate a seeded `lifer_test` from 242: `captures` returns the same rows
  (hash as in MOD1-14), every `filing_rules` value is unchanged, `mode_filing_rules` is `{}` for every account, and
  MOD1-01's view-columns guard passes with the new column. Unit tests for `levelsAllowedFor`.

### MOD2-02 Mode helpers: which photos a page shows, and which mode an import lands in

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/lib/modes.ts`, its unit test.
- **What changes:**
  - `capturesFor(modes: readonly Mode[]): string`, the one FROM source for anything the user looks at (lists,
    counts, covers, facets). Exactly `{wildlife}` returns `"captures"`, so Lifer's SQL stays byte-identical. Anything
    else returns `(SELECT * FROM library_captures WHERE domain IN (<literals>))`, the literals checked against
    `MODES` (a closed list, so inlining is safe and the planner sees constants). MOD-3's All view and switcher pass a
    different list; Sports' Event page and Vehicles reuse it.
  - `viewModes(userId)`: the account's modes for now (`userModes`); MOD-3 intersects it with the switcher's choice.
    Photos in a mode that's off stay out of sight and come back when it's on again (main plan, "Off means
    invisible").
  - `importModeFor(userId, outcome)`: the one place an import decides a photo's mode, so card, folder, watched
    folder, Immich, Lightroom and Preen handoffs agree. Wildlife on and a species settled: Wildlife. General on and
    (Wildlife off, or the wildlife check is sure there's no wildlife): General. Anything else: today's path (set
    aside, or ask in Review). MOD-6 adds the vehicle check between the two; Sports defaults its own imports here.
  - The rule for identity statements (duplicate checks, file identity, membership writes, records file, sync) is
    unchanged from MOD-1: they read every mode. Only shown statements go through `capturesFor`.
- **Test:** unit tests: `capturesFor(["wildlife"])` is `"captures"`; two modes give the filtered source; an unknown
  string throws. `importModeFor` for each mode set (`{wildlife}`, `{general}`, `{wildlife,general}`) against
  settled, unsure, not-wildlife and no-animal outcomes.

---

## Wave 2: filing core and the read moves

### Every statement still on `captures`, and MOD-2's decision

61 non-test files in `apps/api/src` and `packages/core/src` read `captures` after MOD-1
(`grep -E "(FROM|JOIN) captures\b"`). Wildlife-only files keep it for good (Collection, species, regions, packs,
iNaturalist, eBird, matching, phone, the life list; MOD-1's table lists them). The rest:

| Area                  | File:line (what it is)                                                                                                                                                                                                                                                                                             | Decision                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gallery grid          | `gallery/routes.ts:224` `galleryCapturesSource` (every grid, search, count, map, Needs placing tray via `unplaced.ts:100` and `map.ts:140`, smart albums); `:130-133` `GALLERY_ITEM_JOINS` inner `JOIN species`                                                                                                    | **MOD2-04**: `capturesFor(viewModes)`; `LEFT JOIN species`, species fields nullable in `gallery/responses.ts:22` and the rest of `GalleryItem`                         |
| Gallery facets        | `gallery/routes.ts:801`, `:807` (places a query can name), `:1329`, `:1332` (has video, has audio), `:1372` (similar groups' rows), `:1510` (regions with photos)                                                                                                                                                  | **MOD2-04**                                                                                                                                                            |
| Gallery, Wildlife     | `gallery/routes.ts:782` (species synonyms), `:1448` (taxa facet), `:1477-1485` (life stage, sex, plumage, morph)                                                                                                                                                                                                   | Wildlife, stay                                                                                                                                                         |
| Similar and scenes    | `gallery/similar.ts:121` (dismiss pairs), `:166` (candidates, run per species), `:199` (a photo's group); `gallery/sceneRoutes.ts:40`, `:70`, `:112`, `:201`                                                                                                                                                       | **MOD2-04**; runs group by `COALESCE(species_id::text, domain)`, so General near-duplicates group within General                                                       |
| Albums                | `albums/routes.ts:82` (members), `:162` (count), `:177`, `:188` (cover quad), `:184`, `:365` (cover photo still shown), `:352` (`excluded_count`), `:358`, `:452` (cover is yours), `:474`, `:573` (auto cover), `:685` (exclusions grid), `:792`                                                                  | **MOD2-05**, all together, so grid, count and cover always agree                                                                                                       |
| Album suggestions     | `albums/suggestions.ts:117` (years), `:128` (trips), `:178`, `:189` (regions, countries); `:148` (species)                                                                                                                                                                                                         | **MOD2-05**; `:148` stays Wildlife                                                                                                                                     |
| Trips                 | `trips/routes.ts:190` (count and dates), `:193`, `:200` (cover and quad), `:410` (cover pick), `:634` (photos grid, inner species join)                                                                                                                                                                            | **MOD2-05**; `species_count` in the same aggregate keeps counting only species                                                                                         |
| Trips, Wildlife       | `trips/routes.ts:497`, `:502`, `:543`, `:579`, `:586`, `:698` (species cards and covers, lifers); `trips/membership.ts:97` (species)                                                                                                                                                                               | Wildlife, stay                                                                                                                                                         |
| Covers and trash      | `lib/autoCovers.ts:58` (album auto cover); `captures/trash.ts:312` (album cover after a trash); `captures/trash.ts:535` (Trashed Photos list, `captures_all` with inner `JOIN species`)                                                                                                                            | **MOD2-05**; `:535` becomes `LEFT JOIN species` so a trashed General photo is listed and restorable. `autoCovers.ts:33`, `trash.ts:276`, `:279`, `:345` (species) stay |
| Versions              | `captures/versions.ts:270` (nearby candidates), `:327` (picker by file name), `:148` `describeCandidates`; `uploads/versionGrouping.ts:432` `sameSpecies` on `captures_all`, `:617` (edited version's head, inner species join)                                                                                    | **MOD2-06**: within one mode, and for Wildlife within one species as today                                                                                             |
| Stats, core           | `stats/overview.ts:147`, `:191`, `:213`, `:248`, `:254`, `:260`, `:284`, `:315`, `:349`, `:368` (exif buckets, per month, gear, time of day, scatter, countries, total); `stats/routes.ts:123` (CSV export); `stats/shotKinds.ts:107`; `stats/insights.ts:76-78` (archive health totals), `:200` (photography DNA) | **MOD2-07**                                                                                                                                                            |
| Stats, Wildlife       | `stats/overview.ts:485` (timeline lifers) and `loadGhostLost`; `stats/insights.ts:41`, `:119`, `:163`, `:193`; `stats/yearInReview.ts` (8)                                                                                                                                                                         | Wildlife, stay; Year in Review is gated whole on Wildlife (MOD2-18), since its headline is new species                                                                 |
| Marks and metadata    | `userdata/writeRoutes.ts:186` (a photo's marks through the API) with `applyPhotoMarks` `:38`; `uploads/templateVars.ts:145` (`captureFacts`, `speciesId` typed non-null)                                                                                                                                           | **MOD2-08**. `writeRoutes.ts:56` (best quality per species) and `settings/metadataSettings.ts:276` stay Wildlife                                                       |
| Folder layout         | `uploads/managedFolders.ts:668` (`folderLayoutExample`, the Settings preview)                                                                                                                                                                                                                                      | **MOD2-03**, per mode                                                                                                                                                  |
| RAW pairing           | `uploads/rawMatching.ts:38`, `:70`, `:97` (all inner `JOIN species`); `library/reimport.ts:739`                                                                                                                                                                                                                    | **MOD2-09** and **MOD2-10**: `library_captures`, species `LEFT JOIN`, the match carries `domain`; removes both `shortcut:` comments                                    |
| Video frame           | `uploads/videoFrame.ts:52`                                                                                                                                                                                                                                                                                         | **MOD2-09**: a frame from a General video saves as a General photo                                                                                                     |
| Import duplicate      | `uploads/inspect.ts:251` ("already in Lifer as" on the check screen, inner species join)                                                                                                                                                                                                                           | **MOD2-09**                                                                                                                                                            |
| Time shift            | `captures/takenAtShift.ts:49`, `captures/takenAtLocal.ts:19` (`first_collected`)                                                                                                                                                                                                                                   | Wildlife, correct as is: a General photo has no species to follow                                                                                                      |
| Public API, species   | `userdata/routes.ts:96`, `:99`, `:101`, `:188`, `:225`, `:298` (all per species)                                                                                                                                                                                                                                   | Wildlife, stay                                                                                                                                                         |
| File serving          | `photos/routes.ts:299` (species cover fallback)                                                                                                                                                                                                                                                                    | Wildlife, stay                                                                                                                                                         |
| Outside sources       | `integrations/immich/sync.ts` (species tag write-back), `applePhotos/send.ts`, `lightroom/apply.ts:218`                                                                                                                                                                                                            | Wildlife; Publish (MOD-5) and LRM are the per-mode versions                                                                                                            |
| Shown, moved in MOD-1 | `places/suggestions.ts`, `places/savedSpots.ts`, `captures/tags.ts`, `portfolio/*`, `shares/routes.ts` (read `library_captures` with no mode filter)                                                                                                                                                               | MOD-3, with the switch: until a mode can be turned off, no photo can be in an off mode. Listed so MOD-3 applies `capturesFor` to the shown ones                        |

Each moved statement gets one test: a test-inserted `general` capture appears (or counts) with
`modes = '{wildlife,general}'`, doesn't with `'{wildlife}'`, and the feature's existing test passes unedited.

### MOD2-03 Filing per mode

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/lib/userFileSettings.ts`, `apps/api/src/uploads/managedFolders.ts`,
  `uploads/organizedPath.ts`, `uploads/filingQueue.ts`, `uploads/reorganizeOriginals.ts`, `uploads/captureRows.ts`,
  `apps/api/src/settings/routes.ts` (`:138`, `:170-183`), and their tests.
- **What changes:**
  - `getUserFileSettings(userId, mode = "wildlife")`: Wildlife reads `filing_rules` as today; another mode reads
    `mode_filing_rules[mode]`, else `MODE_DEFAULT_FILING_RULES[mode]`, through `parseFilingRules` with that mode's
    allowed levels.
  - `filingFolder(userId, subject, base, o, settings?)` where `subject` is `{ mode: "wildlife", speciesId }` or
    `{ mode }`. `speciesFolder` stays as a thin wrapper for Wildlife, so its 12 callers don't change. Other modes
    skip `speciesFolderParts` (`:407`) and its species query. Sports adds its event and season facts here.
  - `organizedPath.ts`: a non-Wildlife rule's date levels file an undated photo under `Undated` (as `wildlifeYear`
    already does), so thousands of undated scans don't land in the mode's top folder.
  - `refileCapture(userId, captureId)`: generalises `moveManagedOriginalToSpeciesFolder` (`:536`) to "a fact the
    layout uses changed" (mode now, species as before, Sports' event later): every managed original of the capture
    and its versions goes through the filing queue (copy, verify, record, remove). Linked and in-place files never
    move. `filingFolderForCapture(captureId, kind)` is exported for LRM2-02's destination-path query.
  - `filingQueue.ts:150` no longer throws for a file with no species: it files by the capture's mode.
    `reorganizeOriginals.ts:157-167` reads the capture's `domain` and files each original by its mode's rules; the
    unmatched-RAW branch (`:242`) stays Wildlife.
  - `insertCapture` (`captureRows.ts:45`) takes `mode` and `speciesId: string | null`, and inserts into
    `captures_all` (not the `captures` view, which only Wildlife rows belong to). Wildlife callers pass nothing new.
  - `folderLayoutExample` (`managedFolders.ts:668`) previews per mode.
  - Settings route: GET `/settings` gains `modeFilingRules` for the modes that are on; PUT
    `/settings/filing-rules` takes an optional `mode` (absent means Wildlife, today's body unchanged). Changing a
    mode's rules offers Reorganize for that mode's files only.
- **Test that proves no behaviour change:** every existing filing, drive, hold, reorganize and import test passes
  unedited. New: a `general` capture's JPEG, RAW and video file under `General/<year>/<date> <place>` by default and
  under a custom General rule on a second drive; an undated one under `General/Undated`; a held file reaches its
  drive with the General layout; Reorganize moves General files by General rules and leaves Wildlife files alone; a
  taxon level in a General rule is refused with a 400.

### MOD2-04 Gallery, search, similar photos and scenes read every mode that's on

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/gallery/routes.ts`, `responses.ts`, `similar.ts`, `sceneRoutes.ts`, `unplaced.ts`,
  `map.ts`, `folders.ts` (new), and their tests.
- **What changes:**
  - The statements marked MOD2-04 above. `GALLERY_ITEM_JOINS` becomes `LEFT JOIN species`; `collection/map.ts:165`
    shares it and reads `captures`, where every row has a species, so its result can't change (check its plan in
    MOD2-20).
  - **Folders for the Library:** `GET /gallery/folders` returns the folder tree of the visible photos' originals
    (`originals.ref` directory, or drive plus `volume_relative_path` for files on drives), with photo counts, cached
    per `libraryStamp`. A drive that isn't connected still lists its folders, marked as not connected. A gallery
    filter `folder` (repeatable) lists photos with an original in that folder or below. Shapes `FolderTree`
    already takes (`components/FolderTree.tsx`, built for thousands of folders).
  - **Timeline:** `GET /gallery/months` returns photo counts per month for the scrubber, under the current filters;
    the gallery list takes `startAt=YYYY-MM`, which starts the newest-first keyset at that month's end, so jumping
    to 2014 in a 200,000-photo library is one page load.
- **Test:** existing gallery, search, map, unplaced, similar and scene tests pass unedited. New: a `general` photo is
  listed, counted, found by place, date and CLIP text, placed from the Needs placing tray, grouped as a near-duplicate
  only with other General photos, and absent with `modes = '{wildlife}'`; the folder tree counts a drive's folders
  while the drive is unplugged; `startAt` lands on the right month across a year boundary.

### MOD2-05 Albums, trips, covers and the Trashed Photos list

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/albums/routes.ts`, `albums/suggestions.ts`, `albums/responses.ts`,
  `apps/api/src/trips/routes.ts`, `trips/responses.ts`, `apps/api/src/lib/autoCovers.ts`,
  `apps/api/src/captures/trash.ts`, and their tests.
- **What changes:** the statements marked MOD2-05, together: album and trip grids, counts, covers, cover picks,
  `excluded_count` and the album suggestions' pre-filters read `capturesFor(viewModes)`; species columns in the trip
  photos response become nullable; removes the two "until MOD-2" comments (`albums/routes.ts:78`,
  `trips/routes.ts:608`). The Trashed Photos list (`trash.ts:535`) left-joins species.
- **Test:** existing album, smart album, suggestion, trip, cover and trash tests pass unedited, and
  `albums/generalPhotos.integration.test.ts` flips from "not counted, not its cover" to "counted and can be its
  cover". New: a trip of Wildlife and General photos counts both and shows `species_count` from the Wildlife ones
  only; trashing an album's General cover repoints it; a trashed General photo is listed and restores.

### MOD2-06 Versions link within one mode

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/uploads/versionGrouping.ts`, `apps/api/src/captures/versions.ts`, and their tests.
- **What changes:** `sameSpecies` (`versionGrouping.ts:429`) becomes `sameSubject`: same `domain`, and for Wildlife
  also the same species, exactly today's rule. For General that leaves "same XMP document id, or the same shutter
  press with a known suffix" (main plan). `:617` left-joins species. `versions.ts:270` and `:327` read
  `library_captures` limited to the group's own mode; `describeCandidates` (`:137`) already left-joins species.
  Leave a seam for LRM2-02's explicit link evidence (a publish service saying "this export came from that RAW"),
  which beats inferred evidence; no code for it now.
- **Test:** existing version tests pass unedited. New: a General RAW and its Lightroom export link by document id; a
  General and a Wildlife file of the same press are offered for review, never linked; the link picker lists only
  same-mode photos.

### MOD2-07 Core Stats

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/stats/overview.ts`, `stats/routes.ts`, `stats/shotKinds.ts`, `stats/insights.ts`,
  `stats/responses.ts`, and their tests.
- **What changes:** the core loaders (per month, gear, time of day, exif buckets, scatter, countries, total, CSV
  export, shot kinds, archive-health totals, photography DNA) read `capturesFor(viewModes)`. With Wildlife off,
  `loadGhostLost` and the timeline's lifer counts don't run and their fields come back empty; the `featured` keeper
  filter (species covers) is refused with a 400 rather than silently empty. The CSV keeps its columns, species ones
  blank for General rows. Sports' per-event and per-player panels (SPT4-02) later add their own loader beside these.
- **Test:** existing stats tests pass unedited. New: with `{wildlife,general}` a General photo counts in gear, time
  of day, countries and the total, and in no species figure; with `{general}` no species query runs (spy on the pool).

### MOD2-08 Photo marks through the API and the metadata preview

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/userdata/writeRoutes.ts`, `apps/api/src/uploads/templateVars.ts`,
  `apps/api/src/settings/metadataRoutes.ts`, and their tests.
- **What changes:** `writeRoutes.ts:186` reads `library_captures`, and `applyPhotoMarks` skips the species
  best-quality update (`:56`) for a photo with no species, so Preen and Lightroom can rate and flag General photos.
  `captureFacts` (`templateVars.ts:145`) types `speciesId` as nullable; species template values come back empty for
  a General photo, and the preview (already on `library_captures`, `metadataRoutes.ts:251`) shows its real values.
- **Test:** existing marks and template tests pass unedited. New: rating a General photo through the API with a
  `marks.write` key works and changes no species row; the preview of a General photo has no species text and no
  `undefined`.

---

## Wave 3: imports, Move to another mode, and the web

### MOD2-09 Uploads, RAW pairing and video frames take a mode

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/uploads/photo.ts`, `video.ts`, `raw.ts`, `rawMatching.ts`, `inspect.ts`,
  `videoFrame.ts`, `uploads/responses.ts`, and their tests.
- **What changes:**
  - `importPhoto` (`photo.ts:260`) takes a `mode` field. `speciesId` stays required for Wildlife; for another mode
    it must be absent, and the mode must be on for the account (else 400). The same for video and RAW primary
    uploads. Public import routes (`/api/imports/v1/*`, Preen's handoff) gain the optional field, additive to the
    contract; left out, `importModeFor` decides.
  - RAW pairing: `rawMatching.ts:38`, `:70`, `:97` read `library_captures` with `LEFT JOIN species`;
    `RawCaptureMatch` gains `domain` and a nullable species; `fileRawWithCapture` (`raw.ts:77`) files through
    `filingFolder` by the match's mode. Remove the `shortcut:` comment at `rawMatching.ts:3`.
  - `inspect.ts:251` reads `library_captures` with a left join, so "Already in Lifer" works for a General photo with
    no species name.
  - `videoFrame.ts:52` reads `library_captures` and passes the video's mode, so a frame from a General video is a
    General photo.
- **Test:** existing upload, RAW, video, frame and pairing tests pass unedited. New: a General JPEG then its RAW pair
  and file together under the General layout; a General RAW-only upload files and shows; a frame from a General
  video is General and lands beside it; `speciesId` with `mode=general` is a 400; `mode=general` with General off is
  a 400.

### MOD2-10 Folder, library and Immich imports land in the right mode

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/library/reimport.ts`, `library/setAside.ts`, `library/routes.ts`, `library/rawCatchUp.ts`,
  `apps/api/src/trips/import.ts`, `apps/api/src/integrations/immich/sync.ts`, and their tests.
- **What changes:**
  - `importJpeg` and `importRaw` (`reimport.ts:446`, `:693`) call `importModeFor` on each outcome. With only General
    on, nothing is matched at all (no CLIP species work, no wildlife check) and every photo is General. With both on,
    the owner's decision 2 applies (recommended: sure not-wildlife becomes General; unsure and unrecognized stay in
    Review as today).
  - RAW catch-up (`reimport.ts:739`, `rawCatchUp.ts`) pairs with any mode's photo through `library_captures`; the
    species-misfile check (`:760-775`) runs only for Wildlife matches. Remove the `shortcut:` comment at `:730`.
  - **Photos already set aside as not wildlife** stay where they are when General is on. Review and Settings > Library
    offer "Add as General photos" for the not-wildlife list: one background job (`createJob`), resumable, progress on
    the row, toast with Undo when done. Lifer suggests; the user presses it.
  - Trip folder imports and Immich album sync use the same decision; Immich keeps writing species tags only for
    Wildlife photos.
- **Test:** existing reimport, set-aside, catch-up, trip import and Immich tests pass unedited. New: a folder of
  mixed photos with `{general}` imports every file as General and runs no matching (spy); with `{wildlife,general}`
  a sure not-wildlife photo is General and an unsure one is set aside; "Add as General" on 2,000 set-aside rows runs
  as a job, survives a restart and is undone in one step.

### MOD2-11 Move to another mode

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/captures/moveMode.ts`, `captures/moveModeRoutes.ts` (new; registered from
  `captures/routes.ts`), their integration tests.
- **What changes:** built from VEH-1's `vehicles/move.ts` on the `vehicles-mode` branch, for any pair of modes:
  - `POST /captures/move-mode` with capture ids and a target mode; to Wildlife it needs a species, prefilled from
    `wildlife_species_id` when the photo had one (the web asks; Lifer never guesses it).
  - Out of Wildlife: `species_id` goes to `wildlife_species_id`, `capture_species` rows stay, the life list, first
    dates and covers follow (`syncCollectedState`, `followFirstCollected`, `repointCoversOffTrashedCaptures`), as in
    VEH-1.
  - A version group moves as one: its hidden versions go with the group's photo.
  - Files follow: `refileCapture` (MOD2-03) for each, in the background through the filing queue; XMP sidecars and
    embedded keywords drop species keywords and keep tags. Only the mode's own keyword parts change, so LRM's roots
    later map cleanly.
  - Undo restores mode, species and files in one step (an undo token, as bulk placing does). Above 5,000 photos it
    runs as a job, like bulk placing (`captures/routes.ts:384-410`).
  - Only into modes that are on; a move out of a mode that's off is refused.
- **Test:** move 3 Wildlife photos (one a lifer, one a species cover, one a version group head) to General: life
  list, first dates and covers update; files move to the General layout and their hashes verify; Undo puts every row
  and file back. General to Wildlife restores the kept species. A held file whose drive is unplugged waits and moves
  when it's back.

### MOD2-12 Shared photo UI handles a photo with no species

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (null handling across every grid). **Size:** M.
- **Files:** `apps/web/src/components/Lightbox.tsx`, `components/PhotoMenu.tsx`, `pages/gallery/useGalleryEdits.ts`,
  `pages/album/AlbumPhotoGrid.tsx`, `pages/trip/TripPhotoGrid.tsx`, `pages/trip/tripFilters.ts`,
  `pages/SharePage.tsx`, `pages/PortfolioPage.tsx`, `pages/TrashedPhotosPage.tsx`, `lib/photoListFilters.ts`, and
  their tests. Starts after wave 2's types are regenerated.
- **What changes:** with the nullable species fields from MOD2-04 and MOD2-05: no species line, chip or "View
  species" item for a General photo; species sorts put General photos after the species, under the shared order;
  labels fall back to the place or date, never "Unknown species". Nothing changes for a photo with a species.
- **UX rules:** C3, C11, C12, S2, S4, S7, S8, W5, W9, A1, A3, U1.
- **Test:** existing component tests pass unedited. New: each grid and the viewer render a General item with no
  `undefined`, no empty species row and no dead menu item; HIG screenshots of Gallery, an album, a trip, a share
  page and the viewer with mixed photos.

### MOD2-13 Library: timeline and folders

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (data loading and paging). **Size:** M.
- **Files:** `apps/web/src/pages/GalleryPage.tsx`, `pages/gallery/GalleryHeader.tsx`, `galleryHelpers.ts`,
  `useGalleryDisplayPrefs.ts`, `useGalleryListing.ts`, `useGalleryFilters.ts`, `pages/gallery/LibraryFolders.tsx`
  and `TimelineScrubber.tsx` (new), `apps/web/src/App.tsx` (`Home` at `:114`), `components/AppSidebar.tsx`,
  `components/AppNav.tsx`, and their tests.
- **What changes (assuming decision 3's recommendation):** the Gallery is the Library. When a non-Wildlife mode is on
  it gains: Day and Month in the View menu's Group by (galleryHelpers' group keys; `GalleryGroupBy` at `:311`), a
  month scrubber at the right edge from `/gallery/months` that jumps with `startAt`, and a Folders side panel
  (`FolderTree` in the shared `SidePanel`) that filters by folder. Without Wildlife, `/` opens it and the sidebar
  item is named Library with its own icon (not Collection's grid, main plan "Icons"). A Wildlife-only account sees
  today's Gallery exactly.
- **UX rules:** C1, C2, C4, C11, P1, P3, P4, S7, S9, S11, L1, L7, N1, N3, A1, A2, M13, T6, W5.
- **Test:** existing Gallery tests pass unedited. New: Playwright with 60,000 photos across 30 years and 5,000
  folders: Group by Month renders headers that match their counts, the scrubber jumps to 2004 in one page load and
  Back returns to the same month and scroll, a folder with 1,000 subfolders filters, a 200-character folder name
  wraps with a full-name tooltip, an unplugged drive's folder still shows marked as not connected. HIG screenshots
  for a General account and a Wildlife account (unchanged).

### MOD2-14 Where files go, per mode

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it decides where files move). **Size:** S.
- **Files:** `apps/web/src/pages/settings/WhereFilesGo.tsx`, `pages/settings/LibrarySettings.tsx`,
  `apps/web/src/lib/filingRules.ts`, `components/FilingSummary.tsx`, and their tests.
- **What changes:** with two or more modes on, Where files go gets a `SegmentedControl` of the modes and edits that
  mode's rules; taxon levels aren't offered outside Wildlife. A Wildlife-only account sees today's screen. Changing
  a mode's rules offers Reorganize for that mode only, running in the background.
- **UX rules:** C1, C3, D1, D5, D7, F2, F7, L3, W3, W5, W6, A1.
- **Test:** existing settings tests pass unedited. New: editing General's rule saves under `mode: "general"` and
  leaves Wildlife's untouched; the level picker has no taxon levels in General; HIG screenshots both ways.

---

## Wave 4: after wave 3's files are committed

### MOD2-15 Sync uploads General photos and carries the kept species

- **Model:** Opus 5.5. **Review:** Opus 5.5, plus a read of old-peer compatibility. **Size:** S.
- **Files:** `apps/api/src/sync/push.ts`, `sync/changes.ts`, `sync/pushServer.ts`, `sync/mirror.ts`, the sync
  integration tests.
- **What changes:** `push.ts:328`'s shortcut goes: a General photo uploads through MOD2-09's `mode` field, to a
  protocol 3 server only. The capture change gains an optional `wildlifeSpecies` (scientific name), written by
  tolerant receivers, so a photo moved out of Wildlife on one device can move back on another with its species.
  Protocol stays 3: the field is optional.
- **Test:** every existing sync test passes unedited. New: a General photo made on the desktop uploads to a
  protocol 3 server and is held back from a protocol 2 one; a move out of Wildlife on the server, then back on the
  desktop, restores the species.

### MOD2-16 Move to another mode in the web

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (files move). **Size:** S.
- **Files:** `apps/web/src/components/PhotoMenu.tsx`, `pages/gallery/GallerySelection.tsx`,
  `pages/gallery/GalleryPhotoMenu.tsx`, `apps/web/src/hooks/usePhotoEdits.tsx`, and their tests.
- **What changes:** "Move to General" and "Move to Wildlife" in the photo menu and the selection bar, only when both
  modes are on and only for photos not already there. Into Wildlife opens the shared `SpeciesPicker` with the kept
  species first. The toast says where they went, with Undo; no confirm (F7). Files follow in the background.
- **UX rules:** C11, D2, D5, F1, F2, F3, F7, A1, A5, A6, M2, M12, W8, W12, W13.
- **Test:** select 300 photos, move, the toast counts them and Undo brings every one back; the item is absent for a
  Wildlife-only account.

### MOD2-17 Import review offers General

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it decides the mode a photo is filed in). **Size:** S.
- **Files:** `apps/web/src/components/importReview/*`, `components/PhotoImportRows.tsx`,
  `pages/BulkImportPage.tsx`, `pages/review/SetAsideItem.tsx`, `pages/review/setAside.ts`, and their tests.
- **What changes:** with General on, a row the check calls not wildlife shows General as its choice, with a species
  pick one click away; with only General on there is no species column at all. Review's not-wildlife list gets the
  "Add as General photos" action from MOD2-10. Uses `importModeFor`'s answer, never a second rule in the web.
- **UX rules:** C3, D3, D5, F2, F4, S6, S7, W5, W8, W9, A1, A5.
- **Test:** an import of 500 mixed photos with `{wildlife,general}` files the not-wildlife ones as General; with
  `{general}` no species request fires; HIG screenshots of the import screen in both mode sets.

### MOD2-18 Wildlife-only pages, Stats and Review with Wildlife off

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `apps/web/src/App.tsx` (routes `:290-322`), `pages/settings/groups.ts`, `pages/StatsPage.tsx`,
  `pages/stats/StatsHighlights.tsx`, `pages/stats/StatsCharts.tsx`, `pages/ReviewPage.tsx`,
  `pages/review/ReviewFolders.tsx`, `pages/YearInReviewPage.tsx`, and their tests.
- **What changes:** the items MOD-1's General-only screenshots found:
  - A `WildlifeOnly` route wrapper sends `/species/:id`, `/region/:id`, `/explore`, `/archived`, `/hidden-species`,
    `/sensitive-species`, `/inaturalist`, `/year-in-review` and the species downloads page to `/` with Wildlife off.
    Navigation always wins: no dialog, no flash of the page.
  - Settings hides the Species, Regions and Offline data groups.
  - Stats: no Tree of life button, no Birds, Mammals and Other series, no "Best month: N lifers" highlight.
  - Review: the set-aside folder list and the species-review empty state say what Review holds without Wildlife,
    in plain words.
- **UX rules:** A1, A3, N5, S6, W3, W5, W9, U1.
- **Test:** with `{general}` each address lands on `/` with no species request; Stats and Review render with no
  wildlife words; existing tests pass unedited.

### MOD2-19 Docs

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `docs/docs/contributing/data-model.md` (`capturesFor`, the shown versus identity rule,
  `wildlife_species_id`), `docs/docs/contributing/database-migrations.md` (243, 244), the user guide page on where
  files go (per mode, written so it reads the same in Lifer), and `docs/plans/modular-photo-apps.md` (MOD-2 marked
  done, the MOD-1 shown statements left for MOD-3).
- **Test:** `npm run check:em-dashes`, prettier, links resolve.

---

## Wave 5: verification

### MOD2-20 Prove Lifer is unchanged and General works end to end

- **Model:** Opus 5.5. **Size:** S. Runs after every other task is committed and no worker is editing.

1. **Full suites,** as MOD1-14: `npm test`, `npm run test:integration` on `lifer_test`, `check:migrations`,
   `check:api-types`, lint, `check:ux-code`, `check:copy`, the em dash scan, `test:e2e:main` and
   `test:e2e:extreme` with `e2e/perf-baseline.json`. A diff in a pre-existing test file is explained in the hand-back.
2. **Screenshots before and after** with the screens harness, `HOME` in the scratchpad, before from a worktree at
   the commit before MOD2-01 in `~/LiferWorktrees/mod2-before` (removed afterwards). Wildlife account: every image
   matches (`magick compare -metric AE -fuzz 2%`). Then a `{general}` run and a `{wildlife,general}` run of a seeded
   library with General photos, RAW pairs, versions and drives, reviewed against the UX rules named above.
3. **SQL unchanged for Wildlife:** log the gallery, album, trip and stats statements for a Wildlife account before
   and after and diff them (only `GALLERY_ITEM_JOINS`' left join may differ); `EXPLAIN (ANALYZE, BUFFERS)` of the
   gallery list, search, album page, trip list, stats overview and `collection/map.ts:165` on the real-shaped
   `lifer_test` from MOD1-14, same indexes and timings within noise.
4. **Migration** 243 and 244 timed on that database and on the desktop's embedded Postgres: seconds, `captures`
   hash unchanged.
5. **General end to end:** a card of 2,000 mixed JPEGs, RAWs and videos imported with `{general}`: every file filed
   under the General layout, RAWs paired, edits linked as versions, nothing matched, no catalog species query, no
   pack request. Then 500 moved to Wildlife and back with Undo, hashes verified at each step.

---

## How MOD-2's seams fit Sports and Lightroom

| Need                                                        | MOD-2 seam                                                                                   |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Sports files as `Sports/<season>/<date> <event>` (SPT1-04)  | `mode_filing_rules` keyed by any mode, `MODE_DEFAULT_FILING_RULES`, `levelsAllowedFor`       |
| A photo joining an event moves its files                    | `refileCapture` (MOD2-03), any fact the layout uses                                          |
| Event page, Player page, All view                           | `capturesFor(modes)` and the nullable-species grid (MOD2-04, MOD2-12)                        |
| Sports imports land in Sports; Preen and Lightroom handoffs | `importModeFor` (MOD2-02), the one decision point                                            |
| Stats per event and player (SPT4-02)                        | Core Stats loaders read every visible mode; mode sections sit beside them (MOD2-07, MOD2-18) |
| Review's Players tab (SPT3-05)                              | Review sections already read the modes (MOD1-12, MOD2-18)                                    |
| Lightroom publish renders into the edits rule's folder      | `filingFolderForCapture` (MOD2-03), for LRM2-02's destination-path query                     |
| Exports link to their RAW in every mode                     | Versions within one mode, explicit evidence slot (MOD2-06)                                   |
| Keywords per mode root                                      | Moving modes rewrites only the mode's keyword part (MOD2-11); tags untouched                 |

## Risks

| Risk                                                                 | Guard                                                                                                           |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The left join on species changes a Wildlife query plan               | `capturesFor` keeps `captures` for Wildlife-only; MOD2-20 diffs SQL and compares plans on a real-shaped library |
| A General photo files into a Wildlife folder, or the other way round | One `filingFolder` by mode; per-mode tests for every import path; taxon levels refused outside Wildlife         |
| Moving modes loses files or species                                  | Copy, verify, record, remove through the filing queue; Undo restores rows and files; `wildlife_species_id` kept |
| A version group split across modes                                   | Linking within one mode only; a group moves as one                                                              |
| General shows photos the user turned off                             | `capturesFor(viewModes)` on every shown MOD-2 statement; MOD-1's shown statements listed for MOD-3              |
| A Wildlife account sees General UI                                   | Every new control behind a non-Wildlife mode; before and after screenshots must match                           |
| Parallel workers collide on generated types or shared components     | Types regenerated once per wave; `PhotoMenu` and `App.tsx` split across waves 3 and 4                           |
| A huge folder tree or timeline is slow                               | Cached per library stamp, `FolderTree` paging, keyset jumps; 60,000-photo and 5,000-folder Playwright checks    |
| Old sync peers                                                       | General uploads only to protocol 3; `wildlifeSpecies` optional                                                  |

## Decisions for the owner

The tasks assume each recommendation; only these change what gets built.

1. **General's default folder layout.** Recommend `General/<year>/<date> <trip or place>` (a General top folder).
   - For: each mode keeps its own tree, so a General `2024/2024-03-14` never mixes with a Wildlife date layout's
     folders of the same name, and it matches Vehicles' and Sports' defaults.
   - Against: one extra folder level for someone who only shoots General.
   - Alternative: `<year>/<date> <trip or place>` at the library's top, as the main plan's decision 14 proposed:
     cleanest for General-only, but it can share folders with a Wildlife layout by date.
2. **With Wildlife and General both on, what happens to a photo the check calls not wildlife?** Recommend: sure ones
   become General photos at import, listed in the import summary with Move to Wildlife one click away; unsure ones
   stay in Review as today; photos already set aside get an "Add as General photos" button, never moved on their own.
   - For: no Review pile of car and family photos; a wrong call is one undoable move.
   - Against: the wildlife check's mistakes are filed before anyone looks.
   - Alternative: every not-wildlife photo waits in Review for a click (safest, slower for big cards).
3. **Is the Library its own page, and does Lifer get it?** Recommend extending the Gallery (Day and Month groups, a
   month scrubber, a Folders panel), shown only when a non-Wildlife mode is on.
   - For: one photo grid and one set of filters (rules C2, C11); Lifer stays exactly as it is.
   - Against: Lifer users who'd like browsing by folder don't get it.
   - Alternatives: show the timeline and folders in Lifer too (small, useful, but a visible change); or a separate
     Library page (two grids to keep in step).
