# MOD-6 implementation plan: Vehicles (Clutch) as a mode in Beaver

Status: plan, 2026-12-24. No code changed. Breaks down MOD-6 from [One archive app with modes](./modular-photo-apps.md)
("Phases", "What each mode adds", "How a photo moves between modes") on top of [MOD-1](./mod-1-implementation.md),
[MOD-2](./mod-2-implementation.md) and [MOD-3](./mod-3-implementation.md). The product design is
[Vehicles mode](./vehicles-mode.md) (VEH-1) and the evidence is the [market check](./vehicles-market-check.md). Task
prefix `MOD6-`. The main plan says MOD-6 starts only with the owner's go on the branch (open decision 1).

**Goal.** Beaver gets a Vehicles mode, branded Clutch, in slate blue. It covers cars, aircraft, boats and **trains**.
It can be turned on in Settings > Modes and at first run, and photos reach it from every import path, from "set aside
as not wildlife", and by Move to another mode. The Vehicles page groups photos by any axis (kind, make, model,
variant, year, event, any facet tag), two levels deep. Each photo carries a chip row of suggestions to confirm, and
files follow a vehicle folder layout set once, with make, model, registration, fleet number and car number levels.
Everything is suggest and confirm, and the archive reads no text off photos (vehicles plan decision 16).

**Where it comes from.** VEH-1 is built on branch `vehicles-mode` (8 commits from `c85b5157`, 52 files, +4,844).
MOD-1 to MOD-3 have since put most of its schema on main in a more general form, so this is a port, not a merge.
The branch and its worktree (`~/LiferWorktrees`) are read only: nothing in this plan checks them out, merges them or
runs anything in them. Workers read the code with `git show vehicles-mode:<path>`.

| Branch piece                                                                            | On main today                                                                     | MOD-6 does                                                         |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `240_vehicles.sql`: `captures_all.domain`, species CHECK, both views                    | `240_capture_domain.sql`, `244_capture_wildlife_species.sql` (four modes)         | Not ported. Only the vehicle tables move, renumbered to 260 to 262 |
| `users.vehicles_enabled`                                                                | `users.modes` (`241_user_modes.sql`), `PUT /settings/modes` (`modesRoutes.ts`)    | Dropped. Vehicles is on when `modes` has `vehicles`                |
| `users.vehicle_kinds`, `vehicle_preset`, `vehicle_subjects`, `capture_vehicle_subjects` | Nothing                                                                           | Ported with trains (MOD6-01)                                       |
| `vehicles/move.ts`, `/vehicles/move`, `useMoveToVehicles.ts`                            | `captures/moveMode.ts`, `POST /captures/move-mode` (any mode, Undo, files follow) | Dropped. The web move UI learns more than two modes (MOD6-10)      |
| `vehicleFolder()` in `uploads/common.ts` (`Vehicles/<year>/<date>` shortcut)            | Per-mode filing rules (`243_mode_filing_rules.sql`, `MODE_FILING_PRESETS`)        | Dropped. Real presets and vehicle tokens (MOD6-03)                 |
| `insertCapture` with `domain`, tags and the trash on `library_captures`                 | Done by MOD-1 and MOD-2                                                           | Nothing                                                            |
| `vehicles/catalog.ts`, `picture.ts`, `importing.ts`, `library.ts`, `routes.ts`          | Nothing                                                                           | Ported onto `importModeFor` and the mode seams (MOD6-02, -04, -06) |
| Web: `VehiclesPage.tsx`, `vehicles/*`, `VehiclesSettings.tsx`                           | Registry, switcher, Clutch tokens, the `vehicles` symbol (MOD-3)                  | Ported onto the registry and house viewer (MOD6-08, -09, -12)      |
| `tauri.vehicles-test.conf.json`, the `vehicles-test` Cargo feature, Rust changes        | The Beaver build (MOD3-03)                                                        | Dropped                                                            |

**How we know Lifer is unchanged.** The same bar as MOD-1 to MOD-3. Every existing test passes unedited, apart from
the one General-only startup list that MOD6-07 names. A Lifer build with a Wildlife account gives the same
screenshots and the same gallery, album, trip and stats SQL. The wildlife check's prompts
(`apps/api/src/species/wildlifeCheck.ts`) are not touched, so no photo is set aside differently in Lifer. No vehicle
code runs unless the account has `vehicles` in `modes`. The only new thing in a Lifer database is three empty-to-the-
user tables and about 350 catalog rows.

**Models.** Opus 5.5 builds and reviews schema, import routing, filing, the catalog matcher, the picture check and any
UI that decides what data loads. Sonnet 5.5 builds copy, docs and simple UI with an Opus review where noted.

## Open decisions

The owner will answer these later. The plan builds the recommendation, and each is cheap to change.

1. **Go on the branch.** The main plan says MOD-6 needs the owner's go. Recommend go: MOD-1 to MOD-3 removed the
   merge hazard, and nothing here touches Wildlife. Waves don't start until the owner says so.
2. **The mode's name in the app.** Recommend the switcher, Settings and first run say **Vehicles**, a plain word
   (UX rule W3), and **Clutch** is the brand name for the website, the icon set and any vehicles-only download
   (MOD-8). To change it, edit one string (`library.modes.vehicles`).
3. **Trains.** Recommend one `train` kind for locomotives, multiple units, high-speed trains, trams and metros. Its
   catalog is shaped like aircraft (builder > family, such as Siemens > Vectron or EMD > SD70) plus type roots
   (Steam locomotive, Tram). A train's own number is a `Fleet number|66001` facet, like an aircraft registration.
   The starter list is hand-made, and Wikidata comes with the VEH-3 catalog pack. To change it, edit one CHECK list
   and the seed rows.
4. **Motorbikes, trucks and buses.** Recommend no extra kinds for now. The `car` kind covers every road vehicle
   (labelled "Road vehicles"; the stored value stays `car`), and the kind prompts include a motorcycle, a truck and
   a bus. To change it, add one kind to the CHECK and the prompt table.
5. **Default folder layout.** Recommend `Vehicles/<year>/<date> <event or place>` (vehicles plan decision 3). Make
   and model, registration or fleet number, and event plus car number come as presets. A level whose value isn't
   confirmed yet makes no folder, and the file moves through the filing queue once it's confirmed, the same way a
   species change refiles a Wildlife photo. To change it, reorder the preset list.
6. **Confirmed make and model become keywords.** Recommend yes. Confirming a catalog entry writes the contract's
   `Make|` and `Model|` facet tags, so the XMP files, Lightroom, search, the server and a culling app all see it
   with no new sync table. A `Make|`/`Model|` tag the user types (or a file carries) links back to the catalog. To
   change it, edit one function (`vehicles/subjectTags.ts`).
