# MOD-3 implementation plan: the Beaver build, modes, the All view and first run

Status: plan, 2026-12-24. No code changed. Breaks down MOD-3 from [One archive app with modes](./modular-photo-apps.md)
("The master app", "Standalone Lifer and the master app", "Brand marks and icons", "Repos and code drift",
"Phases"), on top of [MOD-1](./mod-1-implementation.md) and [MOD-2](./mod-2-implementation.md). Task prefix `MOD3-`.

**Goal.** A second desktop build, **Beaver**, from the same code: its own name, icon, identifier, data folders,
update feed and library, a neutral graphite accent, and modes the user picks. Beaver asks "What do you photograph?"
on first run, has Settings > Modes, a mode switcher at the top of the sidebar once two or more modes are on, and an
**All** view that shows every mode at once with MOD-2's Library (timeline, Day and Month groups, Folders panel).
Lifer and Beaver never run on one computer at the same time, never write one library together, and both ship from
every release on macOS, Windows and Linux. The account's modes sync between a desktop and its server.

**What MOD-3 doesn't do.** Bring my Lifer over (MOD-4), Publish (MOD-5), Vehicles code (MOD-6), the phone (MOD-7,
Expo), branded downloads (MOD-8), and Sports' pages. Vehicles and Sports get their colour and symbol slots and a
registry entry they fill in later; Settings > Modes lists only modes whose code is in the build, so nobody can turn
on a mode with no pages (no disappointing features). Trains belong in Clutch (MOD-6), plants and fungi are already
Wildlife, concerts aren't Sports, and there is no astrophotography mode.

**How we know Lifer is unchanged.** Same bar as MOD-1 and MOD-2: every existing test passes unedited, the before
and after screenshot pass of every main page matches for a Lifer build with a Wildlife account, a real-shaped
database migrates with identical `captures` rows, and Lifer's gallery, album, trip and stats SQL is byte-identical
(`capturesFor(["wildlife"])` is still `captures`, and a request without `?mode=` reads every mode that's on, which
for Lifer is Wildlife). A Lifer user sees no Modes page, no switcher, no new first-run step and no new word.

**Models.** Opus 5.5 builds and reviews schema, the build variant, the lock, sync, query narrowing, CI and
releases. Sonnet 5.5 builds copy, docs and simple UI, with an Opus review wherever the UI decides what data loads.

## Open decisions (each with a recommendation)

Everything else is settled (names, colours for Beaver and Clutch, All view, sync approach, platforms). These four
don't block any task: each has a slot the answer drops into.

1. **General's accent colour.** Recommend a muted ochre, `#7a6331` (white text 5.7:1), link `#6b5629` on light
   (6.1:1 on the canvas) and `#dcc48e` on dark (10.7:1). It sits apart from Lifer's sage, Preen's rust, Clutch's
   slate blue and Beaver's graphite. Until chosen, General uses Beaver's graphite (MOD3-04 leaves the slot).
2. **Sports' accent colour.** Recommend a muted plum, `#7a6494` in both themes like Lifer's sage (white text
   5.2:1, 3.6:1 against the dark canvas), link `#5d4874` on light (6.9:1) and `#c9b6de` on dark. Same slot rule.
3. **Beaver's mark and app icon art.** The brand direction (C: a mark in the family's flat drawing style, platform
   symbols with labels for modes) predates the name. Recommend a flat beaver head drawn in the same hand as the
   perched bird and the heron, on a graphite background shape so it is easy to tell from Lifer in the Dock and
   taskbar. MOD3-05 ships a plain graphite placeholder through the full icon pipeline, so the art drops in as files.
4. **Settings > Modes on the server.** The server is one image with Lifer's look. Recommend: the server shows
   Settings > Modes and the switcher only once the account has a mode other than Wildlife (which arrives by sync
   from a Beaver desktop), and from then on behaves like Beaver. A server account that only ever had Wildlife sees
   Lifer exactly. A browser-only server user who wants General without a Beaver desktop is a later change.

## Settled choices this plan builds in

- **Names and colours.** Beaver, graphite `#5b5750` light and `#77726a` dark. Clutch (the vehicles mode and any
  vehicles download), slate blue `#4a6a8a`, link `#3d5873` light and `#a9bfd6` dark. Wildlife keeps Lifer's sage
  `#68745e`. In Beaver the accent follows the view: graphite in All, the mode's colour in a mode.
- **Identifier and folders.** Beaver is `app.lifer.beaver` (never shown to users; it decides the app data folder),
  its library defaults to `Pictures/Beaver`, and its API settings live in `~/.beaver/settings.json`, never Lifer's
  `~/.lifer`. Ports stay 4310 and the phone port, so the Lightroom plugin, Preen and the phone find whichever app is
  running.
