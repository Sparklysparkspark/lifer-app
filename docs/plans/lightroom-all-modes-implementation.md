# LRM implementation plan: Lightroom Classic in every mode

Status: plan, 2026-12-24. No code changed. Breaks down [Lightroom Classic in every mode](./lightroom-all-modes.md)
(the product plan, all its recommendations accepted 2026-12-23) and the stages of
[Two-way sync with Lightroom Classic](./lightroom-two-way.md), on top of MOD-1 to MOD-3 of
[One archive app with modes](./modular-photo-apps.md). Task prefix `LRM`. Format follows
[MOD-3](./mod-3-implementation.md).

**Goal.** One Lightroom Classic plugin that works in every mode and with whichever of Lifer or Beaver is running:
tag a selection with a species, event, team, player or tag; send a selection without copying it; publish edits as
versions of their RAW; and keep keywords in step both ways.

**What LRM doesn't do.** Sports' own tables and faces (SPT-1 to SPT-3; LRM reads them once they exist), new Lifer
photos into Lightroom and mirrored albums (LRM-4, gated, see the end), writing the `.lrcat` (never), and any
Lightroom work on Linux (Lightroom Classic has none).

**How we know Lifer is unchanged.** A Lifer build with a Wildlife-only account shows the same four menu items with
the same titles, the same dialogs and the same species picker; every existing plugin and API test passes unedited
apart from the route allowlist test, which only widens. Two-way sync is new and off until the person turns it on.

**Models.** Opus 5.5 builds and reviews schema, the plugin's catalogue writes, file writes, sync and routes. Sonnet
5.5 builds copy, docs, CI and simple UI, with an Opus review where the UI decides what gets written.

## Open decisions (owner to answer later; the plan builds the recommendation)

1. **Menu titles per build.** Recommend: Lifer keeps today's titles exactly ("Identify species with Lifer...",
   "Tag selection with a Lifer species...", "Send selection to Lifer...", "Connect to Lifer..."); Beaver's copy
   says "Identify with Beaver...", "Tag selection with Beaver...", "Send selection to Beaver...", "Connect to
   Beaver...". Stamped into `Info.lua` at install (LRM0-02), so changing a title is one line.
2. **Which name dialogs use.** Recommend: on this computer, the app that actually answers on port 4310 (`GET
/health` already returns `app`); for a server, the stamped name (a server's `/health` always says `lifer`).
   One function in `LiferApi.lua` (LRM0-01).
3. **Tag picker in a Wildlife-only account.** Recommend: species only, as today, in both builds; events and tags
   join the picker only once a mode other than Wildlife is on. Keeps Lifer unchanged. One condition in
   `Picker.lua` (LRM1-02).
4. **A Beaver plugin download.** Recommend: each release attaches `Beaver-Lightroom-Classic-plugin.zip` beside
   Lifer's, stamped the same way. One workflow step (LRM0-02).
5. **Two-way keywords on a server.** Recommend: desktop only, since the catalogue re-read reads a local `.lrcat`;
   a server keeps Identify, Tag and Send (as rendered copies, product plan decision 6). The feed route refuses with
   one plain sentence on a server (LRM3-03).
6. **Trips as keywords.** The product plan maps events, not trips. Recommend: trips of kind `trip` are not mapped;
   only kind `event` becomes `Events > ...`. One kind check in `keywordMap.ts` (LRM3-02).
7. **Deletions across.** The two-way plan mirrors deletions (2026-12-02). Recommend: build that with LRM-4,
   where the plugin first writes collections ("Deleted in Lifer"), not in the LRM-3 feed. The feed already carries
   tombstones, so it is a plugin-side addition later.

## Settled choices this plan builds in

- **One plugin, two apps.** The plugin folder stays `lifer.lrplugin` and `LrToolkitIdentifier` stays
  `app.lifer.lightroom-classic` in both builds, so installing from Beaver replaces Lifer's copy, Lightroom never
  loads two, and the key (`LrPasswords`, keyed by address) and prefs carry over a bring-over (MOD-4), where the
  database and so the key and `instance_id` come along.
- **The installer copies, it doesn't link.** `installPlugin` (`apps/api/src/integrations/lightroom/plugin.ts`)
  copies the bundled plugin into Lightroom's `Modules` folder, so removing Lifer after a bring-over leaves the
  plugin working. That answers the modes plan's "needs checking" item. (The brief's `plugin_install.rs` is the
  suggested-apps installer and has nothing to do with Lightroom.)