7. **Events.** Recommend one Event axis. It reads the photo's `Event|` tag (from files or a culling app), or else
   the name of the event it's in (`trips.kind = 'event'`), so motorsport grouping works with either source.
8. **Finding vehicles already in the library.** Recommend that turning Vehicles on offers a background scan. It
   reads the stored picture vectors of General photos (no file reads), plus set-aside photos that the wildlife check
   called a car, bus, truck or boat. Matches are listed in Review to confirm as a batch, and nothing moves on its
   own (UX rule D5).

## Settled choices this plan builds in

- **Accent and symbol are already in.** Light `#4a6a8a` (link `#3d5873`) and dark `#4e6d8c` (link `#a9bfd6`) are
  in `apps/web/src/theme.css:171-180`. Their contrast pairs are in `apps/web/src/lib/contrast.test.ts:138`, the
  symbol is in `AppSidebar.tsx:110`, and the switcher slot and `Mod+Alt+Digit2` are fixed by `VIEW_ORDER`
  (`modes/registry.ts:48`). MOD-6 only checks they still render. It adds no colour.
- **Off means invisible.** Every `/vehicles/*` route answers 404 unless the account has `vehicles` on. The import
  vehicle check runs only for such an account, and the Vehicles page, Settings group and first-run step show only
  then. Turning Vehicles off deletes nothing.