- **Bundled data.** Beaver bundles the same catalog seed as Lifer and, with Wildlife off, loads only its places
  tables (MOD1-04's `onlyTables` path). The small separate places file rides the held catalog republish
  (`next-catalog-republish.md` already lists it); building a new publishing step now would be redundant.
- **The view is a query parameter.** The switcher's choice reaches the API as `?mode=<id>` on the shown routes;
  no parameter means every mode that's on. Lightroom, Preen, the phone and Lifer send none, so nothing changes for
  them. The answer cache is keyed by path, so each view keeps its own cached answers and switching back is instant.
- **Sync: the modes sync, and uploads never fail on a mode.** Chosen over holding General uploads back, because
  holding back leaves a Beaver user's General photos stranded on the desktop forever with no way to fix it from the
  server, while syncing the modes is what "modes per person" means (main plan decision 6). Concretely (MOD3-09):
  - The account's modes and a `modes_changed_at` stamp travel both ways, newest wins, in the same push run, before
    any photo is sent. A side that never changed its modes loses to one that did.
  - A sync upload in a mode that's off on the server is accepted and kept out of sight, exactly as "off means
    invisible" already treats photos in a mode switched off. So a race (one device turns General off while another
    pushes General photos) never makes a push fail.
  - A server below the new sync protocol 4 can't take modes: Beaver holds its non-Wildlife photos back from it and
    Settings > Server says so in one line. Today's protocol 3 rule already does this for protocol 2.
  - The Lifer build never sends or takes modes: its account stays Wildlife, and photos in other modes that its
    mirror pulls stay invisible behind the `captures` view.
- **The switcher** is the house `SegmentedControl`: a symbol and label per segment, collapsing to symbols with the
  shared rich tooltip and accessible names when the labels don't fit the sidebar (five modes, a long translation).
  Shortcuts follow Lightroom's module keys: `Mod+Alt+Digit0` for All, then `Mod+Alt+Digit1` to `Digit4` for
  Wildlife, Vehicles, Sports and General, fixed per mode so they never shift when a mode is switched off.
- **Switching modes** keeps the page when it's a core page (Library, Map, Albums, Stats) and narrows it; a page
  that belongs to a mode (Collection, a species) switches the view to that mode when opened, with no dialog
  (navigation always wins). The choice is remembered across relaunch, and Back restores both the page and the view.
- **Lifer and Beaver on one computer.** A small family lock, `~/.lifer-family/running.json` (app, pid, executable
  path), checked against a live process like `pg_upgrade.rs` checks its pid. Opening one while the other runs shows
  one plain page: "Lifer is open", with **Open Lifer** and **Quit Lifer and open Beaver**. Each library's data
  folder records its owning app (`library-owner.json`), and an app never starts its database on a library another
  app owns. MOD-4's handover writes that file; MOD-3 only creates and enforces it.
- **The phone in Beaver.** The phone is still Wildlife-shaped until MOD-7, so Settings > Connect phone shows in
  Beaver only with Wildlife on. The Cull entry shows in both builds behind the same switch, with offer words that
  suit any mode (main plan decision 13), and is never mentioned anywhere else.

## Standing rules for every task

- Commits: organised, themed commits on main, no branches or PRs, no AI attribution. Never `git add -A`, never
  stash; `git add -p` for any file another session may also touch. `apps/web/src/locales/en.json` is the one file
  several web tasks add keys to: always `git add -p` it.
- Migrations and integration tests run with `DATABASE_URL` pointing at `lifer_test`, never `lifer`.
- Any API server started outside vitest runs with `HOME` set to a scratch folder; a Beaver dev build is started the
  same way, so it never writes the real `~/.beaver` or `~/.lifer-family`.
- No rebuild of the desktop dev app while any worker is editing `apps/web` or `apps/api`.
- **Generated API types:** API tasks in one wave don't commit `schema.gen.ts` or `openapi.gen.json`; the wave's
  stabilise pass runs `npm run gen:api-types` once.
- **Privacy:** the repo is public. Fixtures, screenshots, test names and docs use invented names and paths only
  (`/Volumes/Archive A`, "Family Trips"), never the owner's real folders, family names or library paths.
- **The product name in copy** is `{appName}` from MOD3-06 onwards. The birding word ("a lifer", "new lifers") is
  never the product name and stays as written.
- No em dashes in code, comments, copy or docs. Short why-comments only. Less is more: one line per mode, no
  explanations of what modes are beyond it.
- UI tasks read `docs/plans/ux-rules.md`, name the rules they touch (listed per task), use house components
  (`SegmentedControl`, `Switch`, `Button`, `Modal`, `SidePanel`, `EmptyState`, `PhotoGrid`, `FolderTree`), extend
  them instead of styling locally, and finish with the screenshot HIG self-review: light and dark, 390, 1280 and
  2560 px, extreme seed (60,000 photos, 5,000 folders, 200-character names), for a Lifer build (must match before),
  a Beaver build with `{general}`, and a Beaver build with `{wildlife,general}` in All and in each mode.
- **Owner principles, as they apply here.** Turning a mode on starts its work in the background with progress where
  it lives (a Wildlife catalog load never blocks the window). Turning a mode off deletes nothing and offers Undo.
  The first run never traps: every step has Back, and optional steps can be skipped. Offline, a mode's installed
  data never hides. Zero config: no environment variable, no file to edit; a build is a build.

## Migration numbers

| Number | File                       | Task    |
| ------ | -------------------------- | ------- |
| 248    | `248_user_modes_stamp.sql` | MOD3-01 |

Main's latest is `247_trip_follows_layout.sql`. MOD-6 (Vehicles) and Sports take the next free numbers above 248.