- **Instance check on the client.** A key already lives in one library's database, so another library answers 401.
  The plugin also stores `/health`'s `instanceId` at pairing and refuses to write when it changes; no new header or
  server change.
- **New plugin routes are called through `LiferApi.call` from the command's own file.** `LiferApi.lua` stays small
  and changes only in wave 1, so parallel plugin tasks don't collide on it.
- **The feed is state, not diffs.** `GET /api/lightroom/v1/changes` returns, per changed photo, its full set of
  synced keywords, rating, flag and label, plus tombstones. The plugin compares with the photo's keywords under the
  roots and the ledger. A lost or replayed batch can't drift.
- **Photos are joined by path.** Lifer knows a Lightroom photo by its file path (as `liferPhotosNamed` in
  `imports/identifyRoutes.ts:312` and `inBoth.ts` already do) and by `id_global` once read; the plugin finds
  photos with `catalog:findPhotoByPath`.
- **Times.** Lightroom's `touchTime` counts seconds from 2001-01-01; it is converted once in `catalog.ts` and
  compared with `captures_all.updated_at`. Ties go to Lightroom.

## Standing rules for every task

- Commits: themed commits on main, no branches or PRs, no AI attribution. Never `git add -A`, never stash. Shared
  files take `git add -p`: `apps/web/src/locales/en.json`, `integrations/lightroom-classic/lifer.lrplugin/Info.lua`
  and `apps/api/src/integrations/lightroom/routes.ts`.
- **Plugin version.** Any task that changes plugin files leaves `VERSION` alone; the wave's stabilise pass bumps
  `revision` once, so `pluginState` offers Update exactly once per release.
- **Generated API types:** API tasks in one wave don't commit `schema.gen.ts` or `openapi.gen.json`; the stabilise
  pass runs `npm run gen:api-types` once.
- **Public contract.** New key routes are part of the versioned public API: each gets an entry in
  `apps/api/src/integrations/openapi.ts` output (it lists every `/api/` route with a scope), a test in
  `apps/api/src/integrations/routes.integration.test.ts` style, and no breaking change to an existing route.
- Migrations and integration tests run with `DATABASE_URL` pointing at `lifer_test`. API servers started outside
  vitest run with `HOME` set to a scratch folder, as does a Beaver dev build.
- **Never touch a real catalogue or library.** Tests use the fixture catalogues built in
  `catalog.integration.test.ts`. Manual Lightroom runs use a new scratch catalogue with invented folder and keyword
  names (`/Volumes/Archive A/2024 Pictures`, "Family Trips"), never the owner's library or `.lrcat`.
- No em dashes in code, comments, copy, Lua strings or docs. Short why-comments only. Plugin copy is plain and
  short; the product name in plugin copy comes from `LiferApi.appName()` (LRM0-01), never a literal "Lifer"
  outside `Info.lua`'s stamp line and `AppName.lua`.
- UI tasks read `docs/plans/ux-rules.md`, use house components (`Switch`, `Button`, `Modal`, `SidePanel`,
  `SettingRow`, `SettingsGroup`, `EmptyState`), and finish with the screenshot HIG self-review: light and dark,
  1280 and 2560 px, an extreme catalogue (5,000 keywords, 200-character names, 60,000 photos in scope), for a
  Lifer build (must match before where the page existed) and a Beaver build with `{general}` and
  `{wildlife,general}`.
- **Owner principles.** Re-reads and feed batches are background jobs with progress (`createJob`,
  `apps/api/src/lib/job.ts:73`); nothing waits on Lightroom. Offline (Lightroom closed, the app closed, a drive
  unplugged) loses nothing: cursors move only after apply. Every sync batch has Undo. Zero config: no file to edit,
  no environment variable.

## Migration numbers

LRM's range is 280 to 284. Main's latest today is `248_user_modes_stamp.sql`; MOD-4 to SPT take 249 to 279.

| Number | File                                 | Task    |
| ------ | ------------------------------------ | ------- |
| 280    | `280_lightroom_sync.sql`             | LRM3-01 |
| 281    | `281_lightroom_publish_evidence.sql` | LRM2-02 |
| 282-4  | spare, for anything a spike turns up |         |

---

## Waves

Tasks in one wave edit disjoint files (apart from the shared files above) and can run in parallel. A wave starts
when the one before it is committed and its stabilise pass (types regenerated, plugin version bumped, main green)
is done.

