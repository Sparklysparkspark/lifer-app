# MOD-2 implementation plan: General mode and per-mode filing

Status: plan, 2026-12-24; owner decisions settled the same day (see the end). No code changed. Breaks down MOD-2
from [One archive app with modes](./modular-photo-apps.md) ("General mode", "Core job: archive hygiene", "How a
photo moves between modes", "Phases"), on top of [MOD-1](./mod-1-implementation.md). Task prefix `MOD2-`.

**Goal.** A photo can live in Lifer without a species. General photos import, pair with their RAWs, file into a
folder layout the user chooses (a preset, their own pattern, or one Lifer reads from a folder they already keep),
group into versions, move to and from Wildlife with their files following, and show in the Gallery, albums, trips,
the map, search and the core of Stats. The Library (timeline and folders) is where a General photographer browses.
Lifer for a wildlife user stays exactly as it is.

**What MOD-2 doesn't do.** There is still no Modes page or route to switch modes (MOD-1 decision 6): General is on
only where a test or the screens harness sets `users.modes`. MOD-3 adds the switch, the mode switcher, the All view
and the per-mode `?mode=` narrowing. No Vehicles or Sports code; their seams are named below so they plug in.

**How we know Lifer is unchanged.** Same bar as MOD-1: every existing test passes unedited, the before and after
screenshot pass of every main page matches for a Wildlife account, a real-shaped database migrates with identical
`captures` rows, and the gallery, album, trip and stats queries for a Wildlife-only account are byte-identical SQL
(see `capturesFor` in MOD2-02). Each General seam gets its own test with `modes = '{general}'` or
`'{wildlife,general}'`.

**Models.** Opus 5.5 builds and reviews schema, filing, the layout matcher, imports, file moves, sync and query
moves. Sonnet 5.5 builds UI wiring, copy and docs, with an Opus review wherever the UI decides what data loads or
what files move.

## Standing rules for every task

- Commits: organised, themed commits on main, no branches or PRs, no AI attribution. Never `git add -A`, never
  stash; `git add -p` for any file another session may also touch.
- Migrations and integration tests run with `DATABASE_URL` pointing at `lifer_test`, never `lifer`.
- Any API server started outside vitest (screens harness, manual checks) runs with `HOME` set to a scratch folder.
- No rebuild of the desktop dev app while any worker is editing `apps/web` or `apps/api`.
- **Generated API types:** API tasks in one wave don't commit `apps/web/src/api/schema.gen.ts` or
  `openapi.gen.json`. The wave's stabilise pass runs `npm run gen:api-types` once after every API task of the wave is
  committed, so parallel workers never edit those files.
- **A real events-and-trips library** (the owner's, described below with invented names) is the reference for the layout
  matcher. It is read-only: list folder names, never write, rename, move or create anything there. Tests use a
  fixture tree with the same names, built in a temp folder.
- No em dashes in code, comments, copy or docs. Short why-comments only.
- UI tasks read `docs/plans/ux-rules.md`, name the rules they touch (listed per task), use house components
  (`PhotoGrid`, `PhotoMenu`, `FolderTree`, `FolderPath`, `Modal`, `SidePanel`, `SegmentedControl`, `EmptyState`),
  extend them instead of styling locally, and finish with the screenshot HIG self-review: light and dark, 390, 1280
  and 2560 px, extreme seed, for a Wildlife account (must match before) and a General account.
- **Owner principles, as they apply here.** Lifer suggests and the user confirms anything that changes how photos
  are grouped or filed (a layout, a matched folder, a folder becoming a trip); the follow-through (files moving after
  a confirmed move) is automatic with Undo. Existing files are never moved without the user confirming. Long work
  (a re-file of thousands of files, adding a set-aside batch as General, reading a big folder) is a background job.
  A drive that isn't connected never hides a photo or a folder. Nothing is built where the data can't support it
  everywhere.

## Migration numbers

| Number | File                               | Task    |
| ------ | ---------------------------------- | ------- |
| 243    | `243_mode_filing_rules.sql`        | MOD2-01 |
| 244    | `244_capture_wildlife_species.sql` | MOD2-01 |

Main's latest is `242_analyze_capture_domain.sql`. The vehicles branch's renumbered migration (MOD-6) and Sports'
`<n>_events.sql` take the next free numbers above 244 when they start.

## Folder layouts: presets, patterns and matching a folder you already keep

The owner's decision: no single default. General ships a few presets, every layout is editable, and Lifer can read
a folder the user already keeps, propose its pattern, and use it once the user confirms.

### The reference library

A real General archive kept by hand looks like this (the shapes are real; the names are invented):

```text
Picture Folder/
  Family Events/                     45 folders: "Christmas 2012", "Grandma's 80th Birthday 2019", "Grad 2025"
  Family Trips/                      47 folders: "Iceland 2007", "Portugal - Lisbon 2014", "Chile 2019"
    Archive/2005 Summer Vacation
    Chile - Patagonia Hiking 2023/   the user's own subfolders: Landscapes, People, Other
  Miscellaneous Photos by Year/
    2001 Miscellaneous/              "Apr 2001", "July 2001", "Dec 2001", plus "2001 Lake Cabin", "School Fair", "Archive"
  Other/Photography Portfolio
```

What it teaches the design:

- **Three kinds of photo, each with its own branch:** a photo at an event, a photo on a trip, and everything else
  (by year, then month). The top folder of each branch is a fixed word the user chose ("Family Trips").
- **The year sits inside a named folder,** at the end ("Christmas 2012") or the start ("2005 Summer Vacation").
- **Month names vary** in one folder ("Apr 2001" beside "July 2001").
- **Exceptions are normal:** a named folder among month folders, an `Archive` folder, the user's own subfolders
  inside a trip (`Landscapes`, `People`), a whole `Other` branch. Lifer leaves all of them alone.
- **Names carry characters filing would clean** (`Portugal - Lisbon:Sintra 2018`); the matcher reads names as
  they are and only cleans names it creates.

### Events and trips

Lifer's trips are the natural home for both. A trip gains a kind, `trip` or `event` (migration 243), set when it's
made and changeable on the trip page. "Christmas 2012" is a one-day trip of kind `event`. Filing picks the branch:

1. The photo is in a trip of kind `event`: the event branch.
2. The photo is in a trip of kind `trip`: the trip branch.
3. Otherwise: the other branch (by date).

A rule without branches files every photo by one list of levels, as today. Sports' per-game events
([Sports mode](./sports-mode.md), `events` table) sit inside a trip and are a different thing; when Sports arrives,
its `{event}` token reads the Sports event first (owner decision 4).

### The pattern language

A filing rule is still an ordered list of folder levels, outermost first (`packages/shared/src/folderLayout.ts`).
One new level form, `name:<pattern>`, builds a folder name from tokens and the user's own words:

| Token                     | Value for a photo of 14 Mar 2026 on the trip "Kenya", at Nairobi, Kenya |
| ------------------------- | ----------------------------------------------------------------------- |
| `{year}`                  | `2026`                                                                  |
| `{month}`                 | `03`                                                                    |
| `{month name}`            | `March`                                                                 |
| `{month short}`           | `Mar`                                                                   |
| `{day}`                   | `14`                                                                    |
| `{date}`                  | `2026-03-14`                                                            |
| `{trip}`                  | `Kenya` (only for a trip of kind `trip`)                                |
| `{event}`                 | the trip's name when its kind is `event`                                |
| `{trip or place}`         | the trip's name, else the place name                                    |
| `{place}`                 | `Nairobi`                                                               |
| `{country}`, `{province}` | `Kenya`, its province                                                   |
| `{camera}`                | the camera model                                                        |

Rules for names:

- Words outside braces are kept as written: `name:{year} Miscellaneous`.
- An empty token drops out with the separator beside it (`{trip} {year}` with no trip is `2026`); a level whose
  tokens are all empty is no folder at all.
- A token whose value is already in the name isn't repeated: the trip "Canada 2007" with `{trip} {year}` is
  `Canada 2007`, never `Canada 2007 2007`.
- An undated photo's date tokens read `Undated`, so thousands of undated scans don't pile up in a branch's top
  folder.
- The category is not a token: it's the branch's first level, a `fixed:` word ("Family Trips").
- Today's `fixed:`, `date:` and `dateLabel:` levels keep working and stored rules are never rewritten; the editor
  shows them as their pattern equivalents.
- Taxon levels stay Wildlife-only. Sports adds `{season}`, `{sport}` and its `{event}` (SPT1-04), Vehicles its make
  and model, all as tokens, with no migration (rules are jsonb).

### Presets for General

| Preset           | Layout                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| By year and date | Every photo: `General/{year}/{date} {trip or place}`                                                                    |
| By date          | Every photo: `{year}/{date}`                                                                                            |
| Events and trips | Event: `Events/{event} {year}`. Trip: `Trips/{trip} {year}`. Other: `By year/{year} Miscellaneous/{month short} {year}` |

"Events and trips" mirrors the reference library; its category words are editable. Until the user picks, "By year
and date" applies, and the first General import says so in one line with Change beside it (never a blocking
step); Reorganize applies a later choice to Lifer's managed files.

### Matching an existing folder

"Match a folder I already have" in Where files go. The user picks a folder (`FolderPath`, rule D7); Lifer:

1. **Reads names only.** A background job lists folder names to four levels deep, at most 2,000 per level, no file
   contents. Nothing is written anywhere. A drive that isn't connected says so.
2. **Infers per level.** Each folder name is split into year, month (any of `Jan`, `Jan.`, `January`, `01`), day,
   date and words. For each set of sibling folders Lifer tries the templates the pattern language can write
   (`{words} {year}`, `{year} {words}`, `{month short} {year}`, `{year}`, `{date}`, `{date} {words}`) and keeps the
   one most siblings fit. Fit share is the confidence.
3. **Proposes branches.** Top folders become categories. Each is labelled event, trip or by date: month folders
   below mean by date; names with countries and places the offline town list knows ("Iceland", "Portugal - Lisbon")
   lean trip; words like Birthday, Christmas, Wedding, Reunion lean event. These are suggestions the user changes
   with one menu per category; a category can also be "leave alone" (the reference's `Other`).
4. **Shows its work.** Per level: the pattern, "44 of 45 folders fit", the ones that don't (shown, not hidden), and
   three example paths for a photo of each kind ("A photo from the trip Kenya, 14 Mar 2026, goes to
   `Family Trips/Kenya 2026`"). Folders it doesn't understand (`Archive`, a trip's own `Landscapes`) are listed as
   "left as they are".
5. **Is honest.** Below 70 percent fit on any level it relies on, or with no repeated structure, it says "Lifer
   couldn't find a pattern it can follow in this folder", shows what it saw (counts per level), and offers the
   presets. It never guesses a layout silently.
6. **Waits for the user.** Confirm saves the rule for General. Two separate, optional ticks, both off until chosen:
   - "Make these folders trips and events" (with the list, each with its kind and year from the name): creates
     trips whose `destination_folder` is that folder, so new photos from that trip file there.
   - "Add the photos in this folder to Lifer where they are": the existing in-place import ("Keep my structure"),
     as a background job. Existing files are never moved, renamed or rewritten, and Reorganize never touches files
     Lifer didn't file.

Month names are English only, like search (`project_search_english_only`); other languages fall back to numbers.

---

## Waves

Tasks in one wave edit disjoint files and can run in parallel. A wave starts when the one before it is committed
and its stabilise pass (types regenerated, main green) is done.

| Wave | Tasks                                               | Workers          | Why this order                                                           |
| ---- | --------------------------------------------------- | ---------------- | ------------------------------------------------------------------------ |
| 1    | MOD2-01 and MOD2-02 (one worker, in order), MOD2-03 | 2 Opus           | Schema, helpers, and the pattern language every filing task uses         |
| 2    | MOD2-04 to MOD2-09                                  | 6 Opus           | Filing core and the read moves, one area per worker                      |
| 3    | MOD2-10 to MOD2-15                                  | 4 Opus, 2 Sonnet | Imports, Move and the matcher need wave 2's filing; web needs its types  |
| 4    | MOD2-16 to MOD2-21                                  | 1 Opus, 5 Sonnet | Files wave 3 owned (`PhotoMenu`, `App.tsx`, sync), the matcher's screens |
| 5    | MOD2-22                                             | 1 Opus           | Verification pass over the whole of MOD-2                                |

22 tasks.

---

## Wave 1: foundation

### MOD2-01 Per-mode filing rules, trip kinds and the kept species (migrations 243, 244)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `packages/data-pipeline/migrations/243_mode_filing_rules.sql`, `244_capture_wildlife_species.sql`
  (new); `packages/data-pipeline/src/migration243.integration.test.ts` (new).
- **What changes:**
  - 243: `users.mode_filing_rules jsonb NOT NULL DEFAULT '{}'`, keyed by mode (`general`, later `vehicles` and
    `sports`), each value a `FilingRules` object. Wildlife keeps reading `users.filing_rules` exactly as today, so
    nothing a Lifer user set moves or is rewritten. Also `trips.kind text NOT NULL DEFAULT 'trip' CHECK (kind IN
('trip', 'event'))`; every existing trip stays a trip.
  - 244: `captures_all.wildlife_species_id uuid NULL REFERENCES species ON DELETE SET NULL`: the species a photo had
    before it moved out of Wildlife, so moving back restores it (main plan, "How a photo moves between modes").
    Drop and recreate `captures` and `library_captures` after the `ALTER`, as 240 did (`SELECT *` views freeze their
    columns).
- **Test that proves no behaviour change:** migrate a seeded `lifer_test` from 242: `captures` returns the same rows
  (hash as in MOD1-14), every `filing_rules` value is unchanged, `mode_filing_rules` is `{}` for every account,
  every trip has kind `trip`, and MOD1-01's view-columns guard passes with the new column.

### MOD2-02 Mode helpers: which photos a page shows, and which mode an import lands in

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/lib/modes.ts`, its unit test.
- **What changes:**
  - `capturesFor(modes: readonly Mode[]): string`, the one FROM source for anything the user looks at (lists,
    counts, covers, facets, folders). Exactly `{wildlife}` returns `"captures"`, so Lifer's SQL stays
    byte-identical. Anything else returns `(SELECT * FROM library_captures WHERE domain IN (<literals>))`, the
    literals checked against `MODES` (a closed list, so inlining is safe and the planner sees constants). MOD-3's All
    view and switcher pass a different list; Sports' Event page and Vehicles reuse it.
  - `viewModes(userId)`: the account's modes for now (`userModes`); MOD-3 intersects it with the switcher's choice.
    Photos in a mode that's off stay out of sight and come back when it's on again (main plan, "Off means
    invisible").
  - `importModeFor(userId, outcome)`: the one place an import decides a photo's mode, so card, folder, watched
    folder, Immich, Lightroom and Preen handoffs agree. Wildlife on and a species settled: Wildlife. General on and
    (Wildlife off, or the wildlife check is sure there's no wildlife): General (owner decision 2). Anything else:
    today's path (set aside, or ask in Review). MOD-6 adds the vehicle check between the two; Sports defaults its
    own imports here.
  - The rule for identity statements (duplicate checks, file identity, membership writes, records file, sync) is
    unchanged from MOD-1: they read every mode. Only shown statements go through `capturesFor`.
- **Test:** unit tests: `capturesFor(["wildlife"])` is `"captures"`; two modes give the filtered source; an unknown
  string throws. `importModeFor` for each mode set (`{wildlife}`, `{general}`, `{wildlife,general}`) against
  settled, unsure, not-wildlife and no-animal outcomes.

### MOD2-03 The pattern language, branches and presets

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `packages/shared/src/folderLayout.ts`, `packages/shared/src/folderPattern.ts` (new), exported from
  `packages/shared/src/index.ts`, and their unit tests.
- **What changes:** everything in "The pattern language" and "Presets for General" above, as pure code shared by
  API and web:
  - `name:<pattern>` levels in `isLayoutLevel`, with the token list, a length cap (120 characters, as `fixed:`), and
    no path separators.
  - `FilingRule.branches?: { when: "event" | "trip" | "other"; levels: string[] }[]`; `layout` stays for rules
    without branches.
  - `renderFolderName(pattern, facts)` (empty tokens drop with their separator, no repeated values, `Undated`),
    `levelsForPhoto(rule, facts)` (picks the branch by trip kind), and `patternOf(level)` for showing today's
    `date:` and `dateLabel:` levels in the editor.
  - `MODE_FILING_PRESETS: Partial<Record<Mode, { id; rules: FilingRules }[]>>` with General's three presets, the
    first used until the user picks. `levelsAllowedFor(mode)`: taxon levels only for Wildlife.
- **Test:** table tests from the reference library: each preset and the matched rule give the expected path for an
  event photo, a trip photo, an undated photo, a photo with a place and no trip, a trip whose name already holds the
  year, a 200-character trip name, and a name with `/`, `:` and trailing dots. Every Wildlife layout in the existing
  `organizedPath` tests renders unchanged.

---

## Wave 2: filing core and the read moves

### Every statement still on `captures`, and MOD-2's decision

61 non-test files in `apps/api/src` and `packages/core/src` read `captures` after MOD-1
(`grep -E "(FROM|JOIN) captures\b"`). Wildlife-only files keep it for good (Collection, species, regions, packs,
iNaturalist, eBird, matching, phone, the life list; MOD-1's table lists them). The rest:

| Area                  | File:line (what it is)                                                                                                                                                                                                                                                                                             | Decision                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gallery grid          | `gallery/routes.ts:224` `galleryCapturesSource` (every grid, search, count, map, Needs placing tray via `unplaced.ts:100` and `map.ts:140`, smart albums); `:130-133` `GALLERY_ITEM_JOINS` inner `JOIN species`                                                                                                    | **MOD2-05**: `capturesFor(viewModes)`; `LEFT JOIN species`, species fields nullable in `gallery/responses.ts:22` and the rest of `GalleryItem`                         |
| Gallery facets        | `gallery/routes.ts:801`, `:807` (places a query can name), `:1329`, `:1332` (has video, has audio), `:1372` (similar groups' rows), `:1510` (regions with photos)                                                                                                                                                  | **MOD2-05**                                                                                                                                                            |
| Gallery, Wildlife     | `gallery/routes.ts:782` (species synonyms), `:1448` (taxa facet), `:1477-1485` (life stage, sex, plumage, morph)                                                                                                                                                                                                   | Wildlife, stay                                                                                                                                                         |
| Similar and scenes    | `gallery/similar.ts:121` (dismiss pairs), `:166` (candidates, run per species), `:199` (a photo's group); `gallery/sceneRoutes.ts:40`, `:70`, `:112`, `:201`                                                                                                                                                       | **MOD2-05**; runs group by `COALESCE(species_id::text, domain)`, so General near-duplicates group within General                                                       |
| Albums                | `albums/routes.ts:82` (members), `:162` (count), `:177`, `:188` (cover quad), `:184`, `:365` (cover photo still shown), `:352` (`excluded_count`), `:358`, `:452` (cover is yours), `:474`, `:573` (auto cover), `:685` (exclusions grid), `:792`                                                                  | **MOD2-06**, all together, so grid, count and cover always agree                                                                                                       |
| Album suggestions     | `albums/suggestions.ts:117` (years), `:128` (trips), `:178`, `:189` (regions, countries); `:148` (species)                                                                                                                                                                                                         | **MOD2-06**; `:148` stays Wildlife                                                                                                                                     |
| Trips                 | `trips/routes.ts:190` (count and dates), `:193`, `:200` (cover and quad), `:410` (cover pick), `:634` (photos grid, inner species join)                                                                                                                                                                            | **MOD2-06**; `species_count` in the same aggregate keeps counting only species                                                                                         |
| Trips, Wildlife       | `trips/routes.ts:497`, `:502`, `:543`, `:579`, `:586`, `:698` (species cards and covers, lifers); `trips/membership.ts:97` (species)                                                                                                                                                                               | Wildlife, stay                                                                                                                                                         |
| Covers and trash      | `lib/autoCovers.ts:58` (album auto cover); `captures/trash.ts:312` (album cover after a trash); `captures/trash.ts:535` (Trashed Photos list, `captures_all` with inner `JOIN species`)                                                                                                                            | **MOD2-06**; `:535` becomes `LEFT JOIN species` so a trashed General photo is listed and restorable. `autoCovers.ts:33`, `trash.ts:276`, `:279`, `:345` (species) stay |
| Versions              | `captures/versions.ts:270` (nearby candidates), `:327` (picker by file name), `:148` `describeCandidates`; `uploads/versionGrouping.ts:432` `sameSpecies` on `captures_all`, `:617` (edited version's head, inner species join)                                                                                    | **MOD2-07**: within one mode, and for Wildlife within one species as today                                                                                             |
| Stats, core           | `stats/overview.ts:147`, `:191`, `:213`, `:248`, `:254`, `:260`, `:284`, `:315`, `:349`, `:368` (exif buckets, per month, gear, time of day, scatter, countries, total); `stats/routes.ts:123` (CSV export); `stats/shotKinds.ts:107`; `stats/insights.ts:76-78` (archive health totals), `:200` (photography DNA) | **MOD2-08**                                                                                                                                                            |
| Stats, Wildlife       | `stats/overview.ts:485` (timeline lifers) and `loadGhostLost`; `stats/insights.ts:41`, `:119`, `:163`, `:193`; `stats/yearInReview.ts` (8)                                                                                                                                                                         | Wildlife, stay; Year in Review is gated whole on Wildlife (MOD2-20), since its headline is new species                                                                 |
| Marks and metadata    | `userdata/writeRoutes.ts:186` (a photo's marks through the API) with `applyPhotoMarks` `:38`; `uploads/templateVars.ts:145` (`captureFacts`, `speciesId` typed non-null)                                                                                                                                           | **MOD2-09**. `writeRoutes.ts:56` (best quality per species) and `settings/metadataSettings.ts:276` stay Wildlife                                                       |
| Folder layout         | `uploads/managedFolders.ts:668` (`folderLayoutExample`, the Settings preview)                                                                                                                                                                                                                                      | **MOD2-04**, per mode and per branch                                                                                                                                   |
| RAW pairing           | `uploads/rawMatching.ts:38`, `:70`, `:97` (all inner `JOIN species`); `library/reimport.ts:739`                                                                                                                                                                                                                    | **MOD2-10** and **MOD2-11**: `library_captures`, species `LEFT JOIN`, the match carries `domain`; removes both `shortcut:` comments                                    |
| Video frame           | `uploads/videoFrame.ts:52`                                                                                                                                                                                                                                                                                         | **MOD2-10**: a frame from a General video saves as a General photo                                                                                                     |
| Import duplicate      | `uploads/inspect.ts:251` ("already in Lifer as" on the check screen, inner species join)                                                                                                                                                                                                                           | **MOD2-10**                                                                                                                                                            |
| Time shift            | `captures/takenAtShift.ts:49`, `captures/takenAtLocal.ts:19` (`first_collected`)                                                                                                                                                                                                                                   | Wildlife, correct as is: a General photo has no species to follow                                                                                                      |
| Public API, species   | `userdata/routes.ts:96`, `:99`, `:101`, `:188`, `:225`, `:298` (all per species)                                                                                                                                                                                                                                   | Wildlife, stay                                                                                                                                                         |
| File serving          | `photos/routes.ts:299` (species cover fallback)                                                                                                                                                                                                                                                                    | Wildlife, stay                                                                                                                                                         |
| Outside sources       | `integrations/immich/sync.ts` (species tag write-back), `applePhotos/send.ts`, `lightroom/apply.ts:218`                                                                                                                                                                                                            | Wildlife; Publish (MOD-5) and LRM are the per-mode versions                                                                                                            |
| Shown, moved in MOD-1 | `places/suggestions.ts`, `places/savedSpots.ts`, `captures/tags.ts`, `portfolio/*`, `shares/routes.ts` (read `library_captures` with no mode filter)                                                                                                                                                               | MOD-3, with the switch: until a mode can be turned off, no photo can be in an off mode. Listed so MOD-3 applies `capturesFor` to the shown ones                        |

Each moved statement gets one test: a test-inserted `general` capture appears (or counts) with
`modes = '{wildlife,general}'`, doesn't with `'{wildlife}'`, and the feature's existing test passes unedited.

### MOD2-04 Filing per mode

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/lib/userFileSettings.ts`, `apps/api/src/uploads/managedFolders.ts`,
  `uploads/organizedPath.ts`, `uploads/filingQueue.ts`, `uploads/reorganizeOriginals.ts`, `uploads/captureRows.ts`,
  `apps/api/src/settings/routes.ts` (`:138`, `:170-183`), and their tests.
- **What changes:**
  - `getUserFileSettings(userId, mode = "wildlife")`: Wildlife reads `filing_rules` as today; another mode reads
    `mode_filing_rules[mode]`, else its first preset, through `parseFilingRules` with that mode's allowed levels and
    branches.
  - `filingFolder(userId, subject, base, o, settings?)` where `subject` is `{ mode: "wildlife", speciesId }` or
    `{ mode }`. `speciesFolder` stays as a thin wrapper for Wildlife, so its 12 callers don't change. Other modes
    skip `speciesFolderParts` (`:407`), read the trip's name and kind, pick the branch with `levelsForPhoto` and
    render `name:` levels with `renderFolderName` (MOD2-03) inside `originalsFolder`. Sports adds its event and
    season facts here.
  - A trip with its own `destination_folder` keeps winning, as today (`filingTarget` at `:244`): that is how a
    matched trip folder keeps receiving its photos.
  - `refileCapture(userId, captureId)`: generalises `moveManagedOriginalToSpeciesFolder` (`:536`) to "a fact the
    layout uses changed" (mode, species as before, a trip's kind or name, Sports' event later): every managed
    original of the capture and its versions goes through the filing queue (copy, verify, record, remove). Linked
    and in-place files never move. `filingFolderForCapture(captureId, kind)` is exported for LRM2-02's
    destination-path query.
  - `filingQueue.ts:150` no longer throws for a file with no species: it files by the capture's mode.
    `reorganizeOriginals.ts:157-167` reads the capture's `domain` and files each original by its mode's rules; the
    unmatched-RAW branch (`:242`) stays Wildlife.
  - `insertCapture` (`captureRows.ts:45`) takes `mode` and `speciesId: string | null`, and inserts into
    `captures_all` (not the `captures` view, which only Wildlife rows belong to). Wildlife callers pass nothing new.
  - `folderLayoutExample` (`managedFolders.ts:668`) previews per mode, one example per branch.
  - Settings route: GET `/settings` gains `modeFilingRules` for the modes that are on; PUT
    `/settings/filing-rules` takes an optional `mode` (absent means Wildlife, today's body unchanged). Changing a
    mode's rules offers Reorganize for that mode's managed files only.
- **Test that proves no behaviour change:** every existing filing, drive, hold, reorganize and import test passes
  unedited. New: a `general` capture's JPEG, RAW and video file by each General preset, including the
  events-and-trips branches (an event photo, a trip photo, a loose photo, an undated one); a custom rule on a second
  drive; a held file reaches its drive with the General layout; changing a trip to an event re-files its managed
  files and leaves in-place ones alone; Reorganize moves General files by General rules and leaves Wildlife files
  alone; a taxon level in a General rule is refused with a 400.

### MOD2-05 Gallery, search, similar photos, scenes and the folder tree read every mode that's on

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/gallery/routes.ts`, `responses.ts`, `similar.ts`, `sceneRoutes.ts`, `unplaced.ts`,
  `map.ts`, `folders.ts` (new), and their tests.
- **What changes:**
  - The statements marked MOD2-05 above. `GALLERY_ITEM_JOINS` becomes `LEFT JOIN species`; `collection/map.ts:165`
    shares it and reads `captures`, where every row has a species, so its result can't change (check its plan in
    MOD2-22).
  - **Folders for the Library:** `GET /gallery/folders` returns the folder tree of the visible photos' originals
    (`originals.ref` directory, or drive plus `volume_relative_path` for files on drives), with photo counts, cached
    per `libraryStamp`. It is built for the All view from the start (owner, 2026-12-24): the tree is the real
    folders on disk, never a per-mode tree; roots are the library and each drive, not a mode's top folder; each
    folder carries its count per mode (`counts: { general: 812, wildlife: 40 }`), so MOD-3's All view shows every
    mode's folders together and a mode view shows only its own, from the same answer. A drive that isn't connected
    still lists its folders, marked as not connected. A gallery filter `folder` (repeatable) lists photos with an
    original in that folder or below. Shapes `FolderTree` already takes (`components/FolderTree.tsx`, built for
    thousands of folders).
  - **Timeline:** `GET /gallery/months` returns photo counts per month for the scrubber, under the current filters;
    the gallery list takes `startAt=YYYY-MM`, which starts the newest-first keyset at that month's end, so jumping
    to 2014 in a 200,000-photo library is one page load.
- **Test:** existing gallery, search, map, unplaced, similar and scene tests pass unedited. New: a `general` photo is
  listed, counted, found by place, date and CLIP text, placed from the Needs placing tray, grouped as a near-duplicate
  only with other General photos, and absent with `modes = '{wildlife}'`; one folder holding General and Wildlife
  photos reports both counts, and only the visible mode's with one mode on; the folder tree counts a drive's folders
  while the drive is unplugged; `startAt` lands on the right month across a year boundary.

### MOD2-06 Albums, trips, trip kinds, covers and the Trashed Photos list

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/albums/routes.ts`, `albums/suggestions.ts`, `albums/responses.ts`,
  `apps/api/src/trips/routes.ts`, `trips/responses.ts`, `apps/api/src/lib/autoCovers.ts`,
  `apps/api/src/captures/trash.ts`, and their tests.
- **What changes:** the statements marked MOD2-06, together: album and trip grids, counts, covers, cover picks,
  `excluded_count` and the album suggestions' pre-filters read `capturesFor(viewModes)`; species columns in the trip
  photos response become nullable; removes the two "until MOD-2" comments (`albums/routes.ts:78`,
  `trips/routes.ts:608`). The Trashed Photos list (`trash.ts:535`) left-joins species. Trips gain `kind` in their
  responses and in create and update; changing it calls `refileCapture` for the trip's managed General files in the
  background.
- **Test:** existing album, smart album, suggestion, trip, cover and trash tests pass unedited, and
  `albums/generalPhotos.integration.test.ts` flips from "not counted, not its cover" to "counted and can be its
  cover". New: a trip of Wildlife and General photos counts both and shows `species_count` from the Wildlife ones
  only; making a trip an event re-files its General files and Undo puts them back; trashing an album's General cover
  repoints it; a trashed General photo is listed and restores.

### MOD2-07 Versions link within one mode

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

### MOD2-08 Core Stats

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

### MOD2-09 Photo marks through the API and the metadata preview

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

## Wave 3: imports, Move to another mode, the matcher, and the web

### MOD2-10 Uploads, RAW pairing and video frames take a mode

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

### MOD2-11 Folder, library and Immich imports land in the right mode

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/library/reimport.ts`, `library/setAside.ts`, `library/routes.ts`, `library/rawCatchUp.ts`,
  `apps/api/src/trips/import.ts`, `apps/api/src/integrations/immich/sync.ts`, and their tests.
- **What changes:**
  - `importJpeg` and `importRaw` (`reimport.ts:446`, `:693`) call `importModeFor` on each outcome. With only General
    on, nothing is matched at all (no CLIP species work, no wildlife check) and every photo is General. With both on
    (owner decision 2): a sure not-wildlife photo is General, listed in the import summary with Move to Wildlife one
    click away; unsure and unrecognized ones stay in Review as today.
  - An in-place import of a folder (the matcher's second tick, "Keep my structure") files nothing and moves
    nothing; its photos join the trips the matcher made when their folder is that trip's `destination_folder`.
  - RAW catch-up (`reimport.ts:739`, `rawCatchUp.ts`) pairs with any mode's photo through `library_captures`; the
    species-misfile check (`:760-775`) runs only for Wildlife matches. Remove the `shortcut:` comment at `:730`.
  - **Photos already set aside as not wildlife** stay where they are when General is on. Review and Settings >
    Library offer "Add as General photos" for the not-wildlife list: one background job (`createJob`), resumable,
    progress on the row, toast with Undo when done. Lifer suggests; the user presses it.
  - Trip folder imports and Immich album sync use the same decision; Immich keeps writing species tags only for
    Wildlife photos.
- **Test:** existing reimport, set-aside, catch-up, trip import and Immich tests pass unedited. New: a folder of
  mixed photos with `{general}` imports every file as General and runs no matching (spy); with `{wildlife,general}`
  a sure not-wildlife photo is General and an unsure one is set aside; an in-place import of the reference fixture
  leaves every file's path and hash unchanged and puts each photo in its folder's trip; "Add as General" on 2,000
  set-aside rows runs as a job, survives a restart and is undone in one step.

### MOD2-12 Move to another mode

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
  - Files follow: `refileCapture` (MOD2-04) for each, in the background through the filing queue; XMP sidecars and
    embedded keywords drop species keywords and keep tags. Only the mode's own keyword parts change, so LRM's roots
    later map cleanly.
  - Undo restores mode, species and files in one step (an undo token, as bulk placing does). Above 5,000 photos it
    runs as a job, like bulk placing (`captures/routes.ts:384-410`).
  - Only into modes that are on; a move out of a mode that's off is refused.
- **Test:** move 3 Wildlife photos (one a lifer, one a species cover, one a version group head) to General: life
  list, first dates and covers update; files move to the General layout and their hashes verify; Undo puts every row
  and file back. General to Wildlife restores the kept species. A held file whose drive is unplugged waits and moves
  when it's back.

### MOD2-13 The layout matcher

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/library/layoutMatch.ts`, `library/layoutMatchRoutes.ts` (new; registered from
  `settings/routes.ts`'s plugin list without touching its handlers, or from the app's route list if that file is
  busy), a fixture builder `library/__fixtures__/referenceTree.ts` (names from the reference library), and their
  tests.
- **What changes:** "Matching an existing folder" above:
  - `POST /library/layout-match` with a folder (desktop: a path from the picker; server: a path under an allowed
    root, the same checks watched folders use) starts a background job that lists folder names only and returns a
    proposal: branches with their category, kind and pattern per level, fit counts and confidence, the folders that
    don't fit, the folders left alone, three example paths per branch, and the named folders it could make into
    trips and events (name, kind, year). Or the honest "no pattern" answer with what it saw.
  - Classification uses the offline town list and region names (core since MOD1-04) to lean a name towards trip; it
    never calls the network.
  - `POST /library/layout-match/:id/apply` with what the user confirmed: saves the rule for the mode (through
    MOD2-04's settings code), optionally creates the trips (kind and `destination_folder` set, start and end dates
    from the year until photos refine them, skipping a folder already some trip's folder), and optionally starts the
    existing in-place import of the folder. Each part is its own Undo; nothing is moved or written in the folder.
  - Limits for extremes: 10,000 folders a level are sampled, not refused; names up to 255 characters; mixed month
    forms; a folder name holding `:`.
- **Test:** the reference fixture gives three branches (Family Events: event, `{words} {year}`, 44 of 45 or better;
  Family Trips: trip, the same pattern, `Archive` left alone; Miscellaneous Photos by Year: by date,
  `{year} Miscellaneous` then `{month short} {year}` with "2001 Lake Cabin" and "School Fair" listed as not fitting)
  and leaves `Other` alone; a flat folder of 3,000 camera folders (`100CANON`) gives the honest "no pattern" answer;
  apply creates trips and changes no byte in the fixture tree (hash of every path before and after). A manual
  read-only run against the reference library itself, recorded in the hand-back.

### MOD2-14 Shared photo UI handles a photo with no species

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (null handling across every grid). **Size:** M.
- **Files:** `apps/web/src/components/Lightbox.tsx`, `components/PhotoMenu.tsx`, `pages/gallery/useGalleryEdits.ts`,
  `pages/album/AlbumPhotoGrid.tsx`, `pages/trip/TripPhotoGrid.tsx`, `pages/trip/tripFilters.ts`,
  `pages/SharePage.tsx`, `pages/PortfolioPage.tsx`, `pages/TrashedPhotosPage.tsx`, `lib/photoListFilters.ts`, and
  their tests. Starts after wave 2's types are regenerated.
- **What changes:** with the nullable species fields from MOD2-05 and MOD2-06: no species line, chip or "View
  species" item for a General photo; species sorts put General photos after the species, under the shared order;
  labels fall back to the place or date, never "Unknown species". Nothing changes for a photo with a species.
- **UX rules:** C3, C11, C12, S2, S4, S7, S8, W5, W9, A1, A3, U1.
- **Test:** existing component tests pass unedited. New: each grid and the viewer render a General item with no
  `undefined`, no empty species row and no dead menu item; HIG screenshots of Gallery, an album, a trip, a share
  page and the viewer with mixed photos.

### MOD2-15 Library: timeline and folders

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (data loading and paging). **Size:** M.
- **Files:** `apps/web/src/pages/GalleryPage.tsx`, `pages/gallery/GalleryHeader.tsx`, `galleryHelpers.ts`,
  `useGalleryDisplayPrefs.ts`, `useGalleryListing.ts`, `useGalleryFilters.ts`, `pages/gallery/LibraryFolders.tsx`
  and `TimelineScrubber.tsx` (new), `apps/web/src/App.tsx` (`Home` at `:114`), `components/AppSidebar.tsx`,
  `components/AppNav.tsx`, and their tests.
- **What changes (owner decision 3):** the Gallery is the Library. When a non-Wildlife mode is on it gains: Day and
  Month in the View menu's Group by (galleryHelpers' group keys; `GalleryGroupBy` at `:311`), a month scrubber at
  the right edge from `/gallery/months` that jumps with `startAt`, and a Folders side panel (`FolderTree` in the
  shared `SidePanel`) that filters by folder. Without Wildlife, `/` opens it and the sidebar item is named Library
  with its own icon (not Collection's grid, main plan "Icons"). A Wildlife-only account sees today's Gallery exactly.
  The Folders panel takes the visible modes as input and never assumes one: it shows the folders and counts
  `/gallery/folders` returns for them, so MOD-3's All view (every mode at once) and a single-mode view use the same
  panel, with a small mode marker on a folder only when more than one mode is visible.
- **UX rules:** C1, C2, C4, C11, P1, P3, P4, S7, S9, S11, L1, L7, N1, N3, A1, A2, M13, T6, W5.
- **Test:** existing Gallery tests pass unedited. New: Playwright with 60,000 photos across 30 years and 5,000
  folders: Group by Month renders headers that match their counts, the scrubber jumps to 2004 in one page load and
  Back returns to the same month and scroll, a folder with 1,000 subfolders filters, a 200-character folder name
  wraps with a full-name tooltip, an unplugged drive's folder still shows marked as not connected, and with
  `{wildlife,general}` a folder holding both modes shows both markers. HIG screenshots for a General account and a
  Wildlife account (unchanged).

---

## Wave 4: after wave 3's files are committed

### MOD2-16 Sync uploads General photos and carries the kept species and trip kinds

- **Model:** Opus 5.5. **Review:** Opus 5.5, plus a read of old-peer compatibility. **Size:** S.
- **Files:** `apps/api/src/sync/push.ts`, `sync/changes.ts`, `sync/pushServer.ts`, `sync/mirror.ts`, the sync
  integration tests.
- **What changes:** `push.ts:328`'s shortcut goes: a General photo uploads through MOD2-10's `mode` field, to a
  protocol 3 server only. The capture change gains an optional `wildlifeSpecies` (scientific name), and the trip
  row an optional `kind`, written by tolerant receivers (missing means `trip`), so a move or a trip kind made on
  one device holds on the other. Protocol stays 3: the fields are optional.
- **Test:** every existing sync test passes unedited. New: a General photo made on the desktop uploads to a
  protocol 3 server and is held back from a protocol 2 one; a move out of Wildlife on the server, then back on the
  desktop, restores the species; an event made on the desktop is an event on the server.

### MOD2-17 Where files go: presets, patterns and Match a folder

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it decides where files go and what becomes a trip). **Size:** M.
- **Files:** `apps/web/src/pages/settings/WhereFilesGo.tsx`, `pages/settings/LibrarySettings.tsx`,
  `pages/settings/MatchFolderLayout.tsx` and `PatternLevelEditor.tsx` (new), `apps/web/src/lib/filingRules.ts`,
  `components/FilingSummary.tsx`, `pages/TripDetailPage.tsx` (trip or event), and their tests.
- **What changes:**
  - With two or more modes on, Where files go gets a `SegmentedControl` of the modes and edits that mode's rules; a
    Wildlife-only account sees today's screen exactly.
  - For General: the presets as cards with an example path each, then "Custom" (the pattern editor: one row per
    level, tokens inserted from a menu, never typed from memory, a live example path per branch) and "Match a
    folder I already have".
  - Match a folder: the folder picker, then the job's progress in place (the window stays usable), then the
    proposal in the shared `SidePanel`: per branch a menu for its kind (event, trip, by date, leave alone), the
    pattern, "44 of 45 folders fit" with the misfits one click away, three example paths, and the two optional ticks
    (make trips and events; add the photos where they are), both off. Confirm is the one primary action. The "no
    pattern" answer is an `EmptyState` that says so plainly and shows the presets.
  - The trip page gains Trip or Event (a `SegmentedControl` in its edit dialog).
  - Changing a mode's rules offers Reorganize for that mode only, running in the background; the first General
    import's one-line note ("Filed by year and date") links here.
- **UX rules:** C1, C3, C13, D1, D5, D7, F2, F4, F7, L3, L5, M10, M11, M13, S6, S7, S8, S11, W3, W5, W6, W8, W10, A1,
  A4.
- **Test:** existing settings and trip tests pass unedited. New: picking each preset saves under `mode: "general"`
  and leaves Wildlife's untouched; the pattern editor offers no taxon tokens in General; Playwright on the reference
  fixture: the proposal lists three branches, changing Family Trips to "leave alone" updates the examples, confirming
  with both ticks off creates no trip; a 10,000-folder fixture keeps the window responsive while the job runs. HIG
  screenshots of every step, both themes, 390 and 2560 px.

### MOD2-18 Move to another mode in the web

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (files move). **Size:** S.
- **Files:** `apps/web/src/components/PhotoMenu.tsx`, `pages/gallery/GallerySelection.tsx`,
  `pages/gallery/GalleryPhotoMenu.tsx`, `apps/web/src/hooks/usePhotoEdits.tsx`, and their tests.
- **What changes:** "Move to General" and "Move to Wildlife" in the photo menu and the selection bar, only when both
  modes are on and only for photos not already there. Into Wildlife opens the shared `SpeciesPicker` with the kept
  species first. The toast says where they went, with Undo; no confirm (F7). Files follow in the background.
- **UX rules:** C11, D2, D5, F1, F2, F3, F7, A1, A5, A6, M2, M12, W8, W12, W13.
- **Test:** select 300 photos, move, the toast counts them and Undo brings every one back; the item is absent for a
  Wildlife-only account.

### MOD2-19 Import review offers General

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it decides the mode a photo is filed in). **Size:** S.
- **Files:** `apps/web/src/components/importReview/*`, `components/PhotoImportRows.tsx`,
  `pages/BulkImportPage.tsx`, `pages/review/SetAsideItem.tsx`, `pages/review/setAside.ts`, and their tests.
- **What changes (owner decision 2):** with General on, a row the check is sure isn't wildlife shows General as its
  choice, with Move to Wildlife (a species pick) one click away; unsure rows keep today's Review path; with only
  General on there is no species column at all. Review's not-wildlife list gets the "Add as General photos" action
  from MOD2-11. Uses `importModeFor`'s answer, never a second rule in the web.
- **UX rules:** C3, D3, D5, F2, F4, S6, S7, W5, W8, W9, A1, A5.
- **Test:** an import of 500 mixed photos with `{wildlife,general}` files the sure not-wildlife ones as General and
  sends the unsure ones to Review; with `{general}` no species request fires; HIG screenshots of the import screen
  in both mode sets.

### MOD2-20 Wildlife-only pages, Stats and Review with Wildlife off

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

### MOD2-21 Docs

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `docs/docs/contributing/data-model.md` (`capturesFor`, the shown versus identity rule,
  `wildlife_species_id`, trip kinds), `docs/docs/contributing/database-migrations.md` (243, 244), the user guide page
  on where files go (presets, the pattern tokens, matching a folder; written so it reads the same in Lifer), and
  `docs/plans/modular-photo-apps.md` (MOD-2 marked done, the MOD-1 shown statements left for MOD-3).
- **Test:** `npm run check:em-dashes`, prettier, links resolve.

---

## Wave 5: verification

### MOD2-22 Prove Lifer is unchanged and General works end to end

- **Model:** Opus 5.5. **Size:** S. Runs after every other task is committed and no worker is editing.

1. **Full suites,** as MOD1-14: `npm test`, `npm run test:integration` on `lifer_test`, `check:migrations`,
   `check:api-types`, lint, `check:ux-code`, `check:copy`, the em dash scan, `test:e2e:main` and
   `test:e2e:extreme` with `e2e/perf-baseline.json`. A diff in a pre-existing test file is explained in the
   hand-back.
2. **Screenshots before and after** with the screens harness, `HOME` in the scratchpad, before from a worktree at
   the commit before MOD2-01 in `~/LiferWorktrees/mod2-before` (removed afterwards). Wildlife account: every image
   matches (`magick compare -metric AE -fuzz 2%`). Then a `{general}` run and a `{wildlife,general}` run of a seeded
   library with General photos, RAW pairs, versions, events, trips and drives, reviewed against the UX rules named
   above.
3. **SQL unchanged for Wildlife:** log the gallery, album, trip and stats statements for a Wildlife account before
   and after and diff them (only `GALLERY_ITEM_JOINS`' left join may differ); `EXPLAIN (ANALYZE, BUFFERS)` of the
   gallery list, search, album page, trip list, stats overview and `collection/map.ts:165` on the real-shaped
   `lifer_test` from MOD1-14, same indexes and timings within noise.
4. **Migration** 243 and 244 timed on that database and on the desktop's embedded Postgres: seconds, `captures`
   hash unchanged.
5. **General end to end:** a card of 2,000 mixed JPEGs, RAWs and videos imported with `{general}` under each preset:
   every file filed by its branch, RAWs paired, edits linked as versions, nothing matched, no catalog species query,
   no pack request. Then 500 moved to Wildlife and back with Undo, hashes verified at each step.
6. **The matcher on the real thing:** a read-only run against the reference library (names listed only; confirm
   afterwards that nothing in it changed, by a listing with sizes and modified times before and after). Record the
   proposal and confidence in the hand-back for the owner to judge.

---

## How MOD-2's seams fit Sports, Lightroom and the All view

| Need                                                        | MOD-2 seam                                                                                             |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Sports files as `Sports/<season>/<date> <event>` (SPT1-04)  | `mode_filing_rules` keyed by any mode, presets per mode, tokens added to the pattern language          |
| A photo joining an event moves its files                    | `refileCapture` (MOD2-04), any fact the layout uses                                                    |
| Event page, Player page                                     | `capturesFor(modes)` and the nullable-species grid (MOD2-05, MOD2-14)                                  |
| Beaver's All view with the folder sidebar                   | Folder tree of real folders with per-mode counts; the panel takes the visible modes (MOD2-05, MOD2-15) |
| Sports imports land in Sports; Preen and Lightroom handoffs | `importModeFor` (MOD2-02), the one decision point                                                      |
| Stats per event and player (SPT4-02)                        | Core Stats loaders read every visible mode; mode sections sit beside them (MOD2-08, MOD2-20)           |
| Review's Players tab (SPT3-05)                              | Review sections already read the modes (MOD1-12, MOD2-20)                                              |
| Lightroom publish renders into the edits rule's folder      | `filingFolderForCapture` (MOD2-04), for LRM2-02's destination-path query                               |
| Exports link to their RAW in every mode                     | Versions within one mode, explicit evidence slot (MOD2-07)                                             |
| Keywords per mode root                                      | Moving modes rewrites only the mode's keyword part (MOD2-12); tags untouched                           |
| Vehicles' make and model folders                            | New pattern tokens; the matcher learns them from the same templates                                    |

## Risks

| Risk                                                                 | Guard                                                                                                                            |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| The left join on species changes a Wildlife query plan               | `capturesFor` keeps `captures` for Wildlife-only; MOD2-22 diffs SQL and compares plans on a real-shaped library                  |
| A General photo files into a Wildlife folder, or the other way round | One `filingFolder` by mode; per-mode tests for every import path; taxon levels refused outside Wildlife                          |
| The matcher proposes a wrong layout and files land in odd places     | It only proposes; every branch, kind and pattern is shown with examples and misfits; below 70 percent it says it can't           |
| The matcher touches the user's own folder                            | It reads names only; apply never writes in the folder; tests hash the fixture tree before and after; MOD2-22 checks the real one |
| Trips of kind event and Sports' events are confused                  | One rule: a General event is a trip; a Sports event sits inside a trip, and `{event}` reads it first (decision 4)                |
| Moving modes loses files or species                                  | Copy, verify, record, remove through the filing queue; Undo restores rows and files; `wildlife_species_id` kept                  |
| A version group split across modes                                   | Linking within one mode only; a group moves as one                                                                               |
| General shows photos the user turned off                             | `capturesFor(viewModes)` on every shown MOD-2 statement; MOD-1's shown statements listed for MOD-3                               |
| A Wildlife account sees General UI                                   | Every new control behind a non-Wildlife mode; before and after screenshots must match                                            |
| Parallel workers collide on generated types or shared components     | Types regenerated once per wave; `PhotoMenu`, `App.tsx` and the settings screens split across waves 3 and 4                      |
| A huge folder tree, timeline or matched folder is slow               | Cached per library stamp, `FolderTree` paging, keyset jumps, sampled reads; 60,000-photo and 10,000-folder checks                |
| Old sync peers                                                       | General uploads only to protocol 3; `wildlifeSpecies` and trip `kind` optional                                                   |

## Owner decisions (settled 2026-12-24)

1. **Folder layout for General.** No single default. Ship presets (by year and date, by date, events and trips),
   make every layout editable with the pattern language, and offer "Match a folder I already have", which reads the
   user's folder, proposes its pattern with confidence and example paths, and saves it only when the user confirms.
   Existing files are never moved without confirmation; when no pattern fits, it says so and offers the presets.
   The owner's own library is the reference.
2. **Not-wildlife photos with Wildlife and General both on.** Sure ones become General photos at import, listed in
   the import summary with Move to Wildlife one click away; unsure ones stay in Review; photos already set aside get
   an "Add as General photos" button and are never moved on their own.
3. **The Library.** Extend the Gallery (Day and Month groups, a month scrubber, a Folders panel), shown only when a
   non-Wildlife mode is on, so Lifer stays exactly as it is. Beaver's All view will show every mode at once with the
   folder sidebar working there too, so the Folders panel and its API never assume one mode.

### Still open

4. **Where a General "event" lives.** Recommend a trip of kind `event` (migration 243), as this plan builds.
   - For: events and trips are one list in Albums, one filing rule, and match folders like "Christmas 2012" with no
     new table; the owner's library treats both the same way.
   - Against: Sports' accepted plan (its decision 1) has a separate `events` table it hoped General would reuse; two
     meanings of "event" then exist, kept apart by the rule that a Sports event sits inside a trip.
   - Alternative: build Sports' `events` table now and use it for General events too: one meaning, but a new synced
     table, its pages and MOD-2 waiting on Sports' schema.