---

## Waves

Tasks in one wave edit disjoint files (apart from `en.json`, see above) and can run in parallel. A wave starts when
the one before it is committed and its stabilise pass (types regenerated, main green) is done.

| Wave | Tasks                                                                                  | Workers          | Why this order                                                                         |
| ---- | -------------------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------- |
| 1    | MOD3-01 then MOD3-02 (one worker), MOD3-03, MOD3-04 then MOD3-05 (one worker), MOD3-06 | 2 Opus, 2 Sonnet | Build identity, the modes route, the desktop variant, tokens, icons and the app's name |
| 2    | MOD3-07 then MOD3-08 (one worker), MOD3-09 to MOD3-13                                  | 4 Opus, 2 Sonnet | API narrowing, sync, the lock, releases, Settings > Modes and first run                |
| 3    | MOD3-14, MOD3-15                                                                       | 1 Opus, 1 Sonnet | The switcher needs wave 2's view parameter; CI smoke tests need first run              |
| 4    | MOD3-16 to MOD3-18                                                                     | 3 Sonnet         | Keys, markers and docs, after the switcher's files are committed                       |
| 5    | MOD3-19                                                                                | 1 Opus           | Verification pass over the whole of MOD-3                                              |

19 tasks. MOD3-06 starts once MOD3-01's first commit (which creates `apps/web/src/lib/appBuild.ts`) has landed.

---

## Wave 1: build identity, the modes route, the desktop variant, look and name

### MOD3-01 Build identity and the "modes chosen" stamp (migration 248)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `packages/data-pipeline/migrations/248_user_modes_stamp.sql` (new),
  `packages/data-pipeline/src/migration248.integration.test.ts` (new); `packages/shared/src/modes.ts`,
  `packages/shared/src/settings.ts`; `apps/api/src/lib/appBuild.ts` (new), `apps/api/src/lib/modes.ts`,
  `apps/api/src/lib/health.ts`, `apps/api/src/auth/routes.ts`, `apps/api/src/auth/session.ts` (new accounts),
  `apps/api/src/settings/routes.ts` (GET only); `apps/web/src/lib/appBuild.ts` (new), `apps/web/src/main.tsx`,
  `apps/web/src/hooks/useModes.ts`, `apps/web/src/App.tsx` (`:79`), `apps/web/src/pages/LoginPage.tsx` (`:82`); tests.
- **What changes:**
  - 248: `users.modes_changed_at timestamptz NULL`. Null means the person never chose (every existing account), so
    Lifer accounts stay exactly as they are and sync treats them as "never changed".
  - Shared: `APP_BUILDS = ["lifer", "beaver"]`, `type AppBuild`, and `defaultModesFor(build)`: Lifer `["wildlife"]`,
    Beaver `["general"]` (the cheapest set: core only, nothing loads before the first run asks). `INSTALL_DEFAULT_MODES`
    stays exported as Lifer's value so nothing else moves.
  - API: `appBuild()` reads `LIFER_APP_BUILD` once (`lifer` when absent or unknown, with one log warning for an
    unknown value), so the Docker image is Lifer by default with zero config. `installHasMode` and new accounts use
    `defaultModesFor(appBuild())`. `GET /health` gains `app`. `GET /settings` gains `modesChosen: boolean`.
  - Web: `appBuild()` reads `window.__LIFER_APP__` (set by the Beaver shell, MOD3-03), else `lifer`; `appName()`
    returns "Lifer" or "Beaver". `main.tsx` sets `data-app` on `<html>` before the first render, so the accent is right
    on the first frame. `useModes`, `App.tsx:79` and `LoginPage.tsx:82` use `defaultModesFor(appBuild())`.
- **Test that proves no behaviour change:** migrate a seeded `lifer_test` from 247: `captures` hash unchanged, every
  account `modes = '{wildlife}'` and `modes_changed_at IS NULL`. With no `LIFER_APP_BUILD`, a new account gets
  `{wildlife}`, `/health` says `lifer`, and `/settings` is unchanged apart from `modesChosen: false`. With
  `beaver`, a new account gets `{general}` and `installHasMode("wildlife")` is false before any account exists.