| Wave | Tasks                                                                     | Workers          | Why this order                                                                       |
| ---- | ------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------ |
| 1    | LRM0-01 then LRM1-04 then LRM0-02 (one worker), LRM0-03, LRM1-01, LRM3-01 | 3 Opus, 1 Sonnet | The family-lock naming, the only `LiferApi.lua` edits, vocabulary routes, the schema |
| 2    | LRM1-02, LRM2-01, LRM2-03, LRM3-02                                        | 4 Opus           | Plugin commands and the re-read need wave 1's routes, names and tables               |
| 3    | LRM2-02, LRM3-03                                                          | 2 Opus           | Publish and the feed loop both add to `Info.lua` and need the links table filled     |
| 4    | LRM3-04, LRM0-04                                                          | 2 Sonnet         | Screens and docs once the routes they show are committed                             |
| 5    | LRM-V                                                                     | 1 Opus           | Verification over the whole of LRM-0 to LRM-3                                        |
| SPT  | LRM1-03                                                                   | 1 Opus           | Whenever SPT-3 (faces) is committed, after wave 2                                    |
| Late | LRM4-01                                                                   | 1 Opus           | Only after LRM-3 has run for about a month (product plan)                            |

17 tasks. Before LRM2-02 and LRM3-03 build, each starts with the short SDK spike the product plan's risk 1 asks for,
recorded in its commit message body.

---

## Wave 1: the family lock, routes and schema

### LRM0-01 The plugin names whichever app answers

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it touches pairing). **Size:** S.
- **Files:** `integrations/lightroom-classic/lifer.lrplugin/LiferApi.lua`, new `AppName.lua` (one line,
  `return "Lifer"`), `ConnectDialog.lua`, `Identify.lua`, `SendSelection.lua`, `TagSelection.lua`, `Picker.lua`,
  `PluginInfo.lua`; `apps/api/src/integrations/lightroomPlugin.test.ts`.
- **What changes:**
  - `LiferApi.server()` calls `GET <address>/health` with no key (a public route the desktop shell already probes,
    `apps/api/src/lib/health.ts:39`) and caches `{ app, instanceId }` for the command. `LiferApi.appName()`
    returns "Beaver" when the answer on this computer says `beaver`, "Lifer" when it says `lifer`, and
    `require "AppName"` for a server or when nothing answered.
  - Every user-facing string that says Lifer uses `appName()`: `NOT_CONNECTED`, "didn't answer ... Is Lifer open?",
    "no longer accepts this connection", the Connect dialog's title, address help and success note, Identify's
    progress, stop and closing notes, Send's confirm and notes, Tag's notes, and PluginInfo's section title and
    help. Menu paths quoted inside copy ("Plug-in Extras > Connect to ...") follow the stamped titles.
  - `PLUGIN_NAME` sent at pairing becomes `appName() .. " for Lightroom Classic"`, so Connected apps reads right.
  - `lightroomPlugin.test.ts`: "calls only plugin routes" scans every `.lua` file, not only `LiferApi.lua`, and
    allows `/health`, `/api/lightroom/v1/` besides today's prefixes; a new case fails on a literal `"Lifer"` in any
    Lua string outside `AppName.lua` and `Info.lua`'s stamp line.
- **Test:** the widened `lightroomPlugin.test.ts`; `tests/keywords_test.lua` gains a pure `appNameFrom(health,
isDesktop, stamped)` case for `lifer`, `beaver`, no answer, and a server. Manual: Lightroom against a Lifer dev
  build and a Beaver dev build (each with `HOME` scratch), the Connect dialog names each.

### LRM1-04 Instance check

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S. Same worker, after LRM0-01.
- **Files:** `LiferApi.lua`, `ConnectDialog.lua`, `tests/keywords_test.lua`.
- **What changes:** on a successful pair, the plugin stores `/health`'s `instanceId` in its prefs under the
  address. Before any write (tag, confirm, send, feed apply) it compares; a different id stops the command with
  "{app}'s library at this address has changed. Connect again." and the Connect button. A missing id (an older
  server, or the database still starting) is not a mismatch. No server change: keys already belong to one
  database, so the check only catches what a valid key can't (a server rebuilt from a backup at the same address).
