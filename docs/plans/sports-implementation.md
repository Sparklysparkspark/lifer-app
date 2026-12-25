# Sports implementation plan: events, teams and players, faces on this computer

Status: plan, 2026-12-24. No code changed. Breaks down [Sports mode](./sports-mode.md) (the product plan, settled
2026-12-23 and 2026-12-24) on top of [MOD-1](./mod-1-implementation.md), [MOD-2](./mod-2-implementation.md) and
[MOD-3](./mod-3-implementation.md). Task prefix `SPT`. The product plan's task ids are kept, so links from the
Lightroom, Vehicles and MOD-2 plans still land; new tasks take new ids (see [Task ids](#task-ids)).

**Goal.** Sports becomes a Beaver mode: plum accent, its own pages (Events, Event, Teams, Player), events that are
trips of kind `event` with a small Sports table beside them, teams and players as facet tags (`Team|Lions`,
`Player|Sam Lee`, `Number|23`) with rosters behind them, tags a culling app sends through the public import API,
MWG face regions read from files and Lightroom, and, last, background face suggestions that run only on this
computer, only where the user opted in, and that the user can delete at any time.

**What this plan doesn't do.** Jersey number OCR and any other at-cull speed work (the culling app's, decision 6),
the phone (MOD-7 shows Sports as browse only), Lightroom keyword mapping (LRM reads this plan's tables), writing
MWG regions back, and a standalone Sports download (open decision 1).

**How we know Lifer is unchanged.** Same bar as MOD-1 to MOD-3: every existing test passes unedited; a Lifer build
with a Wildlife account shows no new page, word or setting; a seeded `lifer_test` migrates through 270 to 272 with
an identical `captures` hash; MOD1-01's view-columns guard passes; the face worker never loads in a build or
account without Sports; the public OpenAPI document changes only by SPT2-05's additive fields, pinned by its
contract test.

**Models.** Opus 5.5 builds and reviews schema, the import API, sync, filing, file reading, the face pipeline and
every privacy guard. Sonnet 5.5 builds pages, copy and the roster file module, with an Opus review wherever the UI
decides what data loads or the code parses a file from outside.

## Open decisions (each with a recommendation; the plan builds the recommendation)

1. **Does Sports also become a standalone app, like Clutch?** Recommend: not now; Sports ships as a Beaver mode.
   Built so a branded build later is one build variant and no Sports code change: Sports code checks the mode
   (`sports`), never `appBuild() === "beaver"`; every Sports word comes from `library.modes.sports` and the
   `settings.modes.sports` line; the symbol is `ICONS.sports` and the accent is `[data-mode="sports"]`. A later
   standalone build would add `"sports"` to `APP_BUILDS` and `defaultModesFor` (`packages/shared/src/modes.ts`) and
   a Tauri overlay like MOD3-03's, nothing else. SPT0-01's test pins the "no build checks in Sports code" rule.
2. **How capture tag sources sync between the user's own instances.** Recommend: they ride with the capture they
   belong to (an optional `tagSources` set on the capture change, replaced whole, like `smartTagsAccepted`), so
   there is no new tombstone kind. A change to a capture's source rows touches its `updated_at`. Alternative: a
   synced table of its own with tombstones (more code, no gain for a per-photo set).
3. **Face consent per computer or synced?** Recommend: per computer, never synced. `face_scopes` (the opt-ins) stay
   on the machine that made them, like the faces, so a NAS server scans only where someone opted in on it.
   Matches settled decision 2 (face data never leaves the machine that made it).
4. **An event with no season.** Recommend: the first event of a sport in a calendar year creates a season named by
   the year ("2026"), renamable, so `{season}` always has a value and nobody is asked (UX A5). Changing a season's
   name re-files like a trip rename.
5. **The spike's accuracy set.** The product plan wants 200 hand-labelled faces from the owner's cards. Recommend:
   SPT3-01 measures speed, size and licences on its own, then waits for the owner to copy about 200 frames into a
   scratch folder and name the players in a CSV (about 30 minutes). Go or no-go for SPT3-02 is recorded only after
   that. Waves 1 to 4 don't wait for it.

Settled by the owner and built as given: Sports' accent plum `#7a6494`, link `#5d4874` light and `#c9b6de` dark
(already in `apps/web/src/theme.css:192-200` and `contrast.test.ts`); events are trips of kind `event`; teams and
players are tags; YuNet plus AuraFace v1; face suggestions on the NAS server per account, off by default; season
schedules from `.ics` (SPT4-03); default layout `Sports/<season>/<date> <event>`; the tag contract with a culling
app (product plan, "Split with a culling app").

## Settled choices this plan builds in

- **Sports is chosen, never guessed.** No model decides a photo is Sports. A photo is Sports when it is imported in
  the Sports view, sent with `domain=sports` (`POST /uploads` already takes `domain`, `uploads/photo.ts:268`), sent
  in a folder import with `domain` (new, SPT2-05), or moved there by the user. `importModeFor`
  (`apps/api/src/lib/modes.ts:83`) returns `sports` only for an account whose only mode is Sports; otherwise it
  keeps today's answers, and a photo it can't place is set aside as today (`library/setAside.ts`).
- **Faces are biometric data, so the privacy shape is built first and tested hardest** (see
  [Face data: consent, storage, deletion](#face-data-consent-storage-deletion)). Face routes use `requireAuth`
  (`apps/api/src/auth/session.ts:116`), which an API key can never pass, so a culling app, the phone, Lightroom
  and any paired app cannot reach them, and they never appear in the public OpenAPI document (`keyRoutes` in
  `integrations/openapi.ts` lists only `requireScope` routes).
- **The face models stay commercially clean.** Only `face_detection_yunet_2023mar.onnx` (MIT) and AuraFace's
  `glintr100.onnx` (Apache 2.0) are ever downloaded, from Lifer's own release host (`releases/download/models/`, as
  `config.ts:205-233` does for CLIP and BioCLIP), with SHA-256 pinned in `packages/core/src/species/modelChecksums.ts`.
  No InsightFace file (`scrfd_*`, `buffalo_*`, landmark or gender-age models) is ever fetched, and no third-party
  face code is copied: the alignment (a least-squares similarity transform onto the 112 x 112 template) and YuNet's
  output decoding are written here, so the code can be reused in Preen. A test pins both rules (SPT3-02).
- **One meaning of event.** A Sports event is a trip of kind `event` (`trips.kind`, migration 243). Membership,
  covers, Albums listing, filing and trip sync already exist; Sports adds `sports_events` beside the trip.
- **Tags stay the truth.** `captures_all.tags` is the one list of confirmed tags; Sports tables add what a tag can't
  hold (number, roster, season, face). Renaming a player renames the tag in the same transaction.
- **Suggestions never reach a file.** A suggested tag (from a culling app, a face match or a burst) lives only in
  `capture_tag_sources` or `faces`; XMP, Lightroom, shares and Publish read `captures_all.tags` only.

## Face data: consent, storage, deletion

This section is the contract SPT3-02 to SPT3-05 build and SPT5-01 audits. GDPR Article 9 (biometric data for
identifying a person is special-category) and Illinois BIPA (written consent, a retention and destruction policy,
no sale or disclosure) shape it; youth sports means children.

**Consent.**

- Off by default, in every mode and every build. There is no global switch: consent is a row in `face_scopes`, one
  per event (`trip_id`) or per roster (`team_id` plus `season_id`), created only by a click on that event's or
  team's page (session only, never an API key, never sync).
- The first opt-in on a computer opens a small `Modal` (`sm`) that says, in plain words: faces in this event's
  photos are matched on this computer; face data never leaves it; it can be deleted any time in Settings > Sports.
  Two buttons, **Turn on for this event** and **Cancel**. The account's `face_consent_at` stamp (local only) records
  that it was shown; later opt-ins on that computer skip the dialog but still need the click.
- The help text (Settings > Sports > Face recognition, an `InfoTip`) says face data is biometric data in some places
  (GDPR, Illinois BIPA), that the user decides whether to use it, and that photographers covering other people's
  children should have the parents' or club's consent. No legal advice beyond that.

**Storage.**

- `faces` holds per face: capture, box, landmarks, detector score, a 512-number embedding, the model id, the player
  it's suggested or confirmed as, and a state. `face_not_player` holds "not this player". `face_scopes` holds the
  opt-ins. All three are keyed by `user_id`, and every query filters on it (test with two accounts).
- Only photos with `domain = 'sports'` inside a scope are scanned. Scans run on the preview rendition, never the
  RAW, in the local inference worker.
- No face crop is written to disk. Face thumbnails in the UI are cut from the preview on request
  (`GET /sports/faces/:id/thumb`, `requireAuth`, `Cache-Control: private, no-store`).
- Embeddings never appear in a log line, a job status, an error, a crash report or any API answer. Routes answer
  face ids, boxes for drawing and player names only.

**Never sent, never crossing apps.** `faces`, `face_not_player` and `face_scopes` are excluded from desktop-server
sync, shares, portfolio, album export, Publish (MOD-5), the user data export, phone pairing and crash reports. A
static guard test (`apps/api/src/sports/faceGuard.test.ts`) fails if any file outside an allow-list
(`apps/api/src/sports/face*.ts`, `packages/core/src/faces/`, migration 272 and its test) mentions those tables in
SQL, so future sync or Publish code can't pick them up by accident. A culling app keeps its own face data; only
confirmed `Player|` tags travel, because the user chose them.

**Deletion.**

- **Delete all face data** (Settings > Sports > Face recognition): deletes every `faces`, `face_not_player` and
  `face_scopes` row for the account in one transaction, then runs `VACUUM faces` as a background job so the rows
  leave the database files soon. The confirm dialog (destructive, so a confirm, UX F7) says older database backups
  made before app updates (`app-data/database-backups`, `apps/desktop/src-tauri/src/api.rs:705`) keep their copy
  until they're replaced.
- **Turning a scope off** deletes the faces of photos no other remaining scope covers, and their
  `face_not_player` rows.
- **Forget this face** on a player's page deletes that player's faces and `face_not_player` rows and keeps their
  `Player|` tags.
- Deleting a photo, an event (`trips` cascade), a team or a player cascades; deleting the account removes all of it
  (`users ON DELETE CASCADE`).
- Confirmed `Player|` tags are ordinary tags: they stay until the user removes them, and they're not biometric.

## Task ids

| Product plan id | Here                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------- |
| SPT1-01         | SPT1-01, now also creates teams, players and roster (one migration, 271)                      |
| SPT2-01         | Folded into SPT1-01 (event teams need the teams table in the same migration)                  |
| SPT1-03         | Split: SPT1-03 (the API and the grouping) and SPT1-07 (the Import page card)                  |
| SPT2-03         | SPT2-03 is the file module; its routes are in SPT2-02, its buttons in SPT2-04                 |
| SPT2-05         | **Unchanged id.** Facet tags in the public import API. The Preen hand-off hangs on it         |
| SPT3-04         | Now "Consent, privacy guards and delete", built in the same wave as SPT3-02                   |
| New             | SPT0-01 (Sports plumbing, hidden), SPT0-02 (turn Sports on), SPT1-06 (sync), SPT5-01 (verify) |

All other ids keep their product-plan meaning.

## Cross-session hand-offs

- **Preen (the culling app's session) must be told when SPT2-05 ships.** SPT2-05's worker, after its commit lands
  on main, reports the commit hash, the new and changed routes (`POST /api/imports/v1/tags`, `tags` on
  `POST /uploads`, `domain` and the per-file `tags` map on `POST /api/imports/v1/folders`), the facet key list
  (`packages/shared/src/facetTags.ts`) and the OpenAPI diff to `main`, which relays it to the Preen session. Preen's
  contract tests and drift check (Preen's CI only) pick up the new fields from there. Lifer code and copy never name
  Preen.
- **MOD-6 (Vehicles)** reuses SPT2-05's route and table for `Car`, `Make`, `Model` and `Class`, and edits some of
  the same files as SPT0-01 and SPT0-02 (`settings/modesRoutes.ts`, `modes/registry.ts`, `lib/modes.ts`,
  `ModesSettings.tsx`, `onboarding/ModesStep.tsx`, `folderPattern.ts`). Those files are always `git add -p`.
- **LRM** reads `teams`, `players`, `seasons` and `sports_events` and reads People through SPT2-06's
  `readFaceRegions`. LRM's Identify (`lightroom-all-modes.md:176`) may return a player _name_ suggested by face
  for a photo; it goes through `sports/faceSuggest.ts`'s name-only answer and never returns a box with a vector or
  an embedding.

## Standing rules for every task

- Commits: organised, themed commits on main, no branches or PRs, no AI attribution. Never `git add -A`, never
  stash; `git add -p` for shared files. `apps/web/src/locales/en.json`, `apps/api/src/apiRoutes.ts` and `apps/web/src/App.tsx` are
  the files several tasks add to: always `git add -p` them.
- Migrations and integration tests run with `DATABASE_URL` pointing at `lifer_test`, never `lifer`. Migrations
  commit in number order: 270 before 271 before 272.
- Any API server or Beaver dev build started outside vitest runs with `HOME` set to a scratch folder.
- No rebuild of the desktop dev app while any worker is editing `apps/web` or `apps/api`.
- **Generated API types:** API tasks in one wave don't commit `schema.gen.ts` or `openapi.gen.json`; the wave's
  stabilise pass runs `npm run gen:api-types` once. SPT2-05 is the exception for `openapi.gen.json` only if its
  contract test needs it in the same commit.
- **Privacy:** the repo is public. Fixtures, screenshots, test names and docs use invented teams, players and paths
  ("Riverside Lions", "Sam Lee", `/Volumes/Archive A`). Face fixtures are synthetic or from a licence that allows
  redistribution (record the source beside the fixture); never a real child's face, never the owner's cards. Never
  read or write the owner's real library or app data except the spike's scratch copies (SPT3-01).
- No em dashes in code, comments, copy or docs. Short why-comments only. Less is more copy.
- UI tasks read `docs/plans/ux-rules.md`, name the rules they touch, use house components (`PhotoGrid`, `MediaCard`,
  `PageHeader`, `SegmentedControl`, `Switch`, `Button`, `Modal`, `SidePanel`, `EmptyState`, `TagEditor`,
  `JobProgress`, `InfoTip`), extend them instead of styling locally, and finish with the screenshot HIG self-review:
  light and dark, 390, 1280 and 2560 px, an extreme seed (500 events, 60 teams, 300-player rosters, 2,000 unnamed
  faces, 200-character names), for a Beaver build with `{sports}` and with `{general,sports}` in All and in Sports.
- **Owner principles.** Long work (face scans, the `.ics` import, re-filing) is a background job with progress where
  it lives (UX F2, F4). Turning things off deletes nothing except face data, which is the point. Offline, nothing
  Sports needs leaves the machine; the face models download once and the feature says so when they're missing.

## Migration numbers

| Number | File                          | Task    |
| ------ | ----------------------------- | ------- |
| 270    | `270_capture_tag_sources.sql` | SPT2-05 |
| 271    | `271_sports.sql`              | SPT1-01 |
| 272    | `272_faces.sql`               | SPT3-02 |

273 to 279 stay free for Sports fixes. Main's latest today is `248_user_modes_stamp.sql`; MOD-4 to MOD-7 and LRM own
249 to 269 and 280 to 284.

---

## Waves

Tasks in one wave edit disjoint files (apart from `en.json` and `apiRoutes.ts`, see above). A wave starts when the
one before is committed and its stabilise pass (types regenerated, main green) is done.

| Wave | Tasks                                                | Workers          | Why this order                                                                |
| ---- | ---------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------- |
| 1    | SPT2-05, SPT1-01, SPT0-01, SPT2-03, SPT3-01          | 4 Opus, 1 Sonnet | The culling app's route first; both migrations; hidden plumbing; spike starts |
| 2    | SPT1-02, SPT2-02, SPT1-03, SPT1-04, SPT2-06, SPT1-06 | 6 Opus           | Every Sports API on the new tables, filing, file regions, sync                |
| 3    | SPT1-05, SPT1-07, SPT2-04, SPT4-01, SPT4-02          | 1 Opus, 4 Sonnet | Pages, the import card, search and Stats on wave 2's APIs                     |
| 4    | SPT0-02, SPT4-03                                     | 1 Opus, 1 Sonnet | Sports can be turned on once its pages exist; schedules from `.ics`           |
| 5    | SPT3-02 then SPT3-04 (starts after 272 commits)      | 2 Opus           | Needs the spike's go. Face schema, worker, consent, guards and delete         |
| 6    | SPT3-03                                              | 1 Opus           | Suggestions, clusters, confirm and reject on stored faces                     |
| 7    | SPT3-05                                              | 1 Sonnet         | Face UI on SPT3-03's routes                                                   |
| 8    | SPT5-01                                              | 1 Opus           | Verification of the whole phase                                               |

23 tasks. After wave 4 Sports is complete without faces and can ship in a release; waves 5 to 7 ship together in a
later release, never in part (no face rows exist on a user's machine before SPT3-04's guards are on main).

---

## Wave 1: the import API, the schema, hidden plumbing, the roster files and the spike

### SPT2-05 Facet tags in the public import API (migration 270)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M. **Hand-off:** tell the Preen session on ship (above).
- **Files:** `packages/data-pipeline/migrations/270_capture_tag_sources.sql` (new),
  `packages/data-pipeline/src/migration270.integration.test.ts` (new); `packages/shared/src/facetTags.ts` (new:
  `FACET_KEYS = ["Event","Team","Player","Number","Car","Make","Model","Class"]`, `parseFacetTag`, `facetTag`,
  value rules), exported from `packages/shared/src/index.ts`; `apps/api/src/captures/tagSources.ts` (new:
  `applySourceTags(db, userId, captureId, source, tags)`, `userTookTags`, `userRejectedTags`);
  `apps/api/src/imports/tagsRoutes.ts` (new, `POST /imports/v1/tags`, registered from `imports/folderRoutes.ts`
  beside `identifyRoutes`); `apps/api/src/imports/folderRoutes.ts` (`domain` and per-file `tags` on
  `POST /imports/v1/folders`); `apps/api/src/library/routes.ts` (`AppImport` gains `tags` and `domain`, applied in
  the `filed` callback at `:274`); `apps/api/src/library/reimport.ts` (folder import's `domain` as `forcedMode`);
  `apps/api/src/uploads/photo.ts` (`tags` multipart field, applied after the capture is created);
  `apps/api/src/captures/tags.ts` (user edits take ownership); `apps/api/src/integrations/openapi.ts` (`OPS` text
  for the new route and fields); tests.
- **What changes:**
  - 270: `capture_tag_sources (capture_id uuid NOT NULL REFERENCES captures_all ON DELETE CASCADE, user_id uuid NOT
NULL REFERENCES users ON DELETE CASCADE, tag text NOT NULL, source text NOT NULL, state text NOT NULL CHECK
(state IN ('confirmed','suggested','rejected')), region real[] NULL CHECK (region IS NULL OR
array_length(region, 1) = 4), updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (capture_id, source,
tag))`, index on `(user_id, source)`. A statement trigger touches `captures_all.updated_at` for the captures
    whose rows changed, so the set rides with the capture in sync (open decision 2, SPT1-06).
  - Request and answer exactly as the product plan's SPT2-05 ("Request", "Tags with a folder import", "Source",
    "Confirmed", "Suggested", "Same-source replace", "The user wins", "Answer"). Source is `app:<plugin_id>` for a
    paired app's key (migration 162) or `key:<api key id>`, read from the key, never the body. Matching for
    `{ path, takenAt? }` reuses `liferPhotosNamed`, `photoIndex` and `matchPhoto` from `imports/identifyRoutes.ts`.
  - `domain` on the folder import: optional, one of the account's modes that isn't `wildlife` (Wildlife keeps its
    species matching), passed through `startFolderImport` to the reimport job's `forcedMode`, so a culling app can
    hand over a Sports card. Left out: today's behaviour.
  - The per-file `tags` map (relative path to a tags list, at most 5,000 files, same per-file limits) is kept on
    the `AppImport` and applied in `filed(relativePath, captureId)`, so tags never arrive before their photo; each
    file's tags are written in one transaction of their own as it is filed.
  - `captures/tags.ts`: `PATCH /captures/:id/tags` compares old and new lists: removed tags with source rows turn
    `rejected`, added or kept tags that had source rows lose them (the user's now). `PATCH /captures/tags` (bulk
    add) and `PATCH /captures/tags/rename` delete source rows of the tags they touch; `DELETE /captures/tags` turns
    them `rejected`. Confirmed tags still reach XMP through `syncCaptureXmpSidecarsLogged`, untouched.
- **Test:** every case in the product plan's SPT2-05 test list, on `lifer_test`; plus `domain=sports` on a folder
  import files the photos as Sports and `domain=wildlife` is a 400; a `tags` map entry for a file that was skipped
  adds nothing; a statement-trigger test that a suggested-only change moves `captures_all.updated_at`. The OpenAPI
  contract test pins the new route and fields; existing API key routes' schemas are unchanged.

### SPT1-01 Sports schema: seasons, events, teams, players, rosters (migration 271)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S. Commits after SPT2-05's migration is on main.
- **Files:** `packages/data-pipeline/migrations/271_sports.sql` (new),
  `packages/data-pipeline/src/migration271.integration.test.ts` (new); `packages/shared/src/sports.ts` (new: types,
  `SPORTS` list with English names, `defaultEventName`), exported from `packages/shared/src/index.ts`.
- **What changes:** the product plan's tables, in one migration because `event_teams` needs `teams`:
  - `seasons (id, user_id, sport, name, starts_on date NULL, ends_on date NULL, created_at, updated_at,
pushed_at, remote_updated_at)`, unique on `(user_id, sport, lower(name))`.
  - `sports_events (trip_id uuid PRIMARY KEY REFERENCES trips ON DELETE CASCADE, user_id, sport, season_id NULL
REFERENCES seasons ON DELETE SET NULL, starts_at NULL, ends_at NULL, venue NULL, lat NULL, lon NULL, score
NULL, updated_at, pushed_at, remote_updated_at)`; a trigger refuses a row whose trip isn't kind `event`, and a
    trigger on `trips` refuses changing a trip's kind away from `event` while it has a Sports row.
  - `teams (id, user_id, sport, name, short_name NULL, ...)`, `players (id, user_id, name, ...)`,
    `roster (team_id REFERENCES teams ON DELETE CASCADE, player_id REFERENCES players ON DELETE CASCADE, season_id
NULL REFERENCES seasons ON DELETE CASCADE, number text NULL, position text NULL)` with a unique index on
    `(team_id, player_id, COALESCE(season_id, '00000000-0000-0000-0000-000000000000'))`, and
    `event_teams (trip_id REFERENCES sports_events ON DELETE CASCADE, team_id REFERENCES teams ON DELETE CASCADE,
side NULL CHECK (side IN ('home','away')), PRIMARY KEY (trip_id, team_id))`.
  - Text limits as `168_saved_spots.sql` does (`char_length BETWEEN 1 AND 500`). `sync_touch_updated_at()` triggers
    and `*_tombstone()` triggers like `saved_spots`; `sync_tombstones_kind_check` (last set in
    `203_species_lists.sql:70`) gains `season`, `sports_event`, `team`, `player`, `roster`, `event_team`.
  - No column on `captures_all`; the capture views are untouched.
- **Test:** migrate a seeded `lifer_test` from 270: `captures` hash unchanged, view-columns guard passes; a Sports row
  on a trip of kind `trip` is refused and so is turning its trip into a `trip`; deleting the trip deletes its Sports
  and `event_teams` rows and leaves its photos with no trip; a player on two teams in two seasons; deleting a team
  keeps its players and every tag; each delete leaves a tombstone of the right kind.

### SPT0-01 Sports plumbing, still hidden

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/lib/modes.ts` (`importModeFor`, `:83`); `apps/api/src/library/setAside.ts` (`:222`),
  `apps/api/src/integrations/immich/sync.ts` (`:261`, `:352`), `apps/api/src/library/reimport.ts` (`:458`, `:490`):
  `forcedMode` types widen from `"general"` to `Exclude<Mode, "wildlife">` where they are narrower;
  `apps/web/src/modes/registry.ts` (a `sports` entry: home `/sports`, items `events`, `teams`, `library`, `map`,
  `albums`, `stats`, `review`; owns `/sports`); `NavItem` gains `events` and `teams`, rendered in
  `apps/web/src/components/AppSidebar.tsx` and `AppNav.tsx` with `ICONS.sports` and a new `ICONS.team`;
  `apps/web/src/locales/en.json` (`nav.events`, `nav.teams`); tests.
- **What changes:** everything Sports needs before its pages, with no way to switch it on yet (`BUILT_MODES` in
  `settings/modesRoutes.ts:16` is untouched until SPT0-02). `importModeFor` returns `sports` for an account whose
  only mode is Sports, never otherwise. The set-aside choice can file a photo as Sports. A static test checks no
  file under `apps/web/src/pages/sports/` or `apps/api/src/sports/` calls `appBuild()` (open decision 1).
- **Test:** `importModeFor` for `{sports}`, `{general,sports}` and `{wildlife,sports}` with each outcome;
  `AppSidebar.modes.test.tsx` and `AppNav.modes.test.tsx` gain a `{general,sports}` case showing Events and Teams
  in the Sports view only; Lifer's sidebar snapshot unchanged.

### SPT2-03 Roster files: read and write both formats

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (file parsing at a trust boundary). **Size:** S.
- **Files:** `apps/api/src/sports/rosterFiles.ts` (new), `apps/api/src/sports/rosterFiles.test.ts` (new),
  `apps/api/src/sports/__fixtures__/` (invented rosters).
- **What changes:** pure functions, no database: `parseRoster(text, format)` for pasted `number name` lines, a Photo
  Mechanic code replacement file (tab-separated code and text, UTF-8, an optional BOM) and a CSV with a header row
  `number,name,team,season` (quoted fields, commas and quotes inside quotes); answers rows plus per-line problems
  (duplicate number in one team and season, missing name, a line over 500 characters) without throwing.
  `formatRoster(rows, format)` writes both file formats. At most 5,000 lines and 1 MB in, checked first.
- **Test:** fixtures with tabs, BOMs, CRLF, quoted commas, duplicate numbers, a team column naming two teams, 300
  lines and a 5,001-line file (refused); export then parse round-trips both formats byte for byte.

### SPT3-01 Face model spike

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** a script in the session scratchpad only; findings into this plan's "SPT3-01 findings" section (a short
  addition, `git add -p`).
- **What changes:** YuNet and AuraFace `glintr100.onnx` in `onnxruntime-node` (the version the inference worker
  already loads) on macOS, Windows and Linux CI runners: YuNet output decoding, alignment, ms per face on CPU and on
  the provider `apps/api/src/species/accelerationSelect.ts` picks, peak memory, and an fp16 export of AuraFace (size and agreement with
  fp32 on the same faces). Licence files and model cards checked again, and the exact files to mirror listed with
  SHA-256. Accuracy waits for open decision 5: about 200 frames the owner copies into a scratch folder with a CSV of
  names; the script reads only that folder. Go or no-go is recorded here before SPT3-02 starts.
- **Test:** the numbers, and a written go or no-go with the threshold to start from.

#### SPT3-01 findings (2026-12-24)

**Verdict: licences GO, speed GO (macOS only). Accuracy pending the owner's frames; SPT3-02 waits for it.**

Licences, checked at the source:

- YuNet: `opencv/opencv_zoo` `models/face_detection_yunet/LICENSE` is MIT (Copyright 2020 Shiqi Yu); the README says
  every file in that folder is MIT. Upstream trained on WIDER FACE; the weights' licence is MIT, the dataset terms were
  not reviewed (same posture as AuraFace's training data).
- AuraFace: Hugging Face `fal/AuraFace-v1`, card `license: apache-2.0`, `LICENSE.md` is Apache 2.0, card says trained
  on "commercially and publicly available data" for commercial use. The same repo also holds InsightFace files
  (`scrfd_10g_bnkps.onnx`, `1k3d68.onnx`, `2d106det.onnx`, `genderage.onnx`): never mirror those.

Files to mirror (both SHA-256 match upstream's LFS pointers):

| File                                 | Bytes       | SHA-256                                                            |
| ------------------------------------ | ----------- | ------------------------------------------------------------------ |
| `face_detection_yunet_2023mar.onnx`  | 232,589     | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` |
| `glintr100.onnx` (AuraFace v1, fp32) | 260,694,151 | `a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60` |

Model shapes for SPT3-02: YuNet input `input` 1 x 3 x 640 x 640 fixed, BGR 0 to 255 unnormalised; outputs
`cls_`, `obj_`, `bbox_`, `kps_` at strides 8, 16, 32; score `sqrt(cls * obj)`, box centre `(col + dx) * s`, size
`exp(dw) * s`, landmarks `(col + kx) * s`, then NMS at IoU 0.3. AuraFace input `data` N x 3 x 112 x 112, RGB,
`(x - 127.5) / 127.5` (no Sub or Mul at the graph's start), output 512 floats, L2-normalise. Own Umeyama
alignment onto the ArcFace template recovered a known similarity to 7e-14 px.

Speed and memory on an M4 Mac, `onnxruntime-node` 1.30.0, public-domain portraits (4 images, 6 faces). The machine
was under heavy shared load (load average about 75), so the CPU figures are an upper bound:

| AuraFace | Provider | YuNet ms / image | AuraFace ms / face | Peak RSS | Cosine vs fp32 CPU (min) |
| -------- | -------- | ---------------- | ------------------ | -------- | ------------------------ |
| fp32     | CPU      | 8 to 53          | 189 to 473         | 580 MB   | 1                        |
| fp32     | Core ML  | 5                | 15                 | 1,050 MB | 1.00000                  |
| fp32     | WebGPU   | 14               | 31                 | 535 MB   | 1.00000                  |
| fp16     | CPU      | 8 to 44          | 188 to 514         | 600 MB   | 0.99998                  |
| fp16     | Core ML  | 7                | 5                  | 350 MB   | 0.99997                  |
| fp16     | WebGPU   | 11               | 26                 | 430 MB   | 0.99959                  |

- fp16 export (`onnxconverter_common`, io kept fp32) is 130,399,718 bytes, half the size, with no measurable loss.
  Recommend mirroring the fp32 file for the CPU and an fp16 copy as the GPU file, like the CLIP models do. Every
  GPU result clears `accelerationSelect.ts`'s 0.999 agreement bar.
- Even on a loaded CPU, a 30-face game costs seconds per photo at worst, fine for a background job.
- Detection: 6 of 7 faces found at score 0.8 (the fourth astronaut in a group shot scored under it). Same person
  across 8 years: cosine 0.64; different people: 0.11.
- **Risk for SPT3-02:** the 2023mar file only takes 640 x 640, so a whole frame is shrunk to 640 and "40 px on the
  preview" means about 375 px in a 6,000 px original. Wide game shots will lose most faces. Either tile the preview
  (640 tiles with overlap) or use the same folder's MIT `face_detection_yunet_2026may.onnx` (dynamic size; not
  downloaded or checked here). Owner's call before SPT3-02.
- Not run: Windows and Linux CI runners (needs a pushed workflow), and DirectML and CUDA.

Accuracy check, the owner's part (about 30 minutes):

1. Copy about 200 frames (JPEGs or previews) from 3 or 4 games into a new folder, `~/face-spike`. Aim for 15 to 25
   players, at least 3 frames each, mixed close, mid and side views.
2. In that folder make `labels.csv` with a `file,name` header and one row per frame naming the player whose face is
   the largest in it. Initials are fine.
3. Ask Claude to "run the SPT3-01 accuracy check on ~/face-spike". It downloads the two files above to its
   scratchpad (checksums checked), runs the spike script with `LABELS=~/face-spike/labels.csv` (reads only that
   folder, writes nothing, stores no crops), records the numbers here and deletes the models. Delete the folder
   afterwards.

Go for SPT3-02 if leave-one-out top-1 is at least 0.90 and some cosine threshold wrongly matches at most 1% of
different-player pairs while finding at least 70% of same-player pairs; that threshold (expected 0.4 to 0.5) is
SPT3-03's starting point.

---

## Wave 2: every Sports API, filing, file regions and sync

### SPT1-02 Events and seasons API

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/sports/events.ts`, `apps/api/src/sports/routes.ts` (new; registered in
  `apps/api/src/apiRoutes.ts`), using the types in `packages/shared/src/sports.ts`; tests.
- **What changes:** CRUD for seasons and for an event's Sports facts (`GET /sports/events` paged by season and date,
  `GET /sports/events/:id`, `POST /sports/events` which creates the trip of kind `event` through the trips code and
  its `sports_events` row in one transaction, `PATCH`, `DELETE`); assign, merge and split call
  `trips/membership.ts` (`POST /trips/:id/captures`, `/captures/remove`) so filing, covers and Undo behave as for any
  trip; the season is picked from the event's date and sport, or a year season is made (open decision 4). All
  routes `requireAuth` except reads a paired app may need later (none now). `/sports` joins `VIEW_MODE_PATHS` in
  `packages/shared/src/modes.ts` only if a route reads captures across modes (it doesn't today: every Sports read
  is Sports-only).
- **Test:** route integration tests per action, each with Undo; 500 events page in under 200 ms on `lifer_test`;
  a second account sees none of the first's events.

### SPT2-02 Teams, players, rosters and tag writing

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/sports/teams.ts`, `apps/api/src/sports/teamsRoutes.ts` (new; registered in
  `apiRoutes.ts`), roster import and export routes using SPT2-03's module; `apps/api/src/captures/tags.ts` (a
  `renameTagTx(db, userId, from, to)` extracted from the rename route at `:125` so Sports can call it inside its own
  transaction); tests.
- **What changes:** apply a team or player to photos writes `Team|<name>`, `Player|<name>` and, from the roster,
  `Number|<n>` (and the player's team for that season unless the photo has a team), through the same SQL the bulk
  add uses, then `syncFilesInBackground`; rename and delete keep tags and tables in step in one transaction; a
  `Player|` tag with no player row creates the player on first read (risk 6). Roster import previews first
  (`POST /sports/teams/:id/roster/preview`), then saves; export answers a file download in either format.
- **Test:** apply, rename and delete with Undo; a managed file's XMP carries `Player|Sam Lee` after a rename;
  importing a 300-line roster then exporting it gives the same bytes; a duplicate-number preview names the lines.

### SPT1-03 Event grouping on import (API)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/trips/tripFit.ts` (extended, not copied), `apps/api/src/trips/tripFit.test.ts`,
  `apps/api/src/trips/membership.ts` (`POST /trips/import-suggestions`, `:210`); tests.
- **What changes:** `TripFacts` gains `kind`, `startsAt`, `endsAt` and a venue point; for a Sports event the
  constants are `EVENT_MARGIN_MS` (30 minutes) and `EVENT_NEAR_KM` (2) instead of a day and 100 km. A new pure
  `splitIntoEvents(photos)` sorts by capture time (camera clock fix applied), starts a group at a gap over 90 minutes
  or a GPS jump over 2 km, and joins a group under 10 photos to a neighbour within 3 hours. The request gains an
  optional `mode`; with `sports`, the answer also lists `newEvents` (span, count, venue guess, sport and teams from
  the last event at that venue). Nothing is ever assigned without a click. Wildlife and General answers are
  byte-identical (snapshot).
- **Test:** unit tests on fixed times and places: two games in one park, a meet with a lunch gap, a clock offset, a
  two-day meet with no gap; existing `tripFit.test.ts` passes unedited.

### SPT1-04 Folder tokens and the Sports layout

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `packages/shared/src/folderPattern.ts` (`PATTERN_TOKENS` gains `season` and `sport`; `PhotoFacts`
  gains `season?` and `sport?`; `FREE_TEXT` gains both), `packages/shared/src/folderLayout.ts`
  (`MODE_FILING_PRESETS.sports`), the facts loaders in `apps/api/src/uploads/managedFolders.ts` (`:509`) and
  `apps/api/src/uploads/templateVars.ts` (`captureFacts`, `:130`) join `sports_events` and `seasons`; tests.
- **What changes:** the Sports preset is `["fixed:Sports", "name:{season}", "name:{date} {event}"]` with an `other`
  branch `["fixed:Sports", "name:{season?}", "name:{date}"]` (a photo with no event yet). Joining or leaving an event
  already re-files through `refileCapture` (`managedFolders.ts:717`) as a trip change does; a season rename re-files
  its events' photos through `refileCaptures` (`reorganizeOriginals.ts:392`) as a background job.
- **Test:** `folderPattern.test.ts` and `folderLayout.test.ts` cases for both tokens, an empty season and a
  200-character event name; integration: a photo joins an event and its RAW, edit and sidecar move together,
  verified by hash; Wildlife and General presets unchanged.

### SPT2-06 Face regions from files and Lightroom

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/uploads/exif.ts` (a `readFaceRegions(tags, orientation)` beside the keyword reader at
  `:292`), `apps/api/src/integrations/lightroom/catalog.ts` (People keywords and face boxes, beside the
  `AgLibraryKeyword` read at `:582`), `apps/api/src/captures/tagSources.ts` (internal sources `file` and
  `lightroom`); tests and fixtures.
- **What changes:** as the product plan's SPT2-06: on a Sports photo, MWG `Face` regions with a name become
  confirmed `Player|<Name>` tags with their region, converted from centre-based to top-left, scaled by
  `AppliedToDimensions` and turned upright by EXIF orientation. A short check of Lightroom's catalogue tables
  (`AgLibraryFace` and the keyword link) comes first and is noted in the code. No embedding is ever computed from a
  region. Other modes keep the names as plain tags, as today.
- **Test:** fixtures written by Lightroom, digiKam and Photo Mechanic (invented names, synthetic images) give the
  right names and boxes, including orientations 6 and 8; a region with no name adds nothing; a re-read after a
  rename in the file replaces only that source's tag.

### SPT1-06 Sports facts and tag sources in sync

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/sync/library.ts` (field lists and row writers for `seasons`, `sportsEvents`, `teams`,
  `players`, `roster`, `eventTeams`, beside `albums`, `trips` and `savedSpots`), `apps/api/src/sync/changes.ts`
  (`captureFields.tagSources`, optional), `apps/api/src/sync/push.ts`, `pushServer.ts`, `mirror.ts`,
  `apps/api/src/lib/health.ts` (`SYNC_PROTOCOL` 4 to 5); tests.
- **What changes:** the Sports tables sync like trips (version, conflict rule, tombstones). A capture's tag sources
  travel as a set and replace the receiver's set for that capture (open decision 2). A protocol-4 server gets
  neither: Beaver holds Sports facts back from it, photos and their tags still go, and Settings > Server says so in
  one line, as protocol 3 did for 2. `faces`, `face_not_player` and `face_scopes` are never added here.
- **Test:** round trip between two `lifer_test` databases: an event with teams, a roster across seasons, a tag
  source set, deletes of each kind; a protocol-4 peer gets no Sports rows and no failure.

---

## Wave 3: pages, the import card, search and Stats

### SPT1-05 Events and Event pages

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (data loading). **Size:** M.
- **Files:** `apps/web/src/pages/sports/EventsPage.tsx`, `EventPage.tsx` (new, lazy in `apps/web/src/App.tsx`),
  `apps/web/src/pages/sports/useSportsEvents.ts`; `en.json`; tests.
- **What changes:** Events (the Sports home): seasons as sections, newest first; each event a `MediaCard` with
  cover, date, venue, teams, score and count. Event: its photos in `PhotoGrid`, a teams and players strip with
  counts (click to filter), edit details in a `SidePanel`, merge and split with Undo. The face strip and per-event
  opt-in come in SPT3-05.
- **UX rules:** C3, C10, C11, P1, P3, S6, S7, S8, L10, N1, F3, F7.
- **Test:** Playwright with 500 events and 200-character names; empty state with one action ("Import photos");
  offline state; screenshot HIG review.

### SPT1-07 New-event card on Import

- **Model:** Sonnet 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/web/src/components/importReview/ImportTripNote.tsx`, `apps/web/src/components/PhotoImportRows.tsx`;
  `en.json`; tests.
- **What changes:** in the Sports view, Import shows "New event: Sat 14 Mar, Riverside Park, 412 photos" per
  `newEvents` group from SPT1-03, with sport, season and teams prefilled; Accept, rename, merge with the next, split
  at a photo; accepting creates the event (SPT1-02) and imports with its `tripId`, as a trip offer does today. One
  Undo covers the step.
- **UX rules:** D5, A5, F1, F7, W8, W13.
- **Test:** Playwright: import, accept, rename, split, Undo; General and Wildlife Import pages unchanged.

### SPT2-04 Teams and Player pages, roster picker and typed codes

- **Model:** Sonnet 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/web/src/pages/sports/TeamsPage.tsx`, `PlayerPage.tsx` (new, lazy); `apps/web/src/components/
TagEditor.tsx` (extended: an optional `suggest` source and `expand` hook, unused outside Sports);
  `apps/web/src/pages/sports/rosterCodes.ts` (`=23=` and `#23` expansion); `en.json`; tests.
- **What changes:** Teams: teams by sport, roster per season, import (file picker, preview, save) and export.
  Player: every photo across events by season, numbers and teams over time. In any Sports grid the tag editor offers
  roster names and `#23` within the event's teams first; `=23=` expands to the player, their `Number|` tag and team.
- **UX rules:** C1, C2, D7, M4, Q2, S7, S8, S11.
- **Test:** Playwright: tag a selection by number and by `=23=`; a 300-player roster; long names wrap; the tag
  editor outside Sports behaves exactly as before.

### SPT4-01 Search chips for Sports

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/gallery/routes.ts` (a `facet` filter beside `tag` at `:264`, AND across facet keys and OR
  within one, plus `season` and `sport` through `sports_events`), `apps/web/src/pages/gallery/useGalleryFilters.ts`,
  `useGalleryFacets.ts`, `PinnedFilters.tsx`; tests.
- **What changes:** chips for event, season, sport, team, player and number; `#23` narrows to a team when one is
  chosen. Tags from a culling app search like typed ones. Free text keeps combining with CLIP search.
- **UX rules:** Q1, Q2, Q4, A2.
- **Test:** gallery integration: Player AND Team narrows, two players widen; `tag` filter behaviour unchanged.

### SPT4-02 Sports in Stats

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (loaders). **Size:** S.
- **Files:** `apps/api/src/stats/` (a Sports loader beside MOD-2's core loaders), `apps/web/src/pages/StatsPage.tsx`
  (a Sports section shown in the Sports view); tests.
- **What changes:** photos per event, per player and per season, top 20 with a "Show all" list (UX S11).
- **UX rules:** S5, S7, L1.
- **Test:** loader integration on a seeded Sports account; Wildlife Stats snapshot unchanged.

---

## Wave 4: turn Sports on, and schedules

### SPT0-02 Turn Sports on in Beaver

- **Model:** Sonnet 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/settings/modesRoutes.ts` (`BUILT_MODES` gains `sports`),
  `apps/web/src/pages/settings/ModesSettings.tsx` (`ROWS`, `:18`), `apps/web/src/pages/onboarding/ModesStep.tsx`
  (`FIRST_RUN_MODES`), `en.json` (`settings.modes.sports`: one line, "Games and meets, filed by event, with teams and
  players"); the CI mode sets from MOD3-15 gain `{general,sports}`; tests.
- **What changes:** Settings > Modes and first run offer Sports. Turning it on starts nothing heavy (no download
  until faces are opted in); turning it off deletes nothing and offers Undo.
- **UX rules:** W5, W9, F3.
- **Test:** `ModesSettings.test.tsx`, `OnboardingBeaver.test.tsx` and `modesRoutes` tests for Sports; Lifer's
  build still answers 404 on `PUT /settings/modes`.

### SPT4-03 Season schedule from a calendar file

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/api/src/sports/icsFile.ts` (new, a small reader for `VEVENT` `DTSTART`, `DTEND`, `SUMMARY`,
  `LOCATION`, folded lines and time zones; no new dependency), `apps/api/src/sports/routes.ts` (preview and
  save), a button on `EventsPage.tsx`; tests.
- **What changes:** a league's `.ics` pre-creates events (name from `SUMMARY`, venue from `LOCATION`, `starts_at` and
  `ends_at`), previewed first, saved as a background job; imports then match them (SPT1-03 step 1). At most 2,000
  events and 2 MB per file.
- **Test:** fixtures from three calendar apps (invented leagues), a recurring event, a DST change; a re-import
  doesn't duplicate (matched on start and name).

---

## Wave 5: faces, stored safely

Starts only after SPT3-01 records a go. SPT3-02 commits migration 272 first; SPT3-04 starts on that commit.

### SPT3-02 Faces schema and the face worker (migration 272)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `packages/data-pipeline/migrations/272_faces.sql` (new),
  `packages/data-pipeline/src/migration272.integration.test.ts` (new); `packages/core/src/faces/detect.ts`,
  `align.ts`, `embed.ts`, `faceModels.ts` (download, is-it-there, release, modelled on
  `packages/core/src/species/sceneModel.ts`), their tests; `packages/core/src/species/inferenceWorker.ts` (an
  `op: "faces"` request beside `op: "scene"`), `packages/core/src/species/inference.ts` (`analyzeFaces`, priority
  `background`); `packages/core/src/config.ts` (two model URLs on the `models` release),
  `packages/core/src/species/modelChecksums.ts`; `apps/api/src/sports/faceScan.ts` (the job, `createJob`, resumable);
  `apps/api/src/settings/assets.ts` (face models' status and download, only reachable once a scope exists);
  `THIRD_PARTY_NOTICES.md` (YuNet MIT, AuraFace Apache 2.0, with links).
- **What changes:**
  - 272: `faces (id, user_id, capture_id REFERENCES captures_all ON DELETE CASCADE, box real[4], landmarks
real[10], score real, embedding real[] NOT NULL CHECK (array_length(embedding, 1) = 512), model text NOT NULL,
player_id NULL REFERENCES players ON DELETE SET NULL, state text NOT NULL CHECK (state IN
('suggested','confirmed','rejected','unknown')), created_at)`, index on `(user_id, player_id)` and
    `(user_id, capture_id)`; `face_not_player (face_id REFERENCES faces ON DELETE CASCADE, player_id REFERENCES
players ON DELETE CASCADE, PRIMARY KEY (face_id, player_id))`; `face_scopes (id, user_id, trip_id NULL
REFERENCES trips ON DELETE CASCADE, team_id NULL REFERENCES teams ON DELETE CASCADE, season_id NULL REFERENCES
seasons ON DELETE CASCADE, created_at, CHECK ((trip_id IS NULL) <> (team_id IS NULL)))`; `users.face_consent_at
timestamptz NULL`. No sync triggers, no tombstones.
  - The pipeline as the product plan's: YuNet on the preview (faces at least 40 px, score over 0.8), five landmarks
    to the 112 x 112 template with our own similarity transform, AuraFace to 512 numbers, L2-normalised. The job
    scans only `domain = 'sports'` photos covered by a scope, newest event first, skips photos already scanned with
    the same `model`, pauses while the user imports, and shows progress on the event and in the jobs tray.
  - The models download when the first scope is created (SPT3-04), never at install or mode switch.
  - A test pins the model manifest: only the two file names, only MIT or Apache-2.0, checksums present, and no URL
    outside Lifer's release host.
- **Test:** alignment unit tests (known landmarks to the template within 0.5 px); a synthetic fixture gives the
  expected face count and a stable embedding (cosine 0.999 between two runs); nothing runs for an event without a
  scope, for a General photo or in a Lifer build; the job resumes after a restart without rescanning.

### SPT3-04 Consent, privacy guards and delete

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S. Starts after 272 is on main.
- **Files:** `apps/api/src/sports/faceScopes.ts`, `apps/api/src/sports/faceRoutes.ts` (new, every route
  `requireAuth`), `apps/api/src/sports/faceGuard.test.ts` (new, the static guard), guard tests beside the code they
  watch: `apps/api/src/sync/routes.integration.test.ts`, `apps/api/src/shares/routes.integration.test.ts`,
  `apps/api/src/userdata/routes.integration.test.ts`, `apps/api/src/crashReports/routes.integration.test.ts`,
  `apps/api/src/companion/phoneLibrary.integration.test.ts`, `apps/api/src/apiRoutes.test.ts`.
- **What changes:** exactly [Face data: consent, storage, deletion](#face-data-consent-storage-deletion): create and
  remove a scope (removing deletes the faces no other scope covers), record `face_consent_at`, delete all (then a
  `VACUUM faces` job), forget a player's faces, face thumbnails cut on request with `no-store`. Nothing here returns
  an embedding.
- **Test:** the static guard; with face rows present, no sync page, push, share, portfolio, user data export, phone
  payload or crash report contains a face row, a box or an embedding; every `/sports/faces` route answers 401 to an
  API key with every scope and is absent from `buildOpenApi(routes)` without `internal`; a second account never
  sees or changes the first's faces or scopes; removing a scope leaves zero faces for photos only it covered and
  keeps those another scope covers; delete-all leaves zero rows in all three tables and starts the vacuum job.

---

## Wave 6: suggestions

### SPT3-03 Suggestions, clusters, confirm and reject

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/api/src/sports/faceSuggest.ts` (new), routes added to `apps/api/src/sports/faceRoutes.ts`; tests.
- **What changes:** each new face is compared with the confirmed faces of players on the event's teams first, then
  every player; above the spike's threshold it becomes `suggested` for that player, never a tag. Unknown faces
  cluster (greedy cosine clustering, capped per event, computed in the job, stored as nothing but `state` and a
  cluster key in the answer). Confirm applies the player through SPT2-02 (a user-owned tag) and marks the face
  confirmed; reject adds `face_not_player`. Burst carry-over is computed when answering, not stored: frames within
  2 seconds of a confirmed or suggested face, with CLIP similarity over the same bar `nearDuplicate.ts` uses, are
  offered as "from the burst". A name-only `suggestedPlayers(captureId)` serves LRM's Identify.
- **Test:** synthetic embeddings for threshold and ordering (team players first); confirm then Undo removes the tag
  and keeps the face; reject is never offered again; 2,000 faces in 300 clusters answer in under 300 ms.

---

## Wave 7: the face UI

### SPT3-05 Review Players, the Event face strip and Settings

- **Model:** Sonnet 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/web/src/pages/ReviewPage.tsx` (a Players section in the Sports view only, beside the
  `wildlife &&` sections at `:573`), `apps/web/src/pages/review/ReviewPlayers.tsx` (new); `EventPage.tsx` (face strip
  and the per-event switch), `TeamsPage.tsx` (the per-roster switch); `apps/web/src/pages/settings/SportsSettings.tsx`
  (new: Face recognition with the help `InfoTip`, the models' download state, Delete all face data); `en.json`;
  tests.
- **What changes:** the consent dialog on the first opt-in; "N faces to name" on an event; clusters named one at a
  time with Undo; suggestions shown as suggestions, never as tags; confirmed tags never come back for review.
  Everything runs in the background; no spinner blocks the page (UX F2).
- **UX rules:** M10, M11, F2, F4, F7, W1, W3, W6, S7, A1.
- **Test:** Playwright with 2,000 unnamed faces in 300 clusters; naming a cluster is one action with Undo; opting an
  event out empties its strip; delete-all from Settings, then the strip shows the opt-in again.

---

## Wave 8: verification

### SPT5-01 Prove Lifer is unchanged and Sports works end to end

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **What it checks:** the "How we know Lifer is unchanged" bar above; a Beaver `{general,sports}` first run, a card
  imported into Sports, events offered and accepted, files at `Sports/2026/2026-03-14 Riverside Lions v Tigers`,
  roster import, tagging by `=23=`, a culling app's tags through SPT2-05, search by player and team, sync to a
  server and back; then faces opted in for one event, suggestions named, the event opted out, delete-all, and a
  database inspection showing zero face rows. Reads every face path once more against the privacy section and
  records anything found as a task here, not a silent fix.

---

## Risks

1. **Faces in sports are hard** (helmets, caps, blur, distance). The spike measures before the build; team
   narrowing and burst carry-over help; the feature only ever suggests.
2. **A 261 MB download.** Only on the first opt-in; fp16 if the spike shows no loss.
3. **Wrong grouping at tournaments.** Only suggestions; merge and split are one click with Undo.
4. **Biometric data about children.** Off by default, opt-in per event or roster on each computer, local only,
   never synced or sent, deletable, guarded by a static test and route tests.
5. **Training-data provenance** of YuNet and AuraFace (licences clean, datasets not fully documented). Accepted by
   the owner on 2026-12-23, as for BioCLIP 2.
6. **Tags and tables drifting.** Tags win; a `Player|` tag with no player row creates the player.
7. **A culling app sends junk.** Fixed keys, value limits, per-photo and per-request caps; same-source replace and
   user removal clean it up.
8. **Shared files with MOD-6.** Both edit the mode lists and the folder tokens; `git add -p` and one stabilise pass.