### MOD3-02 Changing modes: `PUT /settings/modes` and Wildlife's work on demand

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/settings/modesRoutes.ts` (new; registered from the app's route list),
  `apps/api/src/index.ts` (`:300-395`, the gated block from MOD1-03), `apps/api/src/lib/wildlifeWork.ts` (new), and
  their tests.
- **What changes:**
  - `PUT /settings/modes` with `{ modes }`: at least one, each a mode the build has code for (`wildlife`, `general`
    now; MOD-6 and Sports add theirs). Sets `modes_changed_at = now()` and calls `forgetModes()`. Refused with 404 in
    the Lifer build, except on a server account that already has a non-Wildlife mode (open decision 4).
  - The gated Wildlife block in `index.ts` moves into `startWildlifeWork()`, idempotent, called at startup exactly as
    today (same order, same `STARTUP_QUIET_MS` delay) and when a PUT turns Wildlife on for the first time in this
    process. The catalog seed's species part then loads as a background job (`createJob`), with progress the Modes
    page shows. Periodic Wildlife jobs check `installHasMode("wildlife")` before each run, so turning Wildlife off
    stops new runs without a restart; nothing already on disk is removed.
  - Turning a mode off deletes nothing: its photos, filing rules and trips stay, invisible until it's on again.
- **Test:** existing startup gating test passes unedited (its call-order snapshot included). New: Beaver account
  `{general}` to `{general,wildlife}` starts the species seed job once (two PUTs in a row start it once), and the
  periodic jobs skip while it's off; an empty list, an unknown mode or `vehicles` (no code yet) is a 400; the Lifer
  build answers 404; `modes_changed_at` moves on every successful PUT.

### MOD3-03 The Beaver desktop build

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/desktop/src-tauri/Cargo.toml` (feature `beaver`), `apps/desktop/src-tauri/tauri.beaver.conf.json`
  (new), `src/api.rs`, `src/lib.rs`, `src/commands.rs`, `src/remove_data.rs`, `src/menu.rs`, `src/tray.rs`,
  `src/crash_report.rs`, `src/plugin_install.rs`, `src/companion_listener.rs`, `apps/desktop/src/picker.html`,
  `picker.js`, `index.html`; `packages/core/src/localSettings.ts` (`LIFER_SETTINGS_DIR`); `package.json` scripts
  (`desktop:dev:beaver`, `desktop:build:beaver`); tests.
- **What changes:** the vehicles branch's pattern (`tauri.vehicles-test.conf.json`, the `vehicles-test` feature),
  made a real product:
  - The overlay sets `productName` Beaver, identifier `app.lifer.beaver`, the icon set from MOD3-05
    (`icons-beaver/`), and the updater endpoint `.../releases/latest/download/latest-beaver.json`. Same version as
    Lifer, same resources.
  - With the feature: the API gets `LIFER_APP_BUILD=beaver` and `LIFER_SETTINGS_DIR=~/.beaver`, and
    `localSettings.ts` reads that folder when set (today it hard-codes `~/.lifer`). The initialization script adds
    `window.__LIFER_APP__ = "beaver"`. Ports are unchanged.
  - The default library is `Pictures/<product name>` (`commands.rs:398-410`, as on the vehicles branch).
  - Every user-facing "Lifer" in the shell (menus, tray, dialogs, the picker, crash report tags, the plugin and
    phone listener names) comes from `app.package_info().name`. Lifer's strings are unchanged byte for byte.
  - `remove_data.rs` removes only this app's own folders: Beaver never offers to remove `~/.lifer` and Lifer never
    `~/.beaver`.
  - The Lightroom plugin ships in Beaver's resources too; installing it from Beaver points Lightroom at the same
    port, so either app answers.
- **Test:** `cargo test` with and without `--features beaver`: product name, settings folder, default library folder
  and update endpoint per build; a Lifer build's `remove_data` paths unchanged. Existing Rust tests pass unedited.
  A local `desktop:build:beaver` on macOS installs beside Lifer and both open (one at a time).

### MOD3-04 Beaver's graphite and the per-mode accents

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `apps/web/src/theme.css`, `apps/web/src/lib/contrast.test.ts`,
  `docs/design/visual-language/summary.md` (one short section).
- **What changes:** Lifer's tokens untouched. `[data-app="beaver"]` sets the accent to graphite (`#5b5750` light,
  `#77726a` dark) and a matching link colour. `[data-app="beaver"][data-mode="wildlife"]` sets Lifer's sage,
  `[data-mode="vehicles"]` Clutch's slate blue and links. `general` and `sports` have commented, empty slots that
  inherit graphite until open decisions 1 and 2 land; filling one is a three-line change. `data-mode` is set by the
  switcher in MOD3-14; until then Beaver is graphite everywhere.
- **UX rules:** T1, T2, C5, Y3.
- **Test:** `contrast.test.ts` covers every new pair (accent and white text, accent against canvas and surface in
  both themes, link against canvas, surface and surface-muted), and the recommended General and Sports values as a
  skipped block ready to switch on. Lifer's pairs unchanged.

### MOD3-05 Mode symbols and the Beaver app icon set

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `apps/web/src/components/AppSidebar.tsx` (the `ICONS` set at `:93` only), its icon test;
  `apps/desktop/src-tauri/icons-beaver/` (new: the PNGs, `icon.icns`, `icon.ico`), `apps/web/public/branding/`
  (Beaver's in-app mark), `apps/desktop/src/app-icon-beaver.png` and `-dark.png` (picker).
- **What changes:** house icons in the sidebar's 18 px line weight, one meaning each: All (a stack of squares),
  Wildlife (a bird), Vehicles (a car in profile), General (a photo), Sports (a ball). Shapes follow the SF Symbols
  names in the main plan's table, drawn as our own SVG, not copied glyphs. Collection's grid and Library's icon keep
  their meanings. The Beaver app icon set is a graphite placeholder run through `tauri icon`, so the owner's art
  (open decision 3) replaces one source file and reruns one command.
- **UX rules:** T6, Y2, X4.
- **Test:** the icon test checks every `ICONS` entry is unique; a screenshot of the five symbols at 1x and 2x in
  both themes. `tauri icon` output covers macOS, Windows and Linux sizes.

### MOD3-06 The app's name in copy

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** M. Starts after MOD3-01's first commit.
- **Files:** `apps/web/src/locales/en.json`, `apps/web/src/i18n/index.ts`, `apps/web/src/data/suggestedApps.json`
  (offer words), API strings users read that name the product (found with a grep for `Lifer` in reply and job
  messages), and their tests.
- **What changes:** every product-name "Lifer" in `en.json` (about 250) becomes `{appName}`, supplied once in the
  i18n setup from `appName()`, so no call site passes it (needs checking: whether `i18next-icu` honours a default
  variable; else a thin wrapper in `i18n/index.ts`). The birding word and Wildlife-only copy that is about lifers
  stay. API messages take the name from `appBuild()`. The Cull offer words suit any mode in Beaver and are unchanged
  in Lifer.
- **UX rules:** W1, W3, W5, W12.
- **Test:** a test renders every `en.json` message with `appName` Lifer and checks it equals today's text (the Lifer
  copy is byte-identical); with Beaver, no message contains "Lifer" outside an allowed list of birding-word keys;
  `check:copy` and the em dash scan pass.