- **Test:** pure `instanceState(stored, answered)` cases in `keywords_test.lua`; a bring-over shaped run
  (MOD-4 fixture, same `instance_id`) carries on with no prompt.

### LRM0-02 Install stamps the build's name and titles

- **Model:** Opus 5.5 (writes into Lightroom's folder). **Review:** Opus 5.5. **Size:** S. Same worker, last.
- **Files:** `Info.lua`, `AppName.lua`; `apps/api/src/integrations/lightroom/plugin.ts`, `plugin.test.ts`;
  `.github/workflows/release.yml` (the "Attach the Lightroom Classic plugin" step, `:73-79`).
- **What changes:**
  - `Info.lua` opens with two stamp lines, `local APP = "Lifer"` and `local SPECIES_ONLY = true`, and builds
    `LrPluginName` and the four titles from them: `SPECIES_ONLY` gives today's exact titles, otherwise the
    generic ones (open decision 1).
  - `plugin.ts` gets a pure `stampPlugin(infoText, appNameText, build)` that rewrites those lines and `AppName.lua`
    for `appBuild()`; `installPlugin` copies, then stamps the copy in `Modules` (never the bundled source).
    `versionAt` stays as is. `pluginState` reads the installed stamp: a copy stamped for the other build reports
    `"older"`, so Beaver's existing Settings row (`apps/web/src/components/LightroomPluginRow.tsx`) offers Update
    with no web change.
  - `release.yml` zips Lifer's plugin as today and a second, stamped `Beaver-Lightroom-Classic-plugin.zip`
    (stamped by `node` calling the same `stampPlugin` through a tiny script under `apps/api/scripts/`).
- **Test:** `plugin.test.ts`: stamping for each build is idempotent and keeps `VERSION` readable by `versionAt`;
  a Lifer-stamped install is `"older"` to Beaver and `"current"` to Lifer; Lifer's stamped `Info.lua` is
  byte-identical to today's titles. The repo's own `Info.lua` loads in Lightroom unstamped (dev install).

### LRM0-03 Plugin tests in CI

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `.github/workflows/ci.yml` (one step in the API job: install `lua5.4`, run `lua tests/keywords_test.lua`
  from the plugin folder).
- **Test:** the step fails on a broken assert (checked once by hand, not committed).

### LRM1-01 Modes and vocabulary routes, and Identify in a mode that's off

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** new `apps/api/src/userdata/vocabularyRoutes.ts` (registered beside `userdata/routes.ts`) and its
  integration test; `apps/api/src/imports/identifyRoutes.ts`; `identifyRoutes.integration.test.ts`.
- **What changes:**
  - `GET /api/userdata/v1/modes`: the key user's `userModes` (`apps/api/src/lib/modes.ts:11`).
  - `GET /api/userdata/v1/vocabulary?kind=event|tag&cursor=&limit=`: events are trips of kind `event`
    (migration 243) as `{ id, name, year }`; tags are distinct `captures_all.tags` of photos in modes that are on,
    facet tags split as `{ facet, value }` (so `Team|Lions` and `Player|Sam Lee` come through before SPT-2 builds
    its tables; SPT-2 later adds `number` from its roster). Read through `capturesFor(userModes)`. Paged like the
    species route; `userdata.read` is enough.
  - Identify (`/imports/v1/identify`, `/identify/upload`) answers 409 with `code: "mode_off"` and "Turn on Wildlife
    in {app} to identify species." when the account has Wildlife off. Today a General-only Beaver gets
    `models_not_ready`, which sends people to download a model they don't need. `Identify.lua` shows the sentence
    as is (no plugin change needed: it already shows `err`).
- **Test:** paged results per kind; another user's events and tags never show; a mode that's off returns nothing;
  Identify with Wildlife off is `mode_off` and with it on is unchanged (existing tests unedited).

### LRM3-01 Lightroom sync tables and links at import

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `packages/data-pipeline/migrations/280_lightroom_sync.sql` and its integration test;
  `apps/api/src/integrations/lightroom/catalog.ts` (read `Adobe_variablesTable`'s catalogue UUID,
  `AgLibraryKeyword.id_global`, `Adobe_images.id_global` and `touchTime` beside today's reads), `types.ts`,
  `apply.ts` and `inBoth.ts` (record links when they import or relink).
- **Schema (280):**
  - `lightroom_catalogs (user_id, catalog_uuid text, path text, roots jsonb, ignored text[], keep_in_step bool
DEFAULT false, feed_cursor timestamptz NULL, read_through double precision NULL, paused jsonb NULL,
updated_at, PRIMARY KEY (user_id, catalog_uuid))`. `roots` defaults to the product plan's names (`Species`,
    `Events`, `Teams`, `Players`, `Places`). Today's `lightroom_catalog:<user>` install setting and scope keep
    working; the row is made on the first read that finds the UUID.
  - `lightroom_photos (user_id, catalog_uuid, capture_id REFERENCES captures_all ON DELETE CASCADE, image_uuid
text, path text, PRIMARY KEY (user_id, catalog_uuid, capture_id))`, one row per Lifer photo that is a
    Lightroom photo in scope. This is what "inside a Lightroom scope" means for LRM2-03 and the feed.
  - `lightroom_keyword_links (user_id, catalog_uuid, keyword_uuid text, kind text CHECK (kind IN ('species',
'event', 'tag', 'place', 'status')), entity_id uuid NULL, tag text NULL, name_seen text, updated_at, PRIMARY
KEY (user_id, catalog_uuid, keyword_uuid))`.
  - `lightroom_sync_ledger (id bigserial, user_id, catalog_uuid, batch uuid, capture_id, keyword_uuid NULL, field
text, op text CHECK (op IN ('add','remove','set')), value text NULL, source text CHECK (source IN
('lifer','lightroom')), at timestamptz DEFAULT now())`, indexed by `(user_id, catalog_uuid, capture_id)`;
    rows older than 30 days are trimmed by the re-read.
  - Deleting a trip, or a tag through the existing rename and delete paths, removes its links in the same
    transaction (a trigger on `trips`, and the tag path in `apps/api/src/captures/tags.ts`).
- **Test:** migration test on a real-shaped database; a rename on either side keeps one link row; deleting an event
  removes its links; `catalog.integration.test.ts` fixtures read the UUIDs and convert `touchTime`; an apply and an
  in-both relink each write `lightroom_photos` rows, and Undo removes them.

---

## Wave 2: plugin commands, same originals, the re-read

### LRM1-02 Tag selection in every mode

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `TagSelection.lua`, `Picker.lua`, `Keywords.lua`, `tests/keywords_test.lua`; `LiferApi.SCOPES` gains
  `userdata.write` (one line, already in `PLUGIN_SCOPES`, `apps/api/src/auth/desktopGate.ts:16`);
  `apps/api/src/userdata/writeRoutes.ts` (new `POST /api/userdata/v1/photos/keywords`) and
  `write.integration.test.ts`.
- **What changes:**
  - The picker asks `/modes`; with only Wildlife on it is today's species picker (open decision 3). With another
    mode on it lists species (when Wildlife is on), events and tags from `/vocabulary`, grouped by kind, searched
    by name, with `#23` matching a number synonym once SPT-2 sends numbers. A typed name that matches nothing
    offers "New tag" or "New event"; never a new species.
  - `Keywords.lua` gets `Keywords.forEvent`, `forTag` (facet `A|B` to `A > B`, Teams and Players under their
    roots), each honouring the root names in prefs (defaults from the product plan) and the flat layout.
  - The keywords are written in one `withWriteAccessDo` with the existing timeout handling, then the route applies
    the same values to the photos Lifer holds, matched by path with `liferPhotosNamed`/`photoIndex`. Photos Lifer
    doesn't hold are reported in the closing note ("12 photos aren't in {app} yet"), never imported. The route's
    change shows in Connected apps like `PATCH /userdata/v1/photos/:id` does, with Undo. An old key without
    `userdata.write` gets `missing_scope`, which the plugin turns into the reconnect prompt as `Identify.lua:258`
    does.
- **Test:** `keywords_test.lua` for every kind, root rename and flat layout; route integration: path matching,
  another user's photos untouched, an event set replaces the photo's trip, Undo. Manual run in a scratch catalogue
  on 1,000 photos, recorded.

### LRM2-01 Send selection in place

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** new `apps/api/src/imports/filesRoutes.ts` (registered from `folderImportRoutes`,
  `imports/folderRoutes.ts:108`) and its integration test; `SendSelection.lua`.
- **What changes:**
  - `POST /api/imports/v1/files { paths, mode: "in-place" }`, `imports.write`, desktop only (`SINGLE_USER_MODE`,
    as folders): checks each path is absolute and a file, refuses personal folders (`personalFolderRefusal`),
    registers the drive when it isn't known yet (`tagWithRegisteredVolume`), and imports in place with "Keep my
    structure", as a background import job the existing `/imports/v1/jobs/:id` reports. Paths Lifer already holds
    as a copy come back as `inBoth` for the existing in-both relink, never imported twice. Records
    `lightroom_photos` rows when a catalogue row matches.
  - `SendSelection.lua` on the desktop sends `photo:getRawMetadata("path")` for each photo (virtual copies send
    their master once) and drops the export session; missing files are listed, not sent. On a server it keeps
    today's rendered copies, and its confirm says they are copies.
- **Test:** 50 paths in place, no file copied (inode and hash unchanged), re-send adds nothing; a photo held as a
  copy is offered the relink; a path in a personal folder and a relative path are refused; a server answers 400.

### LRM2-03 No XMP into Lightroom's photos

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/uploads/xmpSidecarSync.ts`, `apps/api/src/uploads/fileWriting.ts`, their tests.
- **What changes:** before any in-file or sidecar write, a capture with a `lightroom_photos` row is skipped (one
  query per batch, not per file). The plugin carries those changes instead. Photos outside every scope behave as
  today.
- **Test:** a photo in a scope gets no sidecar or in-file write on tag, rating or place change; one outside still
  does; a Lifer with no Lightroom rows runs the same statements as before.

### LRM3-02 Automatic re-read (Lightroom to Lifer)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** new `apps/api/src/integrations/lightroom/watch.ts`, new `keywordMap.ts` (pure) and their tests;
  `catalog.ts`, `plan.ts`, `apply.ts`; `routes.ts` (new `GET` and `PUT /lightroom/sync` for roots, ignore list and
  "Keep in step", `GET /lightroom/sync/summary`, `POST /lightroom/sync/undo`, behind the existing `guard`).
- **What changes:**
  - With "Keep in step" on, a timer polls the catalogue's modified time each minute, waits for no lock or journal
    and a quiet minute (the busy check at `catalog.ts:83-84`), then runs a background job that reads in-scope
    rows with `touchTime` past `read_through`.
  - `keywordMap.ts` maps keywords by the product plan's rules: a linked keyword means its entity; an unlinked one
    under a root matches by name and synonyms (species through the existing species matching, events and tags by
    name); no match under Events makes an event spanning its photos' times, listed in the summary with Undo;
    keywords outside every root are plain tags; ignored keywords are never read; roots of modes that are off stay
    plain tags. Trips of kind `trip` are not mapped (open decision 6).
  - Applies with the conflict table (newest wins, tie to Lightroom; a confirmed species beats a keyword; two event
    keywords keep the newest and name the photo), mirrors removals only for linked keywords and tags sync carried,
    skips values the ledger shows Lifer sent (no echo), and writes the ledger.
  - **Mass-change guard:** a read that would remove more than 500 assignments, or a fifth of a root's, stops
    before applying, stores the plan in `paused` and shows it in the summary to apply or skip.
  - SPT2-06's People keywords and face regions are read here once that task lands; until then they are plain tags.
- **Test:** the fixture catalogues edited between reads: add, remove, rename, merge, two events on one photo, a
  keyword under an off mode's root, an ignored keyword, a restored-backup catalogue tripping the guard; a re-read
  of Lifer's own values is a no-op; Lightroom open (journal present) waits.

---

## Wave 3: publish and the feed

### LRM2-02 The publish service and version linking

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** L. Spike first: incremental publish, republish of a
  virtual copy, removal, and what XMP ids an export keeps.
- **Files:** new `PublishServiceProvider.lua`; `Info.lua` (`LrExportServiceProvider`, `git add -p`);
  `packages/data-pipeline/migrations/281_lightroom_publish_evidence.sql` (adds `'lightroom_publish'` to
  `capture_versions_evidence_check`, last set in `193_photo_version_labels.sql:7`); new
  `apps/api/src/imports/versionsRoutes.ts` (`GET /api/imports/v1/versions/destination?path=` and `POST` and
  `DELETE /api/imports/v1/versions`); `apps/api/src/uploads/versionGrouping.ts` (`VersionEvidence` gains
  `lightroom_publish`, which the grouping pass never overrides); `apps/api/src/captures/versions.ts` if the
  version list needs the label.
- **What changes:** the service is named with `appName()`. Publishing asks Lifer for the destination folder from
  the edits rule for the source photo, renders there once, then posts `{ exportPath, sourcePath, copyName }`;
  Lifer links the export in place as a version of the RAW with `linkImportedVersionTx` and records the published
  id with `rendition:recordPublishedPhotoId`. Republish replaces the file and Lifer rehashes the same version;
  removing from the service sends the version to Trash (7 days, Undo). Virtual copies publish as their own
  versions named with the copy name. Desktop only; a server says so in the service's settings.
- **Test:** integration: link, republish (hash changes, version id stays), remove and Undo; an export never moves
  or rewrites its RAW; the grouping pass leaves a published link alone. Manual run recorded in a scratch catalogue.

### LRM3-03 Change feed and the plugin loop (Lifer to Lightroom)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M. Spike first: `LrInitPlugin` with
  `LrTasks.startAsyncTask` and `LrTasks.sleep`, and `withWriteAccessDo` timeouts while Lightroom imports.
- **Files:** new `apps/api/src/integrations/lightroom/feed.ts` and its integration test (registered as key routes
  `GET /api/lightroom/v1/changes?catalog=&since=` with `userdata.read` and `POST /api/lightroom/v1/changes/applied`
  with `userdata.write`); new `InitPlugin.lua`, `SyncNow.lua`, `SyncApply.lua` (pure, tested in
  `tests/keywords_test.lua`); `Info.lua` (`LrInitPlugin`, a "Sync with {app} now" item, `git add -p`).
- **What changes:**
  - The feed lists photos of that catalogue (`lightroom_photos`) whose `captures_all.updated_at` passed the cursor,
    each with its path, confirmed species, event, tags, place (not private places, not sensitive-species rules
    Lifer keeps), rating, flag and label, and `sync_tombstones` rows (migration 152) for later use (open decision
    7). Only confirmed values; suggestions never appear. Pages of 200. Desktop only; a server answers with one
    sentence (open decision 5).
  - The plugin loop runs on start, every two minutes, and on "Sync now"; only with "Keep in step" on. Each page is
    applied in one `withWriteAccessDo` with a timeout retry next round; `SyncApply.lua` works out adds and removes
    against the photo's keywords under the roots. The mass-change guard applies here too: a page removing more than
    500 assignments asks first. After apply it posts the cursor and the applied values, which become ledger rows
    with `source = 'lifer'`. Lifer or Lightroom closed loses nothing.
  - Before every round the instance check (LRM1-04) runs; a mismatch stops the loop until reconnected.
- **Test:** feed integration (paging, per catalogue, only confirmed values, private place left out, tombstones);
  `SyncApply.lua` cases (add, remove a linked keyword, leave an unlinked one, renamed root); a recorded manual run
  with Lightroom busy importing.

---

## Wave 4: screens and docs

### LRM3-04 Setup and summary screens

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it decides what gets written). **Size:** S.
- **Files:** `apps/web/src/pages/import/LightroomImport.tsx` (a "Keep in step with Lightroom" step after scope),
  new `apps/web/src/pages/settings/LightroomSyncSettings.tsx` shown from `WorksWithApps.tsx` beside
  `LightroomPluginRow`, `en.json` (`git add -p`), tests beside each.
- **What changes:** a `Switch` for Keep in step; roots as rows with a rename field or a keyword picked from the
  catalogue's own tree (`/lightroom/tree`), roots of modes that are off hidden; an ignore list with search; the
  first-sync preview ("{app} will add {n, plural, ...} keywords to Lightroom") with nothing written until agreed;
  the sync summary in a `SidePanel` listing new events, photos with two events and a paused mass change with Apply
  and Skip, each batch with Undo. Desktop only. A Wildlife-only Lifer sees only the Species, Places and status
  roots.
- **UX rules:** C1, S6, S7, S8, S11, W1, W3, W8, W13, L3, N5, A1, A2, D5, D7, F2, F3, F4, F7, Q2.
- **Test:** Vitest for each component; Playwright with 5,000 keywords and 200-character names; the HIG
  screenshot review.

### LRM0-04 Docs

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** `docs/docs/guides/lightroom.md`, `integrations/lightroom-classic/README.md`.
- **What changes:** one plugin for Lifer or Beaver (whichever is open), the menu titles per build, Tag selection by
  mode, Send in place, the publish service, Keep in step with the conflict and removal rules in one short table.
  No legacy-version notes, no real names or paths.
- **Test:** `npm run build` in the docs site; `apps/api/src/integrations/integrationsDocs.test.ts` passes.

---

## Later and gated tasks

### LRM1-03 Identify players

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S. **Depends on:** SPT-3 committed.
- **Files:** `Identify.lua`, `apps/api/src/imports/identifyRoutes.ts` and its tests.
- **What changes:** with Sports on, Identify also returns player suggestions by face for photos Lifer holds
  (SPT-3's on-device matching; no face data leaves the app, and the plugin gets names only, never embeddings or
  boxes). The dialog confirms them and writes `Players > <name>` keywords and the `Player|` tag. With Sports off,
  or Wildlife only, the answer is byte-identical to today.
- **Test:** route integration with a fixture face (invented person); Wildlife output unchanged; no embedding field
  in any reply (schema test).

### LRM4-01 New photos into Lightroom

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M. **Gate:** after LRM-3 has run for about a month.
- **Files:** to be planned then; the two-way plan's stages 4 and 5 (`catalog:addPhoto`, the matching existing
  collection, picked albums) plus deletions across (open decision 7), driven by the feed's new photos and
  tombstones.

---

## LRM-V Verification

- **Model:** Opus 5.5. **Size:** S.

1. **Lifer unchanged:** a Lifer build with a Wildlife account installs a plugin whose `Info.lua` titles match
   today's, every dialog says Lifer, the picker is species only, and the pre-LRM plugin tests pass unedited.
2. **Family:** install from Lifer, then bring over to Beaver (MOD-4 fixture): Beaver's Settings offers Update, the
   restamped plugin says Beaver, the key and instance id carry, no reconnect. Quit Beaver and open Lifer on its
   own library: the plugin names Lifer and the instance check asks to connect again.
3. **Same originals:** Send 200 RAWs in place, then publish 20 edits: no file copied, 20 versions on their RAWs,
   republish rehashes, removal goes to Trash with Undo.
4. **Both ways:** in a scratch catalogue, add, rename and remove keywords on each side across Wildlife and General;
   both sides converge within two rounds, nothing echoes, a restored catalogue trips the guard.
5. **Never blocks:** a 60,000-photo scope re-reads in the background with progress while the app stays usable,
   and Lightroom stays usable during a 2,000-photo feed apply.

---

## Gaps in today's code this plan closes

| Gap                                                                                                             | Task             |
| --------------------------------------------------------------------------------------------------------------- | ---------------- |
| Menu titles, `LrPluginName`, every dialog and the pairing name say Lifer in both builds                         | LRM0-01, LRM0-02 |
| `pluginState` compares only `VERSION`, so Beaver treats a Lifer-installed copy as current                       | LRM0-02          |
| The release ships only a Lifer-named plugin zip                                                                 | LRM0-02          |
| The route allowlist test reads only `LiferApi.lua` and forbids `/health`                                        | LRM0-01          |
| `tests/keywords_test.lua` never runs in CI                                                                      | LRM0-03          |
| Identify has no mode check: General-only Beaver is told to download the species model                           | LRM1-01          |
| The catalogue UUID, keyword `id_global` and `touchTime` aren't read; one catalogue per user in install settings | LRM3-01          |
| `capture_versions_evidence_check` has no value for an explicit publish link                                     | LRM2-02          |
| Teams, players and numbers have no tables until SPT-2; they travel as facet tags meanwhile                      | LRM1-01          |

## Risks

| Risk                                                                 | Guard                                                                                     |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Lifer's plugin changes by accident                                   | Stamped titles byte-identical for Lifer; picker species-only with Wildlife alone; LRM-V 1 |
| The plugin writes to the wrong library                               | Keys live per database; client instance check before every write and every feed round     |
| SDK calls we haven't used (`LrInitPlugin`, publish, keyword removal) | A spike before LRM2-02 and LRM3-03; anything the SDK can't do becomes read-only           |
| Mass keyword loss from a restored catalogue or a scope change        | Mass-change guard on both sides, Undo per batch                                           |
| Two writers on one file's metadata                                   | No XMP into photos with a `lightroom_photos` row (LRM2-03)                                |
| Exports losing XMP ids                                               | The publish service links explicitly                                                      |
| Catalogue schema changes between Lightroom versions                  | Defensive reads as today; unknown columns skip the field, never the read                  |
| Face data leaking through Identify                                   | Names only in replies, schema test (LRM1-03)                                              |
