# MOD-7 implementation plan: the phone follows the desktop's modes

Status: plan, 2026-12-24. No code changed. Breaks down MOD-7 from [One archive app with modes](./modular-photo-apps.md)
("Where wildlife is assumed today", "Icons that are wildlife-specific today", "Phases", decision 12), on top of
[MOD-1](./mod-1-implementation.md), [MOD-2](./mod-2-implementation.md) and [MOD-3](./mod-3-implementation.md). Builds on
the phone's own plans: [mobile UX plan](./mobile-ux-plan.md) ("Information architecture") and the mobile rules in
[UX rules](./ux-rules.md) section 16 (MR1 to MR15). Task prefix `MOD7-`.

**Goal.** The Expo app in `apps/mobile` shows what the paired desktop (Lifer or Beaver) or server has switched on. Its
tabs follow the account's modes: Identify, Collection and everything species-shaped only with Wildlife on; a
**Library** tab whenever any other mode is on, browsing every photo by date (today's Gallery timeline) and by place
(a new Places list). Photos in a mode that's off are invisible on the phone too, exactly as on the desktop. A phone on
its own (standalone, packs) stays Wildlife.

**What MOD-7 doesn't do.** Vehicles' phone browse by axis (VEH-4, MOD-6), Sports pages, a mode switcher on the phone,
phone backup or uploads of non-wildlife photos, a map on the phone, General stats on the phone (open decision 4), a
second phone app or bundle id (main plan decision 12).

**How we know Lifer is unchanged.** A phone paired to Lifer (account modes `{wildlife}`) or on its own sees the same four
tabs in the same order with the same names, the same Gallery, Collection and Identify, the same SQL results for every
existing query, and no new downloads or reads: the one-time catch-up pass for photos outside Wildlife lists zero rows
for a Wildlife-only account. Every existing `apps/mobile` test passes unedited (the local `captures` name keeps working
for reads and plain inserts, see MOD7-01).

**Models.** Opus 5.5 builds and reviews the phone's local schema, sync, what loads and the API. Sonnet 5.5 builds
mockups, copy and simple UI, with an Opus review wherever the UI decides what data loads (MOD7-07, MOD7-08).

## What already exists (checked 2026-12-24)

- **`GET /sync/modes` takes the companion scope:** `apps/api/src/sync/routes.ts:187-191`
  (`requireScope("sync", ["companion"])`), returning `{ modes, changedAt }` from `readModes`
  (`apps/api/src/sync/modes.ts:19-32`). Commit `5e700453`.
- **The desktop listener forwards it:** `rule("GET", "/api/sync/modes", 0)` at
  `apps/desktop/src-tauri/src/companion_listener.rs:215`. Commit `fdf94886`. The listener keeps the query string
  (`companion_listener.rs:264-268`), so `/sync/changes?protocol=4&outsideWildlife=true` reaches the API as sent.
- So the API half of the brief is done. MOD-7 adds one API fix (MOD7-03) and the phone side.

## Blockers in today's code (each has a task)

1. **The phone only ever receives Wildlife photos.** It pulls `/sync/changes` with no `protocol`
   (`apps/mobile/src/sync/engine.ts:374`, `pullFeed` at `:210-238`), so the API treats it as protocol 2 and drops every
   photo outside Wildlife (`apps/api/src/sync/routes.ts:161`, `peerTakes` in `apps/api/src/sync/changes.ts:241-243`).
   Its cursor has already moved past those rows, so turning the protocol on needs a catch-up pass. MOD7-02.
2. **The phone's local table can't hold a photo without a species:** `scientific_name TEXT NOT NULL`
   (`apps/mobile/src/store/migrations.ts:35`), and `applyCaptureChanges` inserts a species row for every capture
   (`apps/mobile/src/store/library.ts:53`). MOD7-01.
3. **The word "mode" is taken on the phone:** `Mode` means paired or standalone (`apps/mobile/src/app/AppContext.tsx:55`,
   `loadMode`/`saveMode` in `apps/mobile/src/store/settings.ts:84-85`). The new concept is called **photo modes**
   (`photoModes`, `modes_on`) everywhere in `apps/mobile`, never `mode`.
4. **Album covers on the phone are Wildlife-only:** `/companion/v1/albums/smart` picks covers from `captures`
   (`apps/api/src/companion/phoneLibrary.ts:109`, `:112`), so a General album has no cover on the phone. MOD7-03.
5. **Beaver hides pairing without Wildlife:** `{(appBuild() !== "beaver" || wildlife) && <PhonesSettings />}`
   (`apps/web/src/pages/settings/IntegrationsSettings.tsx:45`), MOD-3's stopgap until MOD-7. MOD7-05.
6. **Tabs are a fixed list:** `TABS` (`apps/mobile/src/navigation/tabs.ts:6-11`), `TabName`
   (`apps/mobile/src/navigation/types.ts:4`), `STACKS` (`apps/mobile/src/navigation/TabNavigator.tsx:58-70`), and a
   test that pins the four (`tabs.test.ts:7`). MOD7-06.
7. **Offline identification downloads whenever it's on** (`apps/mobile/src/identify/offlineId.ts:146`, `:160`), started
   after every sync (`AppContext.tsx:238`): a General-only phone would fetch a 300 MB model it can't use. MOD7-06.

## Open decisions

The owner will answer later. The plan builds the recommendation, each cheap to change.

1. **Tabs with Wildlife and another mode both on.** Recommend **Collection, Library, Albums, Identify**: Library
   (every mode that's on) takes Gallery's place, so there's one photo tab and still four tabs. General alone is
   **Library, Albums**. Wildlife alone is today's four. No mode switcher on the phone: the phone follows the desktop's
   choice of modes, and the desktop's All view is what Library shows. Cheap to change: the sets are one table in
   `tabsFor()` (MOD7-06).
2. **How place browsing looks.** Recommend a native segmented control **Dates | Places** under Library's large title,
   the same pattern as Albums' **Albums | Trips** (`AlbumsScreen.tsx:115-121`). Places is a list of place names (the
   hub's place label, already sent and already privacy-filtered by `changesForDevice`) with a cover and a count. Not
   recommended: a Map tab. The phone has no map library, tiles would break offline first, and the desktop's Map is
   already there. Cheap to change: Places is its own screen component either way.
3. **The phone's name and words for the desktop.** Recommend the phone stays **Lifer** (main plan decision 12), and the
   few strings that mean the desktop app read "your computer" instead of naming Lifer, from one key, so a Beaver
   owner pairing the phone never reads "Connect to Lifer". Cheap to change: one i18n key (MOD7-10).
4. **Stats on the phone with Wildlife off.** Recommend hiding the Stats row in the account sheet when Wildlife is off:
   the phone's Stats is species-first (`apps/mobile/src/screens/StatsScreen.tsx:18`), and a page of zeros is a
   disappointing feature. Photos by year and camera can come later from the same local store. Cheap to change: one
   condition in `YourLiferSheet.tsx` (MOD7-09).

## Settled choices this plan builds in

- **Where the phone's modes come from.** Paired: `GET /sync/modes` on every sync run, stored in a local `modes_on`
  table. A hub that answers 404 or 403 (older than protocol 4, or an older desktop listener) means Wildlife, as today.
  Unreachable means keep what's stored (offline first: unknown is not none). Standalone: always Wildlife. Going from
  paired to standalone resets `modes_on` to Wildlife.
- **The protocol the phone reads at.** The phone sends `protocol=4` on `/sync/changes` only once `/sync/modes`
  answered in this run (a hub that can answer modes speaks 4). Otherwise it sends nothing, as today, because an older
  hub's query schema refuses unknown parameters. It stores the protocol its captures cursor was earned under
  (`cursor.captures.protocol` in `meta`); when a cursor earned below 3 meets a hub at 4, the phone runs the desktop's
  catch-up once (`apps/api/src/sync/mirror.ts:535-545`): one pass from the start with `outsideWildlife=true`, then the
  normal pull. For a Wildlife-only account that pass is one empty page.
- **The local store mirrors the desktop's views.** `captures_all` is the table; `captures` becomes a view of its
  Wildlife rows (every existing query, unchanged, reads exactly today's rows); `library_captures` is a view of rows
  whose mode is in `modes_on`. Library, Places, Albums, Trips, the viewer, photo info and search read
  `library_captures`; species pages, Collection, Regions, Stats and Identify keep `captures`. This is the MOD-1
  pattern (`capturesFor` in `apps/api/src/lib/modes.ts:44-51`), so Lifer's results can't change.
- **Turning a mode off on the desktop deletes nothing on the phone.** Its photos stay in `captures_all`, hidden by the
  view, and come back when it's on again. Offline identification files already downloaded stay until the person
  removes them (MOD7-09 shows the Remove row with Wildlife off).
- **No new downloads for General.** Offline identification and region checklists only run with Wildlife on. Smart
  search (the CLIP text encoder and photo vectors) is core and keeps running in every mode; its vectors already come
  from `captures_all` on the hub (`apps/api/src/companion/searchModel.ts:222`).
- **Tab changes while open.** When the modes change under an open app, the tab bar rebuilds; if the shown tab is gone
  the app opens the first tab of the new set (navigation always wins), and N3's "reopen on the last tab" falls back to
  the first tab the same way. No dialog, no toast.
- **Icons, one meaning each** (`apps/mobile/src/ui/Icon.tsx:5`). Library: `photo.on.rectangle.angled` /
  `photo_library` (Gallery's, since Library replaces Gallery and the two never show together). Places:
  `mappin.and.ellipse` / `place`. Names checked against current SF Symbols and Material Symbols in MOD7-04.
- **Names follow the desktop.** Library, Albums, Trips, Collection and Identify are the desktop's words
  (`apps/web/src/locales/en.json` `nav.library` and siblings). Places is the desktop's word for named places
  (Settings > Places, `ManagePlacesPage.tsx`).

## Standing rules for every task

- Commits: organised, themed commits on main, no branches or PRs, no AI attribution. Never `git add -A`, never stash;
  `git add -p` for any file another session may also touch. `apps/mobile/src/locales/en.json` is the one file several
  phone tasks add keys to: always `git add -p` it.
- API integration tests run with `DATABASE_URL` pointing at `lifer_test`, never `lifer`. Any API server started outside
  vitest runs with `HOME` set to a scratch folder.
- Phone tests run with `npm test -w mobile` against the in-memory store (`apps/mobile/src/store/testDb.ts`) and the
  fake hub (`apps/mobile/src/dev/fakeHub.ts`). No test talks to the owner's real desktop, library or app data.
- No rebuild of the desktop dev app while any worker is editing `apps/web` or `apps/api`.
- **Privacy:** fixtures, screenshots and mockups use invented names and places ("Harbour Point", "Family Trips"),
  never the owner's real folders, family or places.
- No em dashes in code, comments, copy or docs. Short why-comments only. Less is more copy: one line where one line
  does.
- UI tasks read `docs/plans/ux-rules.md` (sections 1 to 16), name the rules they touch, use the phone's house
  components in `apps/mobile/src/ui` (`Segmented`, `ListRow`, `CoverCard`, `EmptyState`, `PageTitle`, `Chip`) and
  extend them instead of styling locally (MR15), and finish with the screenshot HIG self-review: iOS and Android, light,
  dark and sunlight, largest Dynamic Type, for three mode sets (`{wildlife}`, which must match before,
  `{general}`, `{wildlife,general}`), with the extreme fixture (60,000 photos, 3,000 places, 200-character place and
  album names).

## Migration numbers

None. MOD-7 needs no server migration; 267 to 269 stay reserved for MOD-7 follow-ups. The phone's own SQLite schema
grows by one append-only entry in `apps/mobile/src/store/migrations.ts` (MOD7-01), which is versioned by
`PRAGMA user_version`, not by the server's numbers.

---

## Waves

Tasks in one wave edit disjoint files (apart from `apps/mobile/src/locales/en.json`) and can run in parallel. A wave
starts when the one before it is committed and main is green.

| Wave | Tasks                                                     | Workers          | Why this order                                                               |
| ---- | --------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------- |
| 1    | MOD7-01 then MOD7-02 (one worker), MOD7-03, MOD7-04, MOD7-05 | 2 Opus, 2 Sonnet | Local schema and sync, the API cover fix, mockups, Beaver's pairing gate     |
| 2    | MOD7-06, MOD7-07                                          | 1 Opus, 1 Sonnet | Tabs and what loads need the photo modes; queries need the views             |
| 3    | MOD7-08, MOD7-09, MOD7-10                                 | 3 Sonnet         | Screens, after the owner has seen MOD7-04's mockups and waves 1 and 2 landed |
| 4    | MOD7-11                                                   | 1 Opus           | Verification pass over the whole of MOD-7                                    |

11 tasks. Wave 3 waits for the owner's look at the mockups (mobile rule: plan and mockups before building); waves 1
and 2 don't change what anyone sees for a Wildlife account and can land before that.

---

## Wave 1: local schema, sync, the API fix, mockups and pairing in Beaver

### MOD7-01 The phone's store holds every mode

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/mobile/src/store/migrations.ts` (one appended entry), `apps/mobile/src/store/library.ts`
  (`CaptureChange`, `applyCaptureChanges` at `:47-90`), `apps/mobile/src/store/photoModes.ts` (new),
  `apps/mobile/src/store/store.test.ts`, `apps/mobile/src/store/photoModes.test.ts` (new).
- **What changes:**
  - The new migration rebuilds `captures` as `captures_all` (SQLite can't drop NOT NULL in place): same columns as
    today after every earlier `ALTER` (`migrations.ts:145-148`, `:193`), `scientific_name` nullable, plus
    `domain TEXT NOT NULL DEFAULT 'wildlife'`; copies the rows; recreates the four indexes (`:47-50`) on it, plus one on
    `(domain, taken_at DESC)`. Creates `modes_on (mode TEXT PRIMARY KEY) WITHOUT ROWID` seeded with `wildlife`.
  - Two views: `captures` = `SELECT * FROM captures_all WHERE domain = 'wildlife'`, and `library_captures` =
    `SELECT * FROM captures_all WHERE domain IN (SELECT mode FROM modes_on)`.
  - `INSTEAD OF INSERT`, `UPDATE` and `DELETE` triggers on the `captures` view write `captures_all`, so the tests and
    dev seeds that insert into `captures` (`testing/seed.ts`, `dev/demoData.ts:212`, the screen tests) keep working
    unedited and land as Wildlife.
  - `applyCaptureChanges` upserts `captures_all` (an upsert can't target a view) with `domain` (`c.domain ?? "wildlife"`)
    and inserts a species row only when `scientificName` is set. Its delete targets `captures_all`.
  - `photoModes.ts`: `getPhotoModes(db)` and `setPhotoModes(db, modes)` (replace the rows in one transaction; an empty
    or unknown-only list keeps what's there). Values are any `MODES` id from `@lifer/shared`.
- **Test:** migrate a store seeded at today's version with 1,000 Wildlife rows: `captures` returns the same rows in the
  same order for `libraryShapes`, `listCollection` and `photoCount`; `PRAGMA user_version` moves by one; the migration
  is one transaction (a failure part way leaves the old table). `applyCaptureChanges` with a General capture (no
  species) stores it, `captures` doesn't show it, `library_captures` shows it only once `general` is in `modes_on`.
  A plain `INSERT INTO captures` lands in `captures_all` as Wildlife.

### MOD7-02 Sync reads the account's modes and every mode's photos

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M. Same worker as MOD7-01, after it.
- **Files:** `apps/mobile/src/sync/engine.ts` (`pullFeed` `:210-238`, `runSync` `:353-428`),
  `apps/mobile/src/sync/engine.test.ts`, `apps/mobile/src/dev/fakeHub.ts`, `apps/mobile/src/app/AppContext.tsx`
  (only the standalone switch at `:305-330`: reset `modes_on` to Wildlife).
- **What changes:**
  - In `runSync`, right after `/sync/preferences`: `GET /sync/modes` through the existing soft wrapper. Answered: store
    the modes with `setPhotoModes`, and this run reads at protocol 4. 404 or 403: store `["wildlife"]`, protocol stays
    unset. Unreachable: unchanged (the existing `HubUnreachable` path).
  - `pullFeed` takes an extra query suffix. Captures send `&protocol=4` when the run reads at 4. The cursor meta keeps
    `protocol` beside `since` and `after`; a missing value means 2.
  - Catch-up, once: when the run reads at 4 and the stored cursor was earned below 3, pull from the start with
    `&protocol=4&outsideWildlife=true` (applied, not swept: it lists only non-Wildlife rows, so it must not feed
    `capture_sweep`), then continue the normal pull and store the cursor with protocol 4. If the catch-up is cut off,
    the cursor keeps its old protocol and the next run tries again (as `mirror.ts:535-540`).
  - The stale-photo sweep (`engine.ts:383-385`) reads `captures_all`, so a General photo the hub dropped goes too.
  - `fakeHub.ts` answers `/sync/modes` (configurable, default `{wildlife}`) and honours `protocol` and `outsideWildlife`
    like `listChanges`.
- **Test:** fake hub with `{wildlife}`: one empty catch-up page, then exactly today's requests otherwise; a hub that
  404s `/sync/modes` gets today's requests byte for byte (no `protocol`). Fake hub with `{wildlife,general}` and 300
  General photos the old cursor skipped: after one run they're in `captures_all`, the cursor says 4, and a second run
  makes no catch-up request. A run cut off mid catch-up finishes on the next. Unreachable hub keeps `modes_on`.

### MOD7-03 API: the phone's album covers come from every mode that's on

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/companion/phoneLibrary.ts` (`:96-117`), its integration test;
  `apps/api/src/sync/routes.integration.test.ts`; `apps/desktop/src-tauri/src/companion_listener.rs` (tests only).
- **What changes:** the two cover lookups in `/companion/v1/albums/smart` read `capturesFor(await userModes(userId))`
  instead of `captures`, as `GET /albums` already does since MOD-2. For a Wildlife account `capturesFor(["wildlife"])`
  is `captures`, so the SQL is unchanged for Lifer.
- **Test:** a `{general}` account's album with only General photos gets a cover; a `{wildlife}` account's answer is
  identical to before (snapshot). A companion-scope key reads `/sync/modes` and, with `protocol=4`, General rows from
  `/sync/changes` with `changesForDevice` applied. Rust: the listener allows
  `/api/sync/changes?protocol=4&outsideWildlife=true` and still refuses `PUT /api/sync/modes`.

### MOD7-04 Mockups before building

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `docs/plans/mod-7-phone-mockups/src/*.html` (new) and the rendered `docs/plans/mod-7-phone-mockups/*.png`,
  same format as `docs/plans/phone-matching-mockups/`.
- **What changes:** static mockups, iOS and Android (Material 3, as `docs/plans/android-material3/`), light and dark:
  1. the tab bar for `{wildlife}` (today), `{general}` and `{wildlife,general}`;
  2. Library with **Dates | Places**, Dates selected (today's Gallery timeline with month and place headings);
  3. Places: the list at extremes (3,000 places, a 200-character name, a place with one photo), with search;
  4. a place's photos (the Photos screen with a place title);
  5. the account sheet and Settings with Wildlife off (no Stats or Regions rows; the Remove offline identification row
     when its files are still on the phone).
  Check the SF Symbol and Material names used here exist in the current sets; note any swap in this plan.
  **Done.** `node docs/plans/mod-7-phone-mockups/src/build.mjs` renders 24 PNGs (`ios-` and `android-`, each with a
  `-dark` twin). Checked: `mappin.and.ellipse` and `photo.on.rectangle.angled` exist in `sf-symbols-typescript` 2.2.0
  (SF Symbols 7); `place` and `photo_library` exist in `expo-symbols`' Material list. No swaps. Open point: General
  alone is two tabs, below Material's three-destination minimum for a navigation bar.
- **UX rules:** T6, MR1, MR2, MR3, MR7, MR13, and the extremes rule.
- **Gate:** the owner looks at them before wave 3 starts.

### MOD7-05 Beaver offers phone pairing in every mode

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `apps/web/src/pages/settings/IntegrationsSettings.tsx` (`:45`), its test.
- **What changes:** `<PhonesSettings />` shows in both builds whatever the modes, and the now-unused `wildlife` read
  goes. Lifer is unchanged (it always showed).
- **Test:** Beaver with `{general}` shows Connect phone; Lifer's render is unchanged.

## Wave 2: tabs, what loads, and the queries

### MOD7-06 Tabs follow the photo modes, and Identify needs Wildlife

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/mobile/src/app/AppContext.tsx` (expose `photoModes`, reread after each sync run and on mode change),
  `apps/mobile/src/navigation/tabs.ts`, `tabs.test.ts`, `TabNavigator.tsx`, `types.ts`,
  `apps/mobile/src/identify/offlineId.ts` (`:140-165`), `apps/mobile/src/identify/offlineId.test.ts`,
  `apps/mobile/src/ui/Icon.tsx` (the `places` entry), `apps/mobile/src/locales/en.json` (`tabs.library`).
- **What changes:**
  - `TabName` gains `Library`. `tabs.ts` keeps `TABS` (today's four, so `tabs.test.ts` passes unedited) and adds
    `tabsFor(modes)`: Wildlife alone gives `TABS`; Wildlife and any other mode gives Collection, Library, Albums,
    Identify; no Wildlife gives Library, Albums (open decision 1).
  - `TabNavigator` renders `tabsFor(app.photoModes)`; `STACKS.Library` is a stack around the Library screen (until
    MOD7-08 lands, the Gallery screen in library scope). `useAndroidTabIcons` draws the icons of the shown set.
    `tabBarMinimizeBehavior` treats Library like Gallery.
  - Offline identification gets a `wildlife()` dependency: `load()` reports `off` and `refresh()` returns early when
    Wildlife isn't on. Nothing is deleted.
- **UX rules:** T6, MR8, MR14, navigation wins.
- **Test:** `tabsFor` for the three sets and for `{vehicles}` (Library, Albums). Rendering `Tabs` with `{general}`
  shows two tabs and no Identify; changing modes while on Identify lands on Library. `offlineId.refresh()` with
  Wildlife off makes no hub request. Existing tab and offline ID tests pass unedited.

### MOD7-07 Queries read the right view, plus places

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it decides what loads). **Size:** M.
- **Files:** `apps/mobile/src/store/browse.ts` (`libraryShapes` `:176-212`, `monthPlaces` `:215-224`, `photoInfo`
  `:236-264`, `listAlbums` `:275-305`, `tripCovers` `:323-345`, `capturesAmong` `:466-480`),
  `apps/mobile/src/store/library.ts` (`photoCount` `:163`, `captureByPhoto` `:166`, `listTrips` `:330`),
  `apps/mobile/src/search/localSearch.ts` (`:62`), `apps/mobile/src/collection/scopedPhotos.tsx`,
  `apps/mobile/src/store/browse.test.ts`, `apps/mobile/src/search/localSearch.test.ts`.
- **What changes:**
  - `LibraryFilter` gains `scope?: "wildlife" | "library"` (default `wildlife`, so every current caller is unchanged)
    and `place?: string`. `library` reads `library_captures`.
  - Album and trip photo grids (`scopedPhotos.tsx`), album and trip counts and covers, the viewer's photo info and
    `captureByPhoto` read `library_captures`. For a Wildlife-only phone the rows are identical, so results don't move.
  - `photoCount` and `monthPlaces` take the scope too; local search takes it and joins `library_captures` in library
    scope.
  - New `listPlaces(db, query?)`: one row per non-empty `location_label` in `library_captures` (shown photos only),
    with its count, newest date and cover photo, ordered by newest; a 3,000-place library answers in one query.
    Photos with no place are left out of Places (they're in Dates).
- **Test:** every existing browse and search test passes unedited. New: with `{wildlife,general}`, library scope
  includes General photos and wildlife scope doesn't; with `general` removed from `modes_on`, they vanish from albums,
  trips and Places without being deleted. `listPlaces` on 60,000 photos and 3,000 places stays under 150 ms on the
  large fixture (MR5).

## Wave 3: screens (after the owner has seen the mockups)

### MOD7-08 Library: Dates and Places

- **Model:** Sonnet 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/mobile/src/screens/GalleryScreen.tsx`, `GalleryHeader.tsx`, `apps/mobile/src/screens/PlacesList.tsx`
  (new), `apps/mobile/src/screens/PhotosScreen.tsx`, `apps/mobile/src/navigation/types.ts` (`Photos.scope` gains
  `{ kind: "place"; label: string }`), `apps/mobile/src/navigation/TabNavigator.tsx` (`STACKS.Library` only),
  `apps/mobile/src/store/settings.ts` (`librarySegment: "dates" | "places"`, default `dates`), `en.json`, tests.
- **What changes:**
  - `GalleryScreen` takes a `scope` prop. In library scope its large title is "Library", it reads with
    `scope: "library"`, and a `Segmented` **Dates | Places** sits under the title, remembered like `albumsSegment`.
    Dates is today's Gallery timeline unchanged (month headings with the month's place, scrubber, pinch, filters,
    search). Animal-group filters still work and narrow to Wildlife photos.
  - `PlacesList`: a virtualised list (`FlatList`), each row a `ListRow` with cover, place name (two lines, then
    truncated with the full name in the accessibility label), count and newest date; search filters by name; empty
    state when no photo has a place. A row opens `Photos` with the place scope.
- **UX rules:** MR1, MR2, MR5, MR7, MR8 (Back returns to the same segment and scroll), MR13, the extremes rule, T6.
- **Test:** with `{general}`, Library shows General photos by date, Places lists the fixture's places, a place opens
  its photos; with `{wildlife}`, the Gallery tab renders exactly as before (snapshot). Screen tests at the largest
  font scale don't clip.

### MOD7-09 Wildlife-only parts hide with Wildlife off

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `apps/mobile/src/screens/YourLiferSheet.tsx` (Stats and Regions rows `:140-147`),
  `apps/mobile/src/screens/SettingsScreen.tsx` (offline identification section), `apps/mobile/src/screens/TripScreen.tsx`
  (targets part and progress `:26-47`, `:109-113`), `apps/mobile/src/screens/StartTripSheet.tsx` (region picker),
  `apps/mobile/src/navigation/TabNavigator.tsx` (`useActiveTrip` progress only), `en.json`, tests.
- **What changes:** with Wildlife off: no Stats or Regions rows (open decision 4); Settings shows no offline
  identification section, but a **Remove offline identification** row with its size while its files are still on the
  phone; a trip has photos and no targets or "N of M seen"; starting a trip asks only for a name. With Wildlife on,
  everything is as today.
- **UX rules:** less is more copy, MR3, MR12, no disappointing features.
- **Test:** each screen in `{general}` and `{wildlife}`; the `{wildlife}` renders match today's snapshots.

### MOD7-10 Words for the desktop

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `apps/mobile/src/locales/en.json`, `apps/mobile/src/screens/WelcomeScreen.tsx`, `ConnectScreen.tsx`,
  `PairScreen.tsx`, `ConnectedScreen.tsx`, and any other screen whose string names the desktop app (found by a grep
  for `Lifer` in `en.json`); tests.
- **What changes:** strings that mean the desktop app say "your computer" through one key (open decision 3). Strings
  that mean the phone app itself, and the birding word "a lifer", stay as written. No other copy moves.
- **Test:** an `en.json` test that no desktop-meaning key names Lifer; screen tests updated only where their text
  changed.

## Wave 4: verification

### MOD7-11 Verification pass

- **Model:** Opus 5.5. **Size:** M.
- **What it checks:**
  - All phone tests, then the phone suite run against the fake hub in three mode sets (`{wildlife}`, `{general}`,
    `{wildlife,general}`), like the desktop's `LIFER_TEST_MODES` runs (commit `c49d77bd`).
  - Lifer unchanged: a phone paired to a Wildlife-only fake hub and a standalone phone produce the same tab bar,
    Gallery, Collection, Identify and account sheet screenshots as before MOD-7, and make no request beyond one
    `/sync/modes` and one empty catch-up page.
  - A real Beaver dev build (scratch `HOME`, invented library) with `{general}`: pair the simulator, see Library and
    Albums, Places, a General album's cover; switch Wildlife on at the desktop and see Collection and Identify appear
    after the next sync; switch General off and see its photos vanish and return.
  - Airplane mode (MR4): every tab opens from the store, the modes stay as last synced.
  - The screenshot HIG self-review from the standing rules, extremes included.
  - Docs: the mobile UX plan's tab table and navigation map gain the mode sets and Library; the main plan's MOD-7
    line says done.