---

## Wave 2: narrowing, sync, the lock, releases, Settings > Modes and first run

### MOD3-07 The view narrows every shown statement

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/lib/modes.ts`, `packages/shared/src/modes.ts` (`VIEW_MODE_PATHS`), the 27 `viewModes(`
  call sites in `captures/trash.ts`, `gallery/routes.ts`, `gallery/similar.ts`, `gallery/folders.ts`,
  `gallery/sceneRoutes.ts`, `trips/routes.ts`, `albums/suggestions.ts`, `albums/routes.ts`, `stats/overview.ts`,
  `stats/shotKinds.ts`; `gallery/responses.ts`, `albums/responses.ts`, `trips/responses.ts` (`domain` on items); tests.
- **What changes:**
  - `viewModes(request)`: the account's modes, narrowed to one when the request carries `?mode=<id>` (`all` or no
    parameter means every mode that's on). A mode that's off is a 400 in plain words. One `preValidation` hook,
    registered once, reads and removes `mode` on paths in `VIEW_MODE_PATHS`, so no route's querystring schema
    changes and no other route ever sees it.
  - The 27 call sites pass `request` instead of the user id: mechanical, one commit.
  - Gallery, album and trip photo items gain `domain`, so a tile can carry a mode marker in All (MOD3-17).
- **Test:** existing tests pass unedited. New: with `{wildlife,general}`, the gallery, folders, months, album, trip,
  stats and trash answers with `?mode=general` hold only General photos, with `?mode=wildlife` only Wildlife, and
  without the parameter both; `?mode=general` with General off is a 400; a grep test lists the route prefixes of
  every file that calls `viewModes` and fails if one is missing from `VIEW_MODE_PATHS`.

### MOD3-08 MOD-1's shown statements and the public pages take the view

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S. Same worker as MOD3-07, after it.
- **Files:** `apps/api/src/places/suggestions.ts`, `places/savedSpots.ts`, `captures/tags.ts`, `portfolio/*`,
  `shares/routes.ts`, and their tests.
- **What changes:** the statements MOD-2 listed for MOD-3 ("Shown, moved in MOD-1"): suggested places, saved spot
  counts and tag lists read `capturesFor(viewModes(request))`. A public share or portfolio page doesn't follow
  anyone's switcher: it reads `capturesFor(userModes(owner))`, so a photo in a mode the owner turned off is hidden
  there too ("off means invisible") and comes back when it's on.
- **Test:** existing place, tag, portfolio and share tests pass unedited. New: a General photo's place is suggested
  in All and General and not in Wildlife; a shared album with a General photo hides it once the owner turns General
  off and shows it again when it's on.

### MOD3-09 Modes sync, and uploads that never fail on a mode

- **Model:** Opus 5.5. **Review:** Opus 5.5, plus a read of old-peer compatibility. **Size:** M.
- **Files:** `apps/api/src/sync/routes.ts`, `sync/push.ts`, `sync/mirror.ts`, `sync/changes.ts`,
  `apps/api/src/lib/health.ts` (`SYNC_PROTOCOL`), `apps/api/src/uploads/photo.ts` (`:264-280`), the sync
  integration tests, `docs/plans/desktop-server-sync.md` (protocol 4 line).
- **What changes:** the settled sync choice above.
  - `SYNC_PROTOCOL` 4. `GET /sync/modes` returns `{ modes, changedAt }` (scope `sync`, and the phone's `companion`
    scope for MOD-7). `PUT /sync/modes` takes the same and applies it only if `changedAt` is newer than the
    server's (null loses to any stamp); it answers the winning value either way.
  - The push run's first phase, before albums and photos: get the server's modes, keep the newer pair on both sides.
    The mirror's pull does the same check, so a change made on the server reaches the desktop without a push.
    Skipped entirely in the Lifer build.
  - `uploads/photo.ts:275`: a request authenticated with a `sync`-scope key may carry a known mode that's off; the
    photo is stored in that mode and stays invisible. Every other caller still gets today's 400.
  - Below protocol 4, `unpushedCaptures` holds non-Wildlife photos back (today's `DOMAIN_PROTOCOL` check moves to
    `MODES_PROTOCOL = 4`), and `/sync/status` reports how many wait, for Settings > Server's one line.
- **Test:** every existing sync test passes unedited. New: Beaver desktop `{general}` (chosen) links to a server
  account `{wildlife}` (never chosen): the server becomes `{general}` and the General photos upload; the server turns
  General off later, a desktop push of new General photos still succeeds and they stay hidden on the server; a
  protocol 3 server gets no General photo and no `/sync/modes` call; a Lifer desktop linked to a `{wildlife,general}`
  account never changes the server's modes.

### MOD3-10 The family lock and one library, one writer

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/desktop/src-tauri/src/family.rs` (new), `src/lib.rs` (startup and the single-instance handler),
  `src/api.rs` (before `start_api`), `apps/desktop/src/family.html` and `family.js` (new bundled page), Rust tests.
- **What changes:**
  - At startup, before Postgres or the API start: read `~/.lifer-family/running.json`. If another app of the family
    holds it and its pid is alive (the `pg_upgrade.rs:66` check), show `family.html`: "Lifer is open" (the other
    app's name) with **Open Lifer** (runs its executable, whose single-instance handler shows its window, then this
    app quits) and **Quit Lifer and open Beaver** (runs it with `--yield`; its handler quits cleanly; this app waits
    for the lock, then starts). A stale lock (dead pid) is taken over silently. The lock is written atomically and
    removed on a clean quit.
  - `library-owner.json` in the data folder: written on first start with the app's identifier; on later starts an
    app refuses a library another app owns and shows "This library belongs to Beaver" with Open Beaver. MOD-4's
    handover is the only thing that rewrites it.
  - Windows and Linux: the same files under the user's home; process checks through the existing helper, no new
    crate unless it lacks Windows support (needs checking).
- **Test:** Rust tests for a live lock, a stale lock, a torn write, and an owner mismatch; a manual run on macOS,
  Windows and Linux with both builds installed: opening the second shows the page, both buttons work, and the
  Lightroom plugin talks to whichever runs.

### MOD3-11 Desktop builds and releases for both apps

- **Model:** Opus 5.5. **Review:** Opus 5.5 (signing and update feeds). **Size:** M.
- **Files:** `.github/workflows/desktop-build.yml`, `release.yml`, `publish-release.yml`, `ci.yml` (the Rust job
  only: `cargo test` with and without `--features beaver`), `apps/desktop/scripts/target.js`,
  `apps/desktop/scripts/resign-macos.js`, and any script that names `Lifer.app` or `Lifer-*.zip`.
- **What changes:** a `build` axis (`lifer`, `beaver`) on every desktop job, on macOS (both architectures), Windows
  and Linux. Same version, same signing certificates and notarisation steps, one draft release holding both apps'
  installers and two feeds, `latest.json` (Lifer's, unchanged path) and `latest-beaver.json`. Asset names start with
  the product name. `desktop-build.yml` runs both on every release and weekly on main.
- **Test:** a dry run of the release workflow on a tag in the owner's fork, or with `workflow_dispatch` and publish
  off: six Beaver installers and Lifer's unchanged set, both feeds valid and signed; Lifer's `latest.json` is
  byte-compatible with today's updater. Follow `reference_release_signing_lessons` (never rerun `--failed`, move the
  draft tag).

### MOD3-12 Settings > Modes

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it starts downloads and background work). **Size:** S.
- **Files:** `apps/web/src/pages/settings/ModesSettings.tsx` (new), `pages/settings/groups.ts`,
  `pages/SettingsPage.tsx`, the Connect phone group's visibility, and their tests.
- **What changes:** a grouped panel, one row per mode the build has code for: symbol, name, one line ("Birds and
  other animals, by species", "Everything else, by date and folder"), and a `Switch`. The last mode on can't be
  switched off (its switch is disabled, A4). Turning Wildlife on shows the species catalog load's progress in its
  row; the window stays usable. Turning a mode off says "Its photos are kept" in a toast with Undo. Hidden in the
  Lifer build, and on a server per open decision 4. Connect phone shows in Beaver only with Wildlife on.
- **UX rules:** C1, L3, L5, F1, F2, F3, F4, F7, A1, A4, A6, W5, W6, W9.
- **Test:** toggling each mode calls the PUT once and Undo restores; the Lifer build has no Modes group; HIG
  screenshots in both themes at 390 and 2560 px, with a 120-character translated mode line.

### MOD3-13 First run: "What do you photograph?"

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it decides what loads at first run). **Size:** M.
- **Files:** `apps/web/src/pages/OnboardingPage.tsx`, `pages/onboarding/ModesStep.tsx` (new),
  `pages/onboarding/FilingStep.tsx` (new), `pages/LoginPage.tsx`, `pages/collection/useFirstRunRegion.ts`, and their
  tests.
- **What changes:** in Beaver, while `modesChosen` is false, onboarding starts with "What do you photograph?": one
  card per mode with its symbol and one line, nothing preselected, Continue enabled once one is ticked. Then only
  what each ticked mode needs: Wildlife gets today's regions and groups steps unchanged; General nothing. Then the
  existing "add your photos" step, and a last screen summarising where each mode files with its default layout and
  Change (never a required step). Every step has Back; the Wildlife steps can be skipped as today. A Lifer first run
  is exactly today's.
- **UX rules:** C1, C6, N5, D1, A5, W3, W5, W8, F2, P7, L1.
- **Test:** Playwright: a Beaver first run with only General ticked reaches the Library and never requests the pack
  index or regions; with Wildlife and General it reaches the regions step and then the Library; Back from every step
  returns to the one before. HIG screenshots of each step.

---

## Wave 3: the switcher and CI

### MOD3-14 The mode switcher, the All view and the view state

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/web/src/modes/registry.ts` (new), `apps/web/src/hooks/useViewMode.ts` (new),
  `apps/web/src/api/client.ts`, `apps/web/src/components/AppSidebar.tsx`, `components/AppNav.tsx`,
  `components/WildlifeOnly.tsx`, `apps/web/src/App.tsx` (`Home`, the routed outlet), and their tests.
- **What changes:**
  - **The registry:** per mode its symbol, label key, home route, sidebar items, the routes it owns, and its accent
    slot. Wildlife: Collection home, Collection, Gallery, Map, Albums, Stats, Review, iNaturalist. General: Library
    home, Library, Map, Albums, Stats. All: Library home, Library, Map, Albums, Stats, and Review when it holds
    items. MOD-6 and Sports add an entry, nothing else.
  - **`useViewMode()`:** `all` or a mode, remembered across relaunch (N3), carried in history state so Back restores
    page and view (N1), and reset to All when its mode is switched off (N6). One mode on: always that mode, no
    switcher, no parameter.
  - **The client:** GETs on `VIEW_MODE_PATHS` get `mode=<id>` unless the view is All. The routed outlet takes
    `key={view}`, so a switch remounts the page with its own cached answers (instant on return, P5).
  - **The switcher:** `SegmentedControl` at the top of the sidebar (and the browser's `AppNav`, as a menu below
    640 px), as settled above. It sets `data-mode` on `<html>` for the accent. A core page stays and narrows; opening
    a route a mode owns switches to that mode (`WildlifeOnly` becomes the general "mode route" guard).
  - Lifer and one-mode accounts render exactly today's sidebar.
- **UX rules:** C1, C2, C3, N1, N3, N5, N6, N7, P1, P2, P5, M9, T2, T6, Y2, A1, S7, S8, X7, L5.
- **Test:** existing sidebar, nav and mode tests pass unedited. New: switching All, Wildlife, General changes the
  sidebar items, the accent and the gallery request's `mode`; Back after a switch restores page, view and scroll;
  turning the current mode off lands in All; opening `/species/:id` from All switches to Wildlife; with five
  registered modes and a 40-character label the switcher collapses to symbols with tooltips. HIG screenshots.

### MOD3-15 CI: three mode sets, guards and first-run smoke tests

- **Model:** Sonnet 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `.github/workflows/ci.yml` (test jobs only), the API test setup that creates accounts, the web test
  setup's `useModes` default, `e2e/` (a `beaver-first-run` project and its spec), `playwright.config.ts`.
- **What changes:** the main plan's CI list:
  - API and web unit and integration suites run under `LIFER_TEST_MODES` = `wildlife` (Lifer's setup, today's run),
    `wildlife,general` and `general`; test accounts take the set unless a test sets its own. The Wildlife fixtures
    must pass unchanged in the first two; tests that can only hold with Wildlife on say so with one shared skip
    helper, never silently.
  - The existing guards (MOD1-01's `captures` view guard, MOD1-03's startup gating both ways) run in every set.
  - First-run smoke tests: Lifer reaches regions and packs; Beaver with only General reaches the Library without
    requesting the pack index or regions; Beaver with both reaches regions.
- **Test:** the matrix is green on main; a deliberately broken `captures` view fails all three sets.

---

## Wave 4: keys, markers and docs

### MOD3-16 Shortcuts and the command palette

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `apps/web/src/lib/keymap.ts`, its test, `apps/web/src/components/CommandPalette.tsx`, the user guide's
  shortcuts page.
- **What changes:** `viewAll` and `viewMode1` to `viewMode4` on `Mod+Alt+Digit0` to `Digit4` (global, only when two
  or more modes are on), ignored when `AltGraph` is held so Windows keyboards that type characters with Ctrl+Alt
  keep working. The palette lists "Show All" and "Show <mode>" for the modes on. The shared keymap gains the chords
  as reserved, so Preen's copy stays in step through its own drift check.
- **UX rules:** K1, M9, X7, A1.
- **Test:** the keymap test finds no clash; each chord switches the view; nothing fires in the Lifer build.

### MOD3-17 Mode markers in All: tiles, the viewer and map clusters

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (grid and map performance). **Size:** S.
- **Files:** `apps/web/src/components/PhotoTile.tsx`, `components/Lightbox.tsx` (the info line),
  `components/map/SpeciesPins.tsx` (cluster colour), and their tests.
- **What changes:** in All with two or more modes visible, each tile carries a small mode symbol in a corner, with
  its name as the accessible label and tooltip, never colour alone; the viewer names the mode in its info line. Map
  clusters keep taxa colours in the Wildlife view and use the neutral accent in All and other modes. Nothing shows
  with one mode visible.
- **UX rules:** C10, C11, T3, T6, L7, P3, Y2, U2.
- **Test:** a 60,000-photo grid scrolls within the perf baseline with markers on; markers absent in a mode view and
  in Lifer; HIG screenshots at every card size.

### MOD3-18 Docs

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** a user guide page on modes (Beaver only: what each mode does, the switcher, All, turning modes off),
  `docs/docs/contributing/data-model.md` (`modes_changed_at`, the view parameter, the build), `database-migrations.md`
  (248), a contributing page on building and running both builds, `docs/plans/desktop-server-sync.md` (modes in
  sync), `docs/plans/modular-photo-apps.md` (MOD-3 marked done, decision 1 marked settled as Beaver).
- **Test:** `npm run check:em-dashes`, prettier, links resolve.

---

## Wave 5: verification

### MOD3-19 Prove Lifer is unchanged and Beaver works end to end

- **Model:** Opus 5.5. **Size:** S. Runs after every other task is committed and no worker is editing.

1. **Full suites** in all three mode sets: `npm test`, `npm run test:integration` on `lifer_test`,
   `check:migrations`, `check:api-types`, lint, `check:ux-code`, `check:copy`, the em dash scan, `test:e2e:main`,
   `test:e2e:extreme` with the perf baseline, the Beaver first-run project, and `cargo test` for both builds.
2. **Screenshots before and after** with the screens harness, `HOME` in the scratchpad, before from a worktree at
   the commit before MOD3-01 in `~/LiferWorktrees/mod3-before` (removed afterwards). Lifer build with a Wildlife
   account: every image matches (`magick compare -metric AE -fuzz 2%`). Then Beaver `{general}`, and Beaver
   `{wildlife,general}` in All, Wildlife and General, reviewed against the rules named above.
3. **SQL unchanged for Lifer:** log the gallery, album, trip and stats statements for a Wildlife account with no
   `mode` parameter before and after, and diff them; they must match.
4. **Both builds installed on macOS, Windows and Linux** from the dry-run release: each opens its own library in its
   own folders, the second opened shows the family page and both buttons work, uninstalling one leaves the other's
   data alone, and each updater reads its own feed.
5. **Sync end to end:** a Beaver desktop with General photos links to a fresh server, modes and photos arrive; the
   server turns General off and a new push still succeeds; a Lifer desktop linked to the same account sees only
   Wildlife and never changes the server's modes.
6. **Beaver first run with General only,** offline after install: reaches the Library, imports a card of 500 mixed
   files, no pack index, region or species request in the network log.

---

## How MOD-3's seams fit what comes next

| Need                                          | MOD-3 seam                                                                                    |
| --------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Bring my Lifer over (MOD-4)                   | `library-owner.json` and the family lock (MOD3-10); separate settings folders (MOD3-03)       |
| Vehicles as Clutch (MOD-6)                    | Registry entry, symbol, Clutch's tokens already in (MOD3-04, -05, -14); `PUT` accepts it then |
| Sports' pages                                 | Registry entry, accent slot (open decision 2), shortcut slot                                  |
| General and Sports colours                    | Empty `[data-mode]` slots and skipped contrast pairs (MOD3-04)                                |
| The phone follows the desktop's modes (MOD-7) | `GET /sync/modes` already takes the companion scope (MOD3-09)                                 |
| Publish per mode (MOD-5)                      | `viewModes` and `VIEW_MODE_PATHS` filter any new shown route                                  |
| A separately branded download (MOD-8)         | A third value in `APP_BUILDS` plus an overlay, the same pipeline as Beaver                    |

## Risks

| Risk                                                                        | Guard                                                                                                     |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Lifer changes by accident (copy, sidebar, SQL, first run)                   | Byte-identical copy test, before and after screenshots, SQL diff, Lifer's first-run smoke test            |
| A Beaver first run loads the 4 GB species seed before asking                | Beaver's default modes are `{general}`; first-run smoke test watches the network and the seed job         |
| Two apps write one library                                                  | Family lock with a live-pid check, `library-owner.json` checked before the database starts                |
| Beaver and Lifer share `~/.lifer` and a library move in one moves the other | `LIFER_SETTINGS_DIR=~/.beaver` for Beaver; Rust tests per build                                           |
| A sync race turns a mode off and every push fails                           | Sync-scope uploads accept an off mode and keep it hidden; protocol below 4 holds non-Wildlife photos back |
| A Lifer desktop resets a server account's modes to Wildlife                 | The Lifer build never sends or takes modes                                                                |
| A stale `?mode=` shows the wrong photos or caches across views              | 400 for an off mode, view reset to All on switch-off, answers keyed by path including `mode`              |
| A new shown route forgets the view                                          | The grep test tying `viewModes` callers to `VIEW_MODE_PATHS`                                              |
| Ctrl+Alt shortcuts type characters on some Windows layouts                  | Chords ignored while `AltGraph` is held                                                                   |
| The release doubles and breaks signing or Lifer's feed                      | Dry run first, Lifer's `latest.json` path and shape unchanged, the signing lessons followed               |
| Installer size: Beaver carries the full seed until the places split ships   | Accepted until the held catalog republish publishes the places part on its own                            |