- **The facet keys follow the agreed tag contract** ([Sports plan](./sports-mode.md#split-with-a-culling-app)):
  `Event`, `Team`, `Player` (a driver), `Car` (a race number), `Make`, `Model`, `Class`. Clutch's own keys are
  `Registration`, `Fleet number`, `Operator`, `Livery`, `Corner`, `Shot` and `Vessel name`. The branch's
  `Car number` and `Driver` become `Car` and `Player`. Both old spellings are still read from file keywords and
  mapped. The list lives once, in `packages/shared/src/vehicles.ts`.
- **One viewer.** Vehicle chips render in `LibraryPhotoViewer.tsx` for any photo whose `domain` is `vehicles`, in
  every view (UX rules C3, C11, C12). The branch's bare `Lightbox` on the Vehicles page is not ported.
- **Import order** (main plan, "How a photo moves between modes"): Wildlife matching first (if on), then the vehicle
  check (if on), then General (if on). With Vehicles as the only mode besides an off Wildlife, every photo is a
  vehicle photo, the same way General-only works today.
- **No OCR, no plate reading, no new model download.** The kind and make checks use the CLIP ViT-L/14 image vector
  that import already stores (`uploads/common.ts:184`) and text vectors embedded once and kept (the branch's
  `picture.ts`).
- **Culling-app tags and entry lists reuse Sports' work.** Facet tags with sources come from SPT2-05
  (`capture_tag_sources`, not on main yet). The roster and code-replacement parser comes from SPT2-03. MOD6-13 and
  MOD6-14 wait for them and nothing else does.
- **Sports is being built at the same time** and touches the same seams. Uncommitted work on main on 2026-12-24
  already adds a Sports-only rule at the top of `importModeFor`, a `sports` registry entry with new `NavItem`s,
  and widens `setAside.ts`'s `forcedMode` to any mode. Whatever of it has landed when a MOD-6 task starts is the
  base: keep Sports' rules ahead of the vehicle step, add `vehicles` beside `sports` (never replace it), and use
  `git add -p` on `modes.ts`, `registry.ts`, `AppSidebar.tsx`, `AppNav.tsx`, `setAside.ts` and `ReviewPage.tsx`.

## Standing rules for every task

- Commits: organised, themed commits on main, no branches or PRs, no AI attribution. Never `git add -A`, never
  stash, and use `git add -p` for any file another session may also touch. `apps/web/src/locales/en.json` and
  `apps/web/src/i18n/en.context.json` are shared by several web tasks, so always use `git add -p` for them.
- Never check out, merge, rebase or run anything in `vehicles-mode` or `~/LiferWorktrees`. Read it with `git show`.
  Before anyone removes that worktree (only with the owner's say, after MOD6-16), check it with `lsof +D`.
- Migrations and integration tests run with `DATABASE_URL` pointing at `lifer_test`, never `lifer` (and never the
  branch's `lifer_test_vehicles`).
- Any API server or Beaver dev build started outside vitest runs with `HOME` set to a scratch folder.
- Don't rebuild the desktop dev app while any worker is editing `apps/web` or `apps/api`.
- **Generated API types:** API tasks in one wave don't commit `schema.gen.ts` or `openapi.gen.json`. The wave's
  stabilise pass runs `npm run gen:api-types` once.
- **Privacy:** fixtures, screenshots, test names and docs use invented names and paths only (`/Volumes/Archive A`,
  "Silverstone Trackday 2026", "Harbour Ferries"), never the owner's real folders, family names or library paths.
  Never read or write `/Volumes/home/Starkey Master Picture Folder`. Licence plates appear nowhere, not even
  invented ones.
- No em dashes in code, comments, copy or docs. Short why-comments only. Less is more: one line per kind and per
  preset.
- UI tasks read `docs/plans/ux-rules.md`, name the rules they touch, use house components (`PhotoGrid`,
  `LibraryPhotoViewer`, `SegmentedControl`, `Select`, `Checkbox`, `Modal`, `SidePanel`, `EmptyState`,
  `SearchInput`, `SelectionBar`), extend them instead of styling locally, and finish with the screenshot HIG
  self-review. That review covers light and dark, 390, 1280 and 2560 px, and the extreme seed (60,000 vehicle photos,
  300 car numbers over 40 events, 200-character make, model and event names). It runs on a Beaver build with
  `{vehicles}`, one with `{wildlife,vehicles,general}` in All and in each mode, and a Lifer build (must match before).
- **Owner principles.** Long work (the library scan, a bulk confirm's refiles, Add as Vehicles) runs as a background
  job with progress where it lives, and never traps the user. Offline, nothing installed hides. Zero config: the
  catalog is in the migration, so turning Vehicles on downloads nothing.

## Migration numbers

| Number  | File                               | Task    |
| ------- | ---------------------------------- | ------- |
| 260     | `260_vehicles.sql`                 | MOD6-01 |
| 261     | `261_vehicle_starter_catalog.sql`  | MOD6-01 |
| 262     | `262_set_aside_batch_vehicles.sql` | MOD6-01 |
| 263     | `263_event_entry_lists.sql`        | MOD6-13 |
| 264-266 | Spare                              | -       |

Main's latest is `248_user_modes_stamp.sql`. MOD-4 and MOD-5 hold 249 to 259. The runner tracks migrations by file
name (`packages/data-pipeline/src/migrate.ts:42-90`), so a lower number that lands later still runs. None of
260-263 may depend on 249-259, and MOD-4 and MOD-5 must not touch `set_aside_import_batches.mode` or the vehicle
tables.

---

## Waves

Tasks in one wave edit disjoint files (apart from `en.json` and `en.context.json`, see above) and can run in
parallel. A wave starts when the one before it is committed and its stabilise pass (types regenerated, main green) is
done.

| Wave | Tasks                             | Workers          | Why this order                                                                     |
| ---- | --------------------------------- | ---------------- | ---------------------------------------------------------------------------------- |
| 1    | MOD6-01, then MOD6-02 and MOD6-03 | 3 Opus           | Schema and shared types, then the catalog matcher and folder tokens on top of them |
| 2    | MOD6-04 to MOD6-07                | 3 Opus, 1 Sonnet | Import routing, Add as Vehicles, the Vehicles API and vectors for every mode       |
| 3    | MOD6-08 to MOD6-11                | 2 Opus, 2 Sonnet | Chips and Identify, settings and first run, move to any mode, the library scan     |
| 4    | MOD6-12 to MOD6-14                | 2 Opus, 1 Sonnet | The Vehicles page switches the mode on; entry lists; culling-app tags              |
| 5    | MOD6-15                           | 1 Sonnet         | Docs                                                                               |
| 6    | MOD6-16                           | 1 Opus           | Verification over the whole of MOD-6                                               |

16 tasks. MOD6-02 and MOD6-03 start once MOD6-01's migrations and `packages/shared/src/vehicles.ts` are committed.
MOD6-13 also needs SPT2-03 and MOD6-14 needs SPT2-05. If those haven't landed when wave 4 starts, those two wait,
and the rest of MOD-6 ships without them.

---

## Wave 1: schema, catalog, folder tokens

### MOD6-01 Vehicle tables, the starter catalog with trains, and shared types (migrations 260 to 262)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `packages/data-pipeline/migrations/260_vehicles.sql`, `261_vehicle_starter_catalog.sql`,
  `262_set_aside_batch_vehicles.sql` (all new); `packages/data-pipeline/src/migration260.integration.test.ts` (new);
  `packages/shared/src/vehicles.ts` (new), `packages/shared/src/index.ts` (export), `packages/shared/src/settings.ts`
  (`vehicleKinds`, `vehiclePreset`).
- **What changes:**
  - **260:** these are taken from the branch's `240_vehicles.sql` without its `domain`, CHECK, view and
    `vehicles_enabled` statements (all on main already, or replaced by `users.modes`).
    - `users.vehicle_kinds text[] NOT NULL DEFAULT '{car,aircraft,boat,train}'`, checked against those four.
    - `users.vehicle_preset` with the branch's six presets plus `trainSpotter`.
    - `vehicle_subjects`: `kind` now includes `train`. The levels are unchanged: trains use `manufacturer`,
      `family` and `type` like aircraft and boats.
    - `capture_vehicle_subjects`: `source` adds `app` for a culling app's `Make|`/`Model|` tags (MOD6-14).
    - The partial index `captures_all_vehicles ON captures_all (user_id) WHERE domain = 'vehicles'`.
  - **261:** the branch's hand-made rows, unchanged: 26 car makes with 113 models, 20 aircraft makers with 57
    families and 33 variants, and 18 vessel types. The car kind's prompts cover road vehicles, but no new makes are
    added. Trains are new, hand-made from general knowledge with no external data copied:
    - about 10 type roots: Steam locomotive, Diesel locomotive, Electric locomotive, Multiple unit (`{DMU,EMU}`),
      High-speed train, Freight train, Tram (`{Streetcar}`), Metro (`{Subway,Underground}`), Monorail, Funicular;
    - about 12 builders with about 30 families, such as Siemens (Vectron, Desiro, Velaro), Alstom (TGV, Pendolino,
      Coradia), Stadler (FLIRT, KISS), EMD (SD70, `{SD70ACe,SD70MAC}`), GE (Evolution Series, `{ES44AC}`),
      Bombardier (TRAXX), Hitachi (`Class 800` family with `{IET}`), CAF, Kawasaki and the Shinkansen series (N700,
      E5), and British Rail classes as families with `Class 66`-style names and synonyms (`{66}` is not allowed
      alone, see MOD6-02).
  - **262:** `set_aside_import_batches.mode`'s CHECK from 245 is widened to `('general','vehicles')`. Null stays
    "Import anyway". The CHECK is dropped and re-added by name.
  - **Shared `vehicles.ts`:** `VEHICLE_KINDS`, `VehicleKind`, `VEHICLE_PRESETS`, `VehiclePreset`,
    `CONTRACT_FACETS` (the eight agreed keys) and `VEHICLE_FACETS` (Clutch's own seven). Also
    `LEGACY_FACETS = { "Car number": "Car", Driver: "Player" }`.
- **Test that proves no behaviour change:** migrate a seeded `lifer_test` from 248. The `captures` row hash is
  unchanged, `captures_all` and `users` hold the same rows, every user gets the four default kinds and `spotter`,
  and the catalog counts match the seed. CHECKs reject `kind = 'bike'` and `vehicle_kinds = '{bike}'`, a
  set-aside batch with `mode = 'vehicles'` inserts, and `'sports'` is still refused there. `npm run check:migrations`
  passes.

### MOD6-02 The catalog matcher and the picture check, with trains

- **Model:** Opus 5.5. **Review:** Opus 5.5 (model use, thresholds). **Size:** M.
- **Depends on:** MOD6-01.
- **Files:** `apps/api/src/vehicles/catalog.ts`, `apps/api/src/vehicles/picture.ts` (ported from the branch),
  `apps/api/src/vehicles/catalog.test.ts`, `apps/api/src/vehicles/picture.test.ts` (new).
- **What changes:**
  - `catalog.ts` as on the branch (`loadSubjects`, `lineage`, `fullName`, `normalize`, `matchSubjects`), with
    `VehicleKind` and the facet lists imported from `@lifer/shared`. The rules for a name alone stay: a name needs
    letters and digits, and a bare number such as `66` or `911` needs its make or builder beside it (or the word
    "Class" before it for trains). That stops a folder called "66" or a year from filing a photo as a train.
  - `facetTagsFromKeywords` reads hierarchical keywords under any key in `CONTRACT_FACETS` or `VEHICLE_FACETS`,
    maps the `LEGACY_FACETS` spellings, and keeps the branch's registration pattern for flat keywords. Fleet numbers
    are never read from flat keywords (too ambiguous); only `Fleet number|...` is.
  - `picture.ts`: the train prompts are added (a train, a locomotive, a steam locomotive, a tram, a high-speed
    train, a subway train). The car prompts gain a motorcycle, a truck and a bus (open decision 4). `OTHER_PROMPTS`,
    `VEHICLE_MIN`, `SUBJECT_MIN` and `MAKE_MIN` stay as the branch tuned them. `judgeKind` and
    `suggestFromPicture` take the user's kinds.
  - Nothing here reads settings or modes. The caller (MOD6-04) decides when to call.
- **Test:** the branch's `catalog.test.ts` passes after the renames. New cases:
  - "Class 66" in a folder matches the family, "66" alone doesn't, and "Siemens Vectron" matches the family;
  - `Driver|Ana Silva` reads as `Player|Ana Silva` and `Car number|46` as `Car|46`;
  - `judgeKind` on fixed synthetic vectors picks `train` over `car`, and a bird-in-flight vector is not a vehicle;
  - a kind left out of the user's kinds is never returned.

### MOD6-03 Vehicle folder levels and filing presets

- **Model:** Opus 5.5. **Review:** Opus 5.5 (file writes). **Size:** M.
- **Depends on:** MOD6-01.
- **Files:** `packages/shared/src/folderPattern.ts`, `packages/shared/src/folderLayout.ts` and their tests;
  `apps/api/src/lib/userFileSettings.ts`; `apps/api/src/uploads/managedFolders.ts`; `apps/api/src/vehicles/facts.ts`
  (new); `apps/web/src/pages/settings/PatternLevelEditor.tsx` (the token list per mode); tests.
- **What changes:**
  - **Tokens.** `PATTERN_TOKENS` gains `kind`, `make`, `model`, `registration`, `fleet number`, `car number` and
    `vessel name`. `PhotoFacts` gains `vehicle?: { kind, make, model, facets: Record<string, string> }`, and
    `tokenValue` reads them. `make`, `model` and `vessel name` join `FREE_TEXT`, so "Ferrari 488 GTB" under
    "Ferrari" isn't written twice. An empty token drops its level the way `renderFolderName` already drops
    `{place}`. A new `tokensAllowedFor(mode)` keeps the vehicle tokens to the vehicles mode.
    `userFileSettings.ts`'s level check uses it, so a General or Wildlife rule with `{make}` is refused at save.
  - **Presets.** `MODE_FILING_PRESETS.vehicles`, the first being the default (open decision 5):
    - `yearAndDate`: `["fixed:Vehicles", "name:{year}", "name:{date} {trip or place}"]`
    - `makeAndModel`: `["fixed:Vehicles", "name:{kind}", "name:{make}", "name:{model}"]`
    - `identity`: `["fixed:Vehicles", "name:{kind}", "name:{registration}{fleet number}{vessel name}"]`
    - `eventAndCar`: `["fixed:Vehicles", "name:{year}", "name:{event} {year}", "name:Car {car number}"]`, with
      the General event and trip branches pattern (`branches`) so photos outside an event still file by date.
  - **Facts.** `vehicles/facts.ts` has `vehicleFacts(captureIds)`. It reads, in one query, each capture's
    confirmed subject (its lineage gives kind, make and model) and its confirmed facet tags. `filingFolder` calls it
    for `subject.mode === "vehicles"` only when the rule uses a vehicle token, so General and Wildlife filing run
    exactly the same SQL as today. `filingFolderForCapture` and `refileCapture` pass the capture id through.
    `modeLayoutExample` gets a sample vehicle ("Aircraft / Airbus / A320neo", "G-EUPT", "Car 46").
  - **Editor.** `PatternLevelEditor` offers the vehicle tokens only when editing the vehicles mode's rule. The
    presets show through `WhereFilesGo.tsx` untouched, because it already lists any mode with presets (`:71`).
- **Test:**
  - Shared unit tests: `{make}` with no make drops the level, and a 200-character model name is cut at 80
    characters and stays a safe name on Windows.
  - `tokensAllowedFor("general")` has no vehicle tokens, and a PUT of a General rule with `{make}` answers 400.
  - Integration: a vehicles capture with a confirmed A320neo files under `Vehicles/Aircraft/Airbus/A320neo` with
    `makeAndModel`, and under `Vehicles/<year>/<date>` before it's confirmed.
  - General and Wildlife filing tests pass unedited, and a statement log shows no `vehicleFacts` query for them.

---

## Wave 2: import routing, Add as Vehicles, the Vehicles API, vectors for every mode

### MOD6-04 Every import path routes vehicles

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Depends on:** MOD6-02.
- **Files:** `apps/api/src/lib/modes.ts` (`importModeFor`), `apps/api/src/vehicles/importing.ts` (ported),
  `apps/api/src/library/reimport.ts`, `apps/api/src/uploads/photo.ts`, `apps/api/src/uploads/video.ts`,
  `apps/api/src/integrations/immich/sync.ts`, `apps/web/src/lib/importCommit.ts`;
  `apps/api/src/vehicles/import.integration.test.ts` (ported), `apps/api/src/lib/modes.test.ts`.
- **What changes:**
  - **The gap today.** `importModeFor` answers an `unsure` photo with General straight away whenever Wildlife is
    off. `reimport.ts:531`, `immich/sync.ts:357` and `photo.ts:275` call it that way before anything looks at the
    picture, so the vehicle check has nowhere to run. `importModeFor` therefore takes an optional
    `vehicle: { named: boolean; kind: VehicleKind | null }` and follows the settled order:
    1. Wildlife on and settled: Wildlife.
    2. Vehicles on and (`named` or `kind`): Vehicles.
    3. Vehicles on, Wildlife off and General off: Vehicles.
    4. Then today's General rule, else null.

    With Vehicles off, the answer is identical to today's for every input (table test).

  - **`vehicles/importing.ts`.** `vehicleLook(userId, absolutePath, keywords, vector?)` runs the cheap text read
    first (`readVehicleText`). It reads the picture only when the text names no model and the caller has a vector,
    or when Wildlife is off, in which case it gets the vector from `photoVector("clip", ...)`. That vector is cached
    by key, so the later commit-time vector in `uploads/common.ts` reuses it and nothing is decoded twice.
    `suggestForNewVehicle` writes the suggestions as on the branch, and `vehicleKindsFor` reads
    `users.vehicle_kinds` when `userModes` has `vehicles`. The branch's `AS_VEHICLE` fake species is not ported:
    `forcedMode = "vehicles"` already exists (`reimport.ts:457`).
  - **Call sites.**
    - `reimport.ts`: the early call passes a text-only look, and `lookAtUnnamedPhoto` adds the picture kind beside
      the wildlife check, from the same embedding.
    - `immich/sync.ts`: the same two places.
    - `photo.ts`: one look before `importModeFor`.
    - `video.ts`: text only, because there's no vector before the poster frame.

    After a vehicles capture commits, the file's `Facet|Value` keywords join its tags (`facetTagsFromKeywords`),
    and the suggestions are written.

  - **Web.** `importCommit.ts:39` sends `domain=general` for every photo without a species, which a
    Vehicles-and-Wildlife account refuses. It now sends the current view's mode when that's a mode other than
    Wildlife, and nothing in All, so the API decides.
- **Test:**
  - Existing import tests pass unedited in all three `LIFER_TEST_MODES` sets.
  - The branch's import integration test passes, ported to `modes`.
  - New cases:
    - `{wildlife,vehicles}`: a bird keyword goes to Wildlife, a `B738` folder to Vehicles, and a train picture
      vector to Vehicles.
    - `{vehicles,general}`: a car goes to Vehicles and a landscape to General.
    - `{vehicles}`: everything goes to Vehicles.
    - `{general}`: no `vehicle_subjects` query in the statement log.
    - An Immich left-out car comes in as a vehicle, and a video upload in the Vehicles view lands in Vehicles.

### MOD6-05 Add as Vehicles from the set-aside list and Review

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (background job, file moves). **Size:** S.
- **Depends on:** MOD6-01.
- **Files:** `apps/api/src/library/setAside.ts`, `apps/web/src/pages/settings/SetAsideReview.tsx`,
  `apps/web/src/pages/ReviewPage.tsx`, their tests.
- **What changes:**
  - The "Add as General photos" job (`setAside.ts:378-483`, `generalJob`, `runAddAsGeneral`) takes the batch's
    `mode`. `POST /library/set-aside/add-as-general` takes an optional `mode` (`general` default, or `vehicles`),
    checked against `userModes`. Resuming after a restart picks each batch's own mode.
  - An Immich set-aside item goes through `retryImmichAsset` with the mode, so it's no longer left out as it was on
    the branch.
  - The web offers "Add as General photos" and "Add as Vehicle photos" for each mode that's on, with
    `onAddGeneral` becoming `onAddToMode(mode)`, and the counts are ICU plurals.
- **UX rules:** W8, W13, F2, F4, A1.
- **Test:** a batch of 3 set-aside JPEGs and 1 Immich item becomes 4 vehicles captures, a restart resumes a
  vehicles batch as vehicles, `mode: "vehicles"` with Vehicles off answers 400, and the existing General tests
  pass unedited.

### MOD6-06 The Vehicles API: group, search, identify, settings, keywords

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Depends on:** MOD6-02, MOD6-03.
- **Files:** `apps/api/src/vehicles/routes.ts`, `apps/api/src/vehicles/library.ts` (ported),
  `apps/api/src/vehicles/subjectTags.ts` (new), `apps/api/src/apiRoutes.ts`, `apps/api/src/readOnlyGetRoutes.ts`,
  `apps/api/src/settings/routes.ts`, `apps/api/src/settings/responses.ts`; `apps/api/src/captures/tags.ts` (one hook
  call); `apps/api/src/vehicles/vehicles.integration.test.ts` (ported).
- **What changes:**
  - Routes from the branch: `GET /vehicles/groups`, `GET /vehicles/photos`, `GET /vehicles/catalog`,
    `POST /vehicles/catalog` (user entries at any level) and `POST /vehicles/photos/subject` (confirm, reject or
    remove, with Undo). Every route checks `userModes` for `vehicles` and answers 404 otherwise. Reads come from
    `capturesFor(["vehicles"])`. `/vehicles/move` is not ported, and the web uses `POST /captures/move-mode`.
  - **Axes.** The branch's `axisValues` with the contract keys. The `facet:Event` axis falls back to the photo's
    event name (open decision 7), and `kind` reads "Road vehicles", "Aircraft", "Boats" and "Trains" from copy
    keys in the web app, never in the API.
  - **Confirm writes keywords** (`subjectTags.ts`, open decision 6). Confirming a subject sets `Make|<root>` and
    `Model|<leaf full name>` on the capture through the same tag write path, so `syncCaptureXmpSidecarsLogged`
    puts them in the files. Removing or replacing it takes those tags off. Going the other way, `captures/tags.ts`
    calls `linkSubjectsFromTags` when a vehicles capture's tags gain `Make|` or `Model|`. That confirms the matching
    catalog entry (by name or synonym), or does nothing when none matches.
  - **Refiling.** After a confirm or a facet change on photos whose mode's rule uses a vehicle token, each capture
    is queued with `refileCapture` (`managedFolders.ts:719`). It runs in the background for more than
    `SYNC_MOVE_MAX` photos, like `moveMode.ts`.
  - **Settings.** `GET /settings` gains `vehicleKinds` and `vehiclePreset`. `PUT /settings/vehicles` comes from the
    branch. `PUT /settings/vehicles-enabled` is not ported.
  - **Extremes.** The branch groups in JavaScript over every vehicle row it reads per request. This is kept, with
    `// shortcut: groups in memory over every vehicle photo; move the grouping into SQL if 200,000 photos miss the
perf baseline.` The task adds that perf test.
- **Test:**
  - The branch's integration tests pass after the move, with routes 404 while Vehicles is off.
  - Confirming an A320neo puts `Make|Airbus` and `Model|Airbus A320neo` in the tags and the sidecar, and removing
    it takes them out.
  - A typed `Make|Porsche` links the Porsche entry, and a typed `Make|Unknownco` stays a plain tag.
  - Confirming 6,000 photos under `makeAndModel` returns at once and queues 6,000 refiles in the background.
  - `/vehicles/groups` over 60,000 seeded vehicle photos with 300 car numbers answers within the perf baseline.
  - A second account sees none of the first's user entries or photos.

### MOD6-07 Picture vectors are backfilled for every mode

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/species/embeddingBackfill.ts`, `apps/api/src/lib/wildlifeWork.ts`,
  `apps/api/src/startupJobs.ts`, `apps/api/src/startupGating.test.ts`.
- **What changes:** today the CLIP capture-vector backfill reads `captures` (Wildlife only,
  `embeddingBackfill.ts:35`) and starts only from `startWildlifeWork` (`wildlifeWork.ts:33`). A model change then
  leaves General and Vehicles photos without vectors, and both the vehicle check and MOD6-11's scan need them.
  - The CLIP part moves to its own `runPictureVectorBackfill()` over `library_captures`, started from
    `startupJobs.ts` for every install.
  - For an account with Wildlife on, the call happens at the same point in the same order as today. The
    Wildlife-only parts (the id-crop vectors, `:111` onwards) stay in `runEmbeddingBackfill` behind the gate.
- **Test:** the Wildlife call-order snapshot in `startupGating.test.ts` is unchanged. The General-only list gains
  `runPictureVectorBackfill`, the one edit to an existing test in MOD-6, called out in the commit message. A General
  capture with no vector gets one, and a Wildlife capture's id-crop vector is still made only with Wildlife on.

---

## Wave 3: chips and Identify, settings and first run, moves, the library scan

### MOD6-08 The chip row and Identify, in the shared viewer

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/web/src/pages/vehicles/VehicleChips.tsx`, `apps/web/src/pages/vehicles/IdentifyVehicleDialog.tsx`,
  `apps/web/src/pages/vehicles/axes.ts` (ported); `apps/web/src/components/LibraryPhotoViewer.tsx`;
  `apps/web/src/lib/keymap.ts`; `en.json`, `en.context.json`; tests (`VehicleChips.test.tsx` new).
- **What changes:**
  - The chips from the branch, in a fixed order per kind (the vehicles plan's attribute table, with trains as type,
    builder and family, operator, livery and fleet number). A suggestion shows its source as an icon with the reading
    in words ("From keywords: G-EUPT"). Low confidence stops at the level it's sure of ("737?").
  - `LibraryPhotoViewer` renders the row for any slide whose `domain` is `vehicles`, in every view.
  - The Identify dialog is the shared `Modal` (`md`). It has a catalog search, user entries at any level, facet
    details, and Apply to the selection, the burst or the event.
  - **Keys** (shared keymap rule): accept the chips above the confidence bar with the same key that accepts a
    species suggestion, and step through chips with the same keys. No new chord, so Preen's drift check stays green.
  - Labels are i18n keys, and `axes.ts` reads the facet lists from `@lifer/shared`.
- **UX rules:** C1, C3, C11, C12, M4, M9, M10, M11, K1, D3, D5, F1, F3, F7, S7, S8, W8, Y2.
- **Test:** unit tests for chip order per kind, and Accept all leaving a confirmed chip as it is. In Playwright,
  open a vehicle photo from the Library in All and confirm its make with the key, then Undo. A 200-character model
  name wraps.

### MOD6-09 Settings > Vehicles, Settings > Modes and first run

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it decides what loads). **Size:** S.
- **Files:** `packages/shared/src/modes.ts` (`BUILT_MODES`); `apps/api/src/settings/modesRoutes.ts` (reads it);
  `apps/web/src/pages/settings/VehiclesSettings.tsx` (ported), `apps/web/src/pages/settings/groups.ts`,
  `apps/web/src/pages/settings/ModesSettings.tsx`, `apps/web/src/pages/onboarding/ModesStep.tsx`,
  `apps/web/src/pages/onboarding/FilingStep.tsx`, `apps/web/src/pages/OnboardingPage.tsx` (the vehicles step);
  `en.json`; tests.
- **What changes:**
  - **One list.** The modes a build has pages for are written in four places today: `BUILT_MODES`
    (`modesRoutes.ts:16`), `FIRST_RUN_MODES` (`ModesStep.tsx:10`), `ROWS` (`ModesSettings.tsx:18`), and the
    `NAME`/`LINE` maps in `FilingStep.tsx:10` and `ModesStep.tsx:12`. They become one shared
    `BUILT_MODES = ["wildlife", "general"]` plus a label map keyed by mode. This task does **not** add `vehicles`:
    MOD6-12 does that in the same commit as the page, so no one can turn on a mode with no page.
  - **Settings > Vehicles.** A group that shows when `modes` has `vehicles`, with kinds as `Checkbox` rows (at least
    one stays ticked) and the shooter preset as a `Select` with one line each. It's ported from the branch, and its
    `vehicles_enabled` switch is gone.
  - **First run.** With Vehicles ticked, one step asks the kinds and the preset (main plan, "First run", step 3).
    It can be skipped with the defaults and has Back. The filing step shows the vehicles preset.
  - Copy: Settings > Modes line "Cars, aircraft, boats and trains". Kinds "Road vehicles", "Aircraft", "Boats",
    "Trains". Presets "Spotter", "Motorsport", "Car shows", "Plane spotting", "Ship spotting", "Train spotting",
    "Video".
- **UX rules:** C1, L3, N5, A1, A5, D1, W3, W5, W6, F2.
- **Test:** with `BUILT_MODES` unchanged, every Settings > Modes and first-run test passes unedited. A test that
  fakes `vehicles` in `BUILT_MODES` gets the Vehicles row, the first-run step and its Back. The kinds can't all be
  unticked.

### MOD6-10 Move to any mode that's on

- **Model:** Sonnet 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/web/src/components/PhotoMenu.tsx`, `apps/web/src/hooks/useMoveMode.tsx`,
  `apps/web/src/hooks/usePhotoEdits.tsx`, `apps/web/src/pages/gallery/useGalleryEdits.ts`,
  `apps/web/src/pages/gallery/GallerySelection.tsx`, `apps/web/src/components/PhotoImportRows.tsx`,
  `apps/web/src/pages/TripDetailPage.tsx`; `en.json`; tests.
- **What changes:** the web move UI assumes exactly Wildlife and General:
  - `PhotoMenu.tsx:116` works out the target from `speciesId`;
  - `GallerySelection.tsx:95` checks `bothModes`;
  - `useMoveMode.tsx:12` types the target as `"wildlife" | "general"`;
  - `usePhotoEdits.tsx:184`, `useGalleryEdits.ts:500` and `PhotoImportRows.tsx:2066` do the same.

  They now read the photo's `domain` (already in the gallery payload, `gallery/responses.ts:53`) and offer
  "Move to <mode>" for every other mode that's on. That's one item with two modes on, and a submenu with three or
  more. Undo is as today, and moving into Wildlife still asks for the species. The trip/event `SegmentedControl` on
  `TripDetailPage.tsx:515` shows when any mode other than Wildlife is on, not only General.

- **UX rules:** C2, C13, M7, M12, W8, F3, F7, A1.
- **Test:** with `{wildlife,general}` the menus are exactly as today (snapshot unchanged). With three modes on, a
  General photo offers Wildlife and Vehicles, and a mixed selection moves in one step with one Undo.

### MOD6-11 Find vehicle photos already in the library

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Depends on:** MOD6-02, MOD6-07.
- **Files:** `apps/api/src/vehicles/findInLibrary.ts`, `apps/api/src/vehicles/findRoutes.ts` (both new),
  `apps/api/src/apiRoutes.ts`; `apps/web/src/pages/review/VehicleCandidates.tsx` (new),
  `apps/web/src/pages/ReviewPage.tsx`; `en.json`; tests.
- **What changes (open decision 8):** a `createJob` background scan, started from Review or from the Vehicles
  page's empty state (MOD6-12), that changes nothing on its own.
  - It runs `judgeKind` over the stored vectors of the account's General captures (`capture_embeddings`, no file
    reads), in pages of 2,000, and lists set-aside rows whose `looks_like` is a car, a bus, a truck or a boat.
  - Results show as a Review section, "Possibly vehicles", as a `PhotoGrid` with everything ticked and Deselect
    all. **Move N photos to Vehicles** uses `POST /captures/move-mode`, and set-aside rows use MOD6-05's Add as
    Vehicles.
  - The scan can be cancelled, a second start answers 409, and an offline install scans the same.
- **UX rules:** D4, D5, F2, F4, S6, S11, W13, P3.
- **Test:** 5,000 General captures with synthetic vectors (300 car-like) list those 300 and none of the rest. Cancel
  stops within one page. Nothing changes until Move is pressed.

---

## Wave 4: the page switches the mode on, entry lists, culling-app tags

### MOD6-12 The Vehicles page, the registry entry and turning the mode on

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Depends on:** MOD6-06, MOD6-08, MOD6-09, MOD6-11.
- **Files:** `apps/web/src/pages/VehiclesPage.tsx` (ported), `apps/web/src/modes/registry.ts`,
  `apps/web/src/components/AppSidebar.tsx`, `apps/web/src/components/AppNav.tsx`, `apps/web/src/App.tsx`,
  `packages/shared/src/modes.ts` (`BUILT_MODES` gains `vehicles`); `en.json`; `VehiclesPage.test.tsx` (ported),
  `e2e/` (a `beaver-vehicles` spec).
- **What changes:**
  - **Registry.** `VIEWS.vehicles = { symbol: "vehicles", label: "library.modes.vehicles", home: "/vehicles",
items: ["vehicles", "library", "map", "albums", "stats"], owns: ["/vehicles"] }`. `NavItem` gains `vehicles`,
    which `AppSidebar` and `AppNav` render with the `vehicles` symbol. `/vehicles` is a lazy route.
  - **The page.** Ported from the branch onto house parts: `PageHeader`, two `Select`s for Group by and then by,
    `SearchInput`, a group list with counts that's virtualised with a filter (S11), `PhotoGrid` in pages of 500,
    `LibraryPhotoViewer` with MOD6-08's chips, the selection bar's Identify and Move to, and `EmptyState`. With no
    vehicle photos the empty state offers MOD6-11's scan, and with photos but no data on the chosen axis it says
    so.
  - The grouping starts from the preset (`PRESET_AXES`, with `trainSpotter: ["model", "facet:Fleet number"]` and
    motorsport using `facet:Car`). After that, the last choice is remembered across relaunch (N3) and is carried in
    the address, so Back restores it (N1).
  - **Turning it on.** `BUILT_MODES` gains `vehicles` in this same commit. That lets `PUT /settings/modes` accept
    it and makes the Modes row and first-run card appear.
- **UX rules:** C1, C3, C4, C8, C11, N1, N3, N5, N6, P1, P3, P4, P5, S6, S7, S8, S11, L1, L7, Q1, Q2, Q3, T2, A2.
- **Test:**
  - Playwright on Beaver `{vehicles,general}`:
    - turn Vehicles on in Settings > Modes;
    - the switcher shows it in slate blue in both themes;
    - group by make then model;
    - search "Porsche 911";
    - open a photo and confirm it;
    - Back restores the grouping and the scroll.
  - Turning Vehicles off lands in All and hides the page, and `/vehicles` then switches nothing on.
  - The extreme seed scrolls within the perf baseline.
  - The Lifer build's sidebar is unchanged.
  - HIG screenshots of every state.

### MOD6-13 Entry lists and typed codes for events

- **Model:** Opus 5.5. **Review:** Opus 5.5 (file parsing at a trust boundary). **Size:** M.
- **Depends on:** MOD6-08, and SPT2-03's roster and code-replacement parser
  ([Sports plan](./sports-mode.md#spt2-03-roster-import-and-export)).
- **Files:** `packages/data-pipeline/migrations/263_event_entry_lists.sql` and its integration test;
  `apps/api/src/vehicles/entryLists.ts`, `apps/api/src/vehicles/entryListRoutes.ts` (new),
  `apps/api/src/apiRoutes.ts`; `apps/web/src/pages/vehicles/IdentifyVehicleDialog.tsx`,
  `apps/web/src/pages/TripDetailPage.tsx` (an Entry list action on events); `en.json`; tests.
- **What changes:**
  - **263:** `event_entries` has these columns:
    - `trip_id uuid NOT NULL REFERENCES trips ON DELETE CASCADE`;
    - `number text NOT NULL CHECK (char_length(number) BETWEEN 1 AND 12)`;
    - `player`, `team`, `car` and `class` as `text NULL`, each at most 200 characters;
    - `PRIMARY KEY (trip_id, number)`.
  - **Import and export.** On an event, import the Photo Mechanic code replacement file or the
    `number,name,team,season` CSV through SPT2-03's parser, with a preview before saving. Export it in either
    format. If SPT2-03 hasn't landed, this task waits. It never writes a second parser.
  - **Typed codes.** In Identify and the chip row's detail field, `=46=` (or a bare `46` in the Car field) expands
    from the photo's event list to `Car|46`, `Player|<driver>`, `Team|<team>` and `Class|<class>`. When the list's
    `car` column names a catalog model, it also suggests that model. Applying it to a burst or an event spreads only
    to frames with no other value for `Car`.
- **UX rules:** M6, M10, D7, F1, F3, S1, S7, W8, W13.
- **Test:**
  - 263 migrates from 262, and deleting an event deletes its list.
  - Fixtures with tabs, a BOM, quoted commas, duplicate numbers and 300 lines.
  - Export then import round-trips byte for byte.
  - `=46=` on a 40-frame burst tags only the frames with no other `Car` value.
  - A second account can't read another's list.

### MOD6-14 A culling app's tags as chips

- **Model:** Sonnet 5.5. **Review:** Opus 5.5. **Size:** S.
- **Depends on:** MOD6-08, and SPT2-05's `capture_tag_sources` and `apps/api/src/captures/tagSources.ts`
  ([Sports plan](./sports-mode.md#spt2-05-facet-tags-in-the-public-import-api)).
- **Files:** `apps/api/src/vehicles/routes.ts` (the photos answer carries a photo's suggested source rows),
  `apps/api/src/vehicles/subjectTags.ts` (an incoming confirmed `Make|`/`Model|` links with `source = 'app'`),
  `apps/web/src/pages/vehicles/VehicleChips.tsx`; tests.
- **What changes:** a culling app's suggested tags for a vehicle photo show as chips with an "another app" source.
  Accepting one is a user edit (SPT2-05's "the user wins"), and rejecting one turns it `rejected`, so a re-send
  doesn't bring it back. A confirmed `Make|` or `Model|` from an app links to the catalog the same way a typed one
  does. Nothing in the copy or code names a culling app.
- **UX rules:** D5, F3, F7, W3.
- **Test:** a suggested `Car|46` from a paired key shows as a chip. Accepting it moves it into tags and the sidecar.
  Rejecting it and re-sending keeps it gone, and a second source's suggestion is untouched.

---

## Wave 5: docs

### MOD6-15 Docs

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** a user guide page for the Vehicles mode (Beaver only: kinds, presets, Group by, chips and keys, entry
  lists, folder layouts, Move to, Possibly vehicles); `docs/docs/contributing/data-model.md` (the vehicle tables,
  `event_entries`, facet keys); `database-migrations.md` (260 to 263); `docs/plans/vehicles-mode.md` (VEH-1 marked
  done in Beaver, trains added to the scope and kinds, the branch marked superseded);
  `docs/plans/modular-photo-apps.md` (MOD-6 marked done); `docs/plans/sports-mode.md` (one line: Vehicles reuses
  SPT2-03 and SPT2-05).
- **Test:** `npm run check:em-dashes`, prettier, and links resolve.

---

## Wave 6: verification

### MOD6-16 Prove Lifer is unchanged and Clutch works end to end

- **Model:** Opus 5.5. **Size:** S. Runs after every other task is committed and no worker is editing.

1. **Full suites** in all three existing mode sets plus a fourth, `wildlife,vehicles,general`:
   - `npm test`, `npm run test:integration` on `lifer_test`;
   - `check:migrations`, `check:api-types`, lint, `check:ux-code`, `check:copy`, the em dash scan;
   - `test:e2e:main`, `test:e2e:extreme` with the perf baseline, the Beaver first-run and `beaver-vehicles`
     projects;
   - `cargo test` for both builds.

   The fourth set joins `LIFER_TEST_MODES` in `.github/workflows/ci.yml` (test jobs only).

2. **Screenshots before and after** with the screens harness, with `HOME` in the scratchpad. "Before" comes from a
   worktree at the commit before MOD6-01, in `~/LiferWorktrees/mod6-before`, never the `vehicles-mode` worktree,
   and is removed afterwards. Every image of a Lifer build with a Wildlife account must match
   (`magick compare -metric AE -fuzz 2%`). Then review Beaver `{vehicles}` and `{wildlife,vehicles,general}` in All,
   Wildlife, Vehicles and General against the rules named above, with Clutch's accent checked in light and dark.
3. **SQL unchanged for Lifer and General:** log the import, gallery, album, trip, stats and filing statements before
   and after for a Wildlife account and a General-only account, and diff them. The only allowed difference is the
   General-only picture-vector backfill (MOD6-07).
4. **Import end to end** on a Beaver `{wildlife,vehicles,general}` dev build, offline after install. A card of 500
   mixed invented files (birds, a "Silverstone Trackday 2026" folder, `B738` keywords, a tram, landscapes, RAW and
   JPEG pairs, two videos) lands in the right modes. RAWs pair with their vehicle JPEGs, files follow
   `yearAndDate`, and switching to `makeAndModel` then Reorganize refiles them through the queue with nothing lost
   (size and hash checked).
5. **Sync:** the Beaver desktop pushes vehicle photos to a fresh server, and their `Make|`/`Model|` tags arrive. A
   Lifer desktop on the same account sees none of them.
6. Hand the owner the list of what MOD-6 replaced on the `vehicles-mode` branch. Ask before anyone deletes the
   branch, its worktree or `lifer_test_vehicles`, and check the worktree with `lsof +D` first.

---

## What MOD-6 leaves for later

| Item                                                                                             | Where                           |
| ------------------------------------------------------------------------------------------------ | ------------------------------- |
| Registration lookups (FAA first), individuals and "seen before", operator and livery suggestions | VEH-2                           |
| Matching on the user's own confirmed vehicle photos, shot-type suggestions, video keyframes      | VEH-2                           |
| Progress on complete lists, the Wikidata and OurAirports catalog pack, Stats by make and airport | VEH-3                           |
| Syncing `capture_vehicle_subjects`, user catalog entries, entry lists and vehicle settings       | VEH-4 (the tags already sync)   |
| Phone browse by axis                                                                             | MOD-7, VEH-4                    |
| Reading Lightroom keywords back into vehicle facets                                              | [LRM](./lightroom-all-modes.md) |
| File-name template tokens for make and model                                                     | Not planned until asked         |
| A vehicles-only branded download (Clutch)                                                        | MOD-8                           |

## Risks

| Risk                                                                      | Guard                                                                                                      |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Wildlife or General imports change by accident                            | `importModeFor` table test with Vehicles off, statement-log diff, the existing import tests unedited       |
| A bird in flight or a gull over a harbour is filed as a vehicle           | `OTHER_PROMPTS` and `VEHICLE_MIN` kept, Wildlife matching runs first, the bird-vector test, Move with Undo |
| A folder named "66" or a year files photos as trains                      | A bare number needs its builder or "Class" beside it (MOD6-02 tests)                                       |
| A bulk confirm under a make/model layout moves thousands of files at once | Refiles go through the filing queue in the background, with copy, verify, record, remove                   |
| The Vehicles page is slow with 200,000 photos                             | Perf test at 60,000, the shortcut comment, and SQL grouping as the named upgrade                           |
| Facet keys drift from the culling app's contract                          | One shared list, the legacy spellings mapped, SPT2-05's contract test                                      |
| A mode can be switched on before its page exists                          | `BUILT_MODES` gains `vehicles` only in MOD6-12's commit                                                    |
| Migrations land out of number order with MOD-4 and MOD-5                  | 260 to 263 depend only on 248 and earlier, and touch no table MOD-4 or MOD-5 changes                       |
| The branch or its worktree gets changed or removed by accident            | Read only through `git show`, `lsof +D` and the owner's say before removal                                 |
