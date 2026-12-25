# Sports mode: events first, players by face

Status: plan, 2026-12-23, reworked 2026-12-24 for the split with a culling app. No code changed. Task prefix
`SPT`. Builds on
[One archive app with modes](./modular-photo-apps.md) and [MOD-1](./mod-1-implementation.md). The Lightroom side is
in [Lightroom in every mode](./lightroom-all-modes.md).

## Goal

A sports photographer (parent at youth games, club shooter, pro covering a league) imports a card and Lifer:

- groups the photos into **events** (one game, race or meet) from time and place, and asks before saving;
- files the originals as `Sports/<season>/<date> <event>` across drives, like every other mode;
- lets them tag **teams and players** like tags, with rosters to pick from and typed number codes;
- keeps the team, player and number tags a culling app already confirmed, sent through the public import API;
- **suggests players by face** in the background, on this computer only, and never writes a suggestion anywhere
  until confirmed;
- finds "every photo of Sam this season" in one search, across years.

Owner decisions (2026-12-23), settled: one combined app with modes; Sports is organised events first; teams and
players are tags; players are suggested by face recognition; Lightroom works in every mode.

Owner decision (2026-12-24): fast identification at cull time (numbers, teams, players by face against a roster)
belongs to the culling app. The archive stores, searches and browses those tags across years, and keeps a simpler
ID of its own so it works fully with no culling app. See [Split with a culling app](#split-with-a-culling-app).

**Scope test.** Fits the archive goal: no third party files sports RAWs by event and links them to players. Photo
Mechanic code replacement covers number-to-name text but not faces or filing; Lightroom has no face matching for
sports and its People view is per catalogue. Immich has faces but no events, rosters or RAW handling. Not in scope:
live scoring, team schedules from leagues, selling photos, galleries for parents, jersey-number OCR and any
other at-cull speed work (the culling app's job, decision 6).

## Split with a culling app

The modes plan already keeps Preen separate ([Preen in the family](./modular-photo-apps.md#preen-in-the-family)):
it sends keepers through the public import API and never reads the archive's database. From 2026-12-24 it also
does the fast sports ID while culling. In anything user-facing, and in all Lifer code, this is only "a culling app
sending tags through the public import API"; the archive must not depend on it.

| Job                                                            | Culling app                  | Archive (Lifer, Beaver)                               |
| -------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------- |
| Jersey and race number reading (OCR)                           | Yes                          | No. Typed codes and roster picks instead              |
| Players by face against a roster, at cull speed                | Yes, its own models          | Slower background suggestions (SPT-3), its own models |
| Teams from kit colours                                         | Yes                          | No                                                    |
| Events, seasons, filing by event                               | No                           | Yes (SPT-1)                                           |
| Rosters                                                        | Imports and exports the same | Imports and exports both formats (SPT2-03)            |
| Tagging by hand: roster picker, `#23`, typed code replacements | Its own                      | Yes (SPT2-04)                                         |
| Storing, searching, browsing tags across years; XMP; Lightroom | No                           | Yes                                                   |
| Reading MWG face regions from files and Lightroom              | n/a                          | Yes, as confirmed players (SPT2-06)                   |

**The tag contract** (agreed with the culling app; part of the versioned public contract, so additions get a
contract test and nothing breaks):

- **Facet tags `Facet|Value`** with a fixed list of English keys: `Event`, `Team`, `Player`, `Number`, `Car`,
  `Make`, `Model`, `Class`. Values are free text. `Number` is a jersey number and stays separate from `Player`;
  `Car` is a vehicle's race number (Vehicles uses it).
- **Stored in `captures_all.tags`** as today, written to XMP `lr:hierarchicalSubject` with the leaf in flat
  `dc:subject`.
- **Only confirmed tags go into XMP.** Suggestions travel only in the import API's tag list, never in a file.
- **Rosters** move between apps as files: the Photo Mechanic code replacement file (tab-separated code and text,
  UTF-8) and a CSV with a header row `number,name,team,season`.
- **Face embeddings never cross apps.** Each app keeps its own models and its own face data.
- **Same-source replace.** A re-send from one source replaces only that source's earlier tags on the photo, never
  the user's or another app's (SPT2-05).

## What Sports adds on top of General

Sports is General (MOD-2: Library, per-mode filing, versions, search, map, trips, albums, Publish) plus:

| Piece             | What it is                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------- |
| Events            | One game, race or meet: a trip of kind `event` plus sport, season, venue, teams, score. One per photo at most |
| Seasons           | A named span per sport ("2026 Spring"), used for filing and browsing                                          |
| Teams and players | Tags with a small roster behind them (number, position, season); applied as facet tags                        |
| Faces             | Background face suggestions for the archive: suggested as a player, confirmed by the user                     |
| Sports pages      | Events, Event, Teams, Player; a Players tab in Review                                                         |

### Events model (schema sketch)

**A Sports event is a trip of kind `event`** (decision 1, refined 2026-12-24). MOD-2 adds `trips.kind` (`trip` or
`event`, migration 243) for General's events, so Sports reuses it: the name, cover, membership
(`captures.trip_id`, one trip per photo), Albums listing, filing and sync already exist. A small table hangs off the
trip for what a trip can't hold. Because a photo has one trip, a Sports photo is in one event or none, and a
tournament is several events (one per game), never a trip holding events.

Migration numbers are written as "next free": take the next numbers above whatever main holds when the task starts
(244 once MOD2-01 lands).

- **Next free, `<n>_sports_events.sql`:**
  - `seasons (id, user_id, sport text, name text, starts_on date, ends_on date, updated_at, deleted_at)`.
  - `sports_events (trip_id uuid PRIMARY KEY REFERENCES trips ON DELETE CASCADE, user_id, sport text, season_id
NULL REFERENCES seasons ON DELETE SET NULL, starts_at timestamptz NULL, ends_at timestamptz NULL, venue text
NULL, lat NULL, lon NULL, score text NULL, updated_at, deleted_at)`, one row per trip of kind `event` that is a
    Sports event. `starts_at` and `ends_at` are for events entered ahead (a schedule) that have no photos yet;
    with photos, the span is the photos' own times, as trips work today. A CHECK trigger refuses a row whose trip
    is not kind `event`.
  - `event_teams (trip_id, team_id, side text NULL CHECK (side IN ('home','away')))`, several per event (a meet
    has many teams).
  - No new column on `captures_all`: an event's photos are its trip's photos, so the views stay as they are.
  - `updated_at` touch triggers and `sync_tombstones` rows like other synced tables, so Sports facts sync between
    the user's own instances beside the trips they hang off (desktop-server sync).
- **Next free + 1, `<n+1>_teams_players.sql`:**
  - `teams (id, user_id, sport, name, short_name NULL, updated_at, deleted_at)`.
  - `players (id, user_id, name, updated_at, deleted_at)`.
  - `roster (team_id, player_id, season_id NULL, number text NULL, position text NULL)`, so a player can change
    team or number between seasons.
- **Next free + 2, `<n+2>_faces.sql`** (SPT-3): see [Faces](#players-and-face-recognition).

**Teams and players as tags.** Applying a team or player writes a facet tag into `captures_all.tags` (migration
098), the same `Facet|Value` form smart tags and Vehicles use: `Team|Lions`, `Player|Sam Lee`. Tags stay the
source of truth for "what is in this photo", so search, XMP keywords, Lightroom and sync all work with no new path.
The tables only add what a tag can't hold: the number, the roster, the face. Renaming a player renames the tag
through the existing rename (`apps/api/src/captures/tags.ts:125`) in the same transaction. A jersey number is its
own tag, `Number|23`, beside the player, because numbers change between seasons and a culling app may read a
number before anyone knows the player. An `Event|` tag that arrives (from a culling app or a file) joins the
event of that name whose span holds the photo; with no match it is offered as a new event, as auto-grouping does.

### Filing layout default

- Default for Sports: `Sports/<season>/<date> <event>`, for example `Sports/2026 Spring/2026-03-14 Lions v Tigers`.
  Changeable per file kind, like every mode's rule (MOD-2's per-mode filing).
- New folder tokens in MOD-2's pattern language (`packages/shared/src/folderLayout.ts`): `{season}` and `{sport}`.
  `{event}` is MOD-2's own token, the trip's name when its kind is `event`, so a Sports event files with no new
  event token. A photo with no event yet files under `<season>/<date>` and moves when it joins one, through the
  filing queue (copy, verify, record, remove), the same `refileCapture` a trip change uses.
- No event name typed yet: the event's default name is `<date> <venue>` or `<date> <home> v <away>`.

### Event auto-grouping from time and place

On import (card, folder, watched folder, Lightroom send), Sports photos with no event are grouped and offered by
trip auto-grouping itself (`apps/api/src/trips/tripFit.ts`), with tighter constants for Sports events: it only
asks, the user decides. No separate event matcher.

1. **Match an existing event first.** A photo whose time falls in an event's span (plus 30 minutes either side,
   against a trip's one day) and, with GPS, within 2 km of its venue (against a trip's 100 km) joins that event's
   suggestion. This is how a season schedule entered ahead works (decision 5).
2. **Otherwise split by gaps.** Sort by capture time (with the camera clock fix applied); a new group starts at a
   gap over 90 minutes or a GPS jump over 2 km. A group under 10 photos joins its neighbour if within 3 hours.
3. **Offer it.** Import shows "New event: Sat 14 Mar, Riverside Park, 412 photos" with sport, season and teams
   prefilled from the last event at that venue. Accept, rename, merge with the next, or split at a photo. Undo
   covers the whole step.
4. **Tournaments and meets** become one event per game where gaps show it, grouped on the Events page by season
   and date. A two-day meet with no long gap stays one event; the user can split it.

Thresholds are per-kind constants in `tripFit.ts` with a unit test; tune after real cards (risk 3).

### Teams and rosters

- **Teams page:** add a team, pick its sport, add players with number and position per season. Paste a roster as
  text (one `number name` per line), or import a Photo Mechanic code replacement file (tab-separated code and
  text, UTF-8, [Camera Bits](https://docs.camerabits.com/support/solutions/articles/48000223660)) or a CSV with a
  header row `number,name,team,season`. Export a team's roster as either file, so the same roster works in a
  culling app and in Photo Mechanic.
- **Tagging:** in any grid, the tag field offers teams and players (by name or `#23` for number within the event's
  teams). Typing a code the Photo Mechanic way (`=23=`) expands to the player, their `Number|` and team. Applying
  a player also adds their team for that season, unless the photo already has a team.
- **Event teams** narrow every suggestion: in a Lions v Tigers game, only those rosters are offered first.

### Players and face recognition

This is the archive's own, slower suggester: it runs in the background after import, so a user with no culling
app still gets players suggested, and anyone can name faces in old seasons. Fast at-cull face matching is the
culling app's (see [Split](#split-with-a-culling-app)).

**Pipeline (desktop and server, on-device):**

1. **Detect** faces on the existing preview rendition (not the RAW), with YuNet, in the inference worker that
   already runs CLIP and the YOLOv8n subject detector (`packages/core/src/species/inference.ts`, priority
   "background"). Keep faces at least 40 px across with a detector score over 0.8.
2. **Align and embed.** YuNet's five landmarks drive a similarity transform to the standard 112 x 112 template,
   then AuraFace gives a 512-number embedding, stored as `real[]` like Lifer's other embeddings.
3. **Suggest.** For each new face, compare against confirmed faces of players on the event's teams first, then
   every player. Above a strict threshold the photo gets a suggestion ("Sam Lee?"), never a tag. Below it, faces
   cluster by similarity so the user can name a whole cluster at once.
4. **Confirm.** Confirming writes the `Player|` tag and marks the face confirmed; rejecting stores "not this
   player" so it isn't offered again. Each confirmation sharpens the next suggestions.
5. **Burst carry-over.** Neighbouring frames of the same burst (within 2 seconds, CLIP similarity high) where the
   face is hidden (helmet, turned away) get the same suggestion, marked as "from the burst". Still a suggestion.

Runs only for Sports photos, only for events or rosters the user opted in, as a resumable background job.

**`<n+2>_faces.sql`:** `faces (id, user_id, capture_id, box real[4], landmarks real[10], score real, embedding
real[] NOT NULL, model text NOT NULL, player_id NULL, state text CHECK (state IN ('suggested','confirmed',
'rejected','unknown')), created_at)`, and `face_not_player (face_id, player_id)`. Index on `(user_id, player_id)`.
`model` lets a later model swap re-embed without mixing vectors (as the Preen BioCLIP choice kept the model
swappable).

**Recommended models** (research 2026-12-23, details in [Face model research](#face-model-research)):

- **Detector: YuNet** (OpenCV Zoo, `face_detection_yunet_2023mar.onnx`, MIT).
- **Embedder: AuraFace v1** (fal, `glintr100.onnx`, Apache 2.0, ResNet-100, 512 numbers, about 261 MB).

Both are ONNX and run in onnxruntime, which the inference worker already loads. AuraFace downloads when face
recognition is first switched on, through the existing asset download path (`apps/api/src/settings/assets.ts`),
from Lifer's own release host; it is not in the installer.

**Privacy shape.** Face embeddings are biometric data, a special category under GDPR (Article 9) and covered by
Illinois BIPA, and youth sports means children. The rules:

- **Off by default, opt-in per event or roster,** even in Sports. There is no global "on": the user switches face
  suggestions on for one event or one team's roster, and only those photos are scanned. The first switch-on says,
  in one line: "Faces are matched on this computer. Face data never leaves it."
- **On-device only.** Detection and embedding run in the local inference worker; models download once from
  Lifer's own release host and never call out.
- **Never sent.** The `faces` table is excluded from desktop-server sync, shares, Publish, album and portfolio
  export, phone pairing, crash reports and every public API route; no route returns an embedding or a box with a
  face's vector. Nothing goes to or comes from another app: a culling app keeps its own face data. Only confirmed
  `Player|` tags travel, because the user chose them. Suggestions are never written to files or Lightroom.
- **Never shared between accounts** on a server: every query is scoped by `user_id`, with a test.
- **Deletable.** Settings > Sports > Face recognition: "Delete all face data" removes every row and turns the
  feature off everywhere. Switching it off for an event or roster deletes that event's or roster's face rows. A
  player's page has "Forget this face", which removes that player's faces and keeps their tags.
  Deleting a photo deletes its faces (cascade). Lifer's own database backups keep old rows until they rotate; the
  delete dialog says so.
- **Minors and biometrics.** Local-only processing is the guard; Lifer the project never receives any of it. The
  Settings help says face data is biometric data in some places (GDPR, Illinois BIPA), that the user decides
  whether to use it, and that photographers covering other people's children should have the parents' or club's
  consent. Face regions read from files (SPT2-06) are names and boxes only, not biometric data, and are kept like
  any tag.

### Sports pages

- **Events** (mode home): seasons as sections, newest first; each event a card with cover, date, venue, teams,
  score and photo count. Must hold up with hundreds of events and long names (design for extremes).
- **Event:** its photos in the shared photo grid, a teams and players strip with counts (tap to filter), "N faces
  to name" when face recognition is on, edit details, merge and split.
- **Teams:** teams by sport, each with its roster for a season and a face thumbnail per player.
- **Player:** every photo across events, by season; their numbers and teams over time.
- **Review > Players tab** (Sports only): suggested and unnamed face clusters, named a cluster at a time, with
  Undo. It is not a re-check of the user's own choices; confirmed tags never come back for review.
- **All view:** a Sports event is listed with the other trips and events in Albums and Library, like General's
  events.
- **Stats (core parts plus):** photos per event, per player, per season.

### Search

- Existing tag search already finds `Player|Sam Lee`, `Team|Lions` and `Number|23`. Add search chips for event,
  season, sport, team, player and number, and `#23` within a team. Tags sent by a culling app search the same way
  as tags typed in the archive.
- Free text "Sam diving catch" combines the player tag with CLIP text search (existing).
- Similar photos and the map work unchanged.

## Dependencies

- **MOD-1:** `domain = 'sports'` and `'sports'` in `users.modes` already allowed (migrations 240 and 241, both
  uncommitted on main today). Sports needs nothing more from MOD-1.
- **MOD-2:** per-mode filing rules, the Library page, versions within a mode, `library_captures` adoption by
  search, gallery, trips and Stats. SPT-1 can start its schema in parallel, but its pages need MOD-2.
- **MOD-3:** the Modes page, mode switcher and first run ("What do you photograph?" gains Sports). Sports is
  hidden until MOD-3 ships.
- **Lightroom:** [LRM](./lightroom-all-modes.md) maps events, teams and players to keywords; it reads this plan's
  tables. Lightroom's People keywords and MWG face regions read in as confirmed players (SPT2-06).
- **Public import API:** SPT2-05 adds facet tags with state and source. It needs nothing from MOD-2 or the Sports
  tables, so it goes first: the culling app depends on it, and Vehicles uses the same route.

## Phases and tasks

Sizes: **S** days, **M** one to three weeks, **L** a month or more. Models follow the review split: Opus for
schema, data, engine, models and file writes; Sonnet for simple UI, copy and docs.

Standing rules: themed commits on main, no AI attribution, never `git add -A` or stash. Migrations and integration
tests run against `lifer_test`. API servers outside vitest run with `HOME` set to a scratch folder. UI tasks follow
`docs/plans/ux-rules.md`, use house components, and get a screenshot HIG self-review. No em dashes anywhere.

**Order.** SPT2-05 (facet tags in the public import API) needs only today's tags, so it goes in the first wave,
beside MOD-2: the culling app depends on it and Vehicles reuses it. SPT-1 and the rest of SPT-2 follow MOD-2's
`trips.kind` and pages. SPT-3 comes last, after its spike.

### SPT-1: Events (M)

#### SPT1-01 Events and seasons schema

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** `packages/data-pipeline/migrations/<next free>_events.sql`; `packages/shared/src/sports.ts` (types,
  sports list); migration integration test.
- **What changes:** `seasons`, `sports_events`, `event_teams` as above, touch triggers, tombstones. Needs MOD2-01's
  `trips.kind`.
- **Test:** migrate a seeded `lifer_test`; `captures` rows unchanged; a `sports_events` row on a trip of kind
  `trip` is refused; deleting the trip deletes its Sports row and leaves its photos with no trip; the view-columns
  guard from MOD1-01 still passes.

#### SPT1-02 Events API and sync

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `apps/api/src/sports/events.ts`, `apps/api/src/sports/routes.ts` (new); `apps/api/src/sync/changes.ts`
  (events, seasons carried); OpenAPI regen.
- **What changes:** CRUD for seasons and for an event's Sports facts; making an event creates a trip of kind
  `event` through the trips code, and assign, merge and split move trip membership (one batch each, Undo,
  `trips/membership.ts`); sync carries the new tables.
- **Test:** route integration tests per action and Undo; sync round trip between two `lifer_test` databases.

#### SPT1-03 Auto-grouping on import

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `apps/api/src/trips/tripFit.ts` (Sports event constants and the gap split, extended, not copied); the
  import suggestions route; Import page suggestion card in `apps/web/src/pages/` (Sonnet sub-task).
- **What changes:** match existing events, then gap split, then offer, as above, all through trip auto-grouping.
  Never assigns without a click. Wildlife and General trip suggestions unchanged.
- **Test:** unit tests on fixed photo times and places (two games same park, a meet with a lunch gap, a clock
  offset); e2e: import, accept, rename, split, Undo.

#### SPT1-04 Folder levels and default layout

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** `packages/shared/src/folderLayout.ts`, `apps/api/src/uploads/managedFolders.ts`.
- **What changes:** `{sport}` and `{season}` tokens (`{event}` is MOD-2's); Sports default layout; joining or
  leaving an event re-files through `refileCapture`, as a trip change does.
- **Test:** layout unit tests; integration: a photo joins an event and its RAW, edit and sidecar move together,
  verified by hash.

#### SPT1-05 Events and Event pages

- **Model:** Sonnet. **Review:** Opus (data loading). **Size:** M.
- **Files:** `apps/web/src/pages/sports/EventsPage.tsx`, `EventPage.tsx` (new, lazy); sidebar entry via the modes
  registry from MOD-3.
- **Test:** Playwright with 500 events and 40-character names; screenshot HIG review; empty and offline states.

### SPT-2: Teams, rosters and tags (L)

#### SPT2-01 Teams, players and roster schema

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** `<next free + 1>_teams_players.sql`; integration test.
- **Test:** a player on two teams in two seasons; deleting a team keeps players and their tags.

#### SPT2-02 Teams API, tag writing and rename

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `apps/api/src/sports/teams.ts`; `apps/api/src/captures/tags.ts` (rename hook); XMP via the existing
  sidecar sync (`apps/api/src/uploads/xmpSidecarSync.ts`).
- **What changes:** apply team or player writes the facet tag and its team; rename and delete keep tags and tables
  in step in one transaction; facet tags write as hierarchical keywords (`Team|Lions`) as tags already do.
- **Test:** apply, rename, delete with Undo; XMP of a managed file carries `Player|Sam Lee` after a rename.

#### SPT2-03 Roster import and export

- **Model:** Sonnet. **Review:** Opus (file parsing at a trust boundary). **Size:** S.
- **Files:** `apps/api/src/sports/rosterFiles.ts`, its test; Teams page import and export buttons.
- **What changes:** import pasted `number name` lines, a Photo Mechanic code replacement file (tab-separated code
  and text, UTF-8) or a CSV with a header row `number,name,team,season`; preview before saving. Export a team's
  roster for a season as either file. Both formats are the agreed exchange with a culling app, so an exported file
  must read back unchanged.
- **Test:** fixtures with tabs, BOMs, quoted CSV commas, duplicate numbers, a team column naming two teams and 300
  lines; export then import round-trips both formats byte for byte.

#### SPT2-04 Teams and Player pages, tag field suggestions

- **Model:** Sonnet. **Review:** Opus. **Size:** M.
- **Files:** `apps/web/src/pages/sports/TeamsPage.tsx`, `PlayerPage.tsx`; the shared tag input (extended, not
  copied) for `#23` and roster names.
- **What changes:** besides names and `#23`, typing a code the Photo Mechanic way (`=23=`) expands to the player,
  their `Number|` tag and their team, from the event's teams first.
- **Test:** Playwright: tag a selection by number and by `=23=`; a 60-player roster; long names wrap.

#### SPT2-05 Facet tags in the public import API

Vehicles reuses SPT2-03 (entry lists) and SPT2-05 (an app's suggested tags as chips) in MOD6-13 and MOD6-14.

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `packages/data-pipeline/migrations/<next free>_capture_tag_sources.sql` and its integration test;
  `apps/api/src/captures/tagSources.ts` (new); `apps/api/src/imports/folderRoutes.ts` (per-file `tags`); `apps/api/src/uploads/routes.ts` (a `tags` field on `POST /uploads`);
  `apps/api/src/imports/tagsRoutes.ts` (new, `POST /api/imports/v1/tags`); `apps/api/src/captures/tags.ts` (user
  edits take ownership); `packages/shared/src/facetTags.ts` (the key list); `apps/api/src/integrations/openapi.ts`
  and its contract test.
- **Schema:**
  - `capture_tag_sources (capture_id uuid NOT NULL REFERENCES captures_all ON DELETE CASCADE, user_id uuid NOT
NULL, tag text NOT NULL, source text NOT NULL, state text NOT NULL CHECK (state IN ('confirmed','suggested',
'rejected')), region real[] NULL CHECK (region IS NULL OR array_length(region, 1) = 4), updated_at timestamptz
NOT NULL DEFAULT now(), PRIMARY KEY (capture_id, source, tag))`, index on `(user_id, source)`. Touch trigger
    and tombstones, so it syncs between the user's own instances like tags do.
  - `captures_all.tags` stays the one list of confirmed tags. This table only records who put a tag there, a
    suggestion that isn't a tag yet, and a region.
- **What changes:**
  - **Request.** Per photo a `tags` list (a JSON string on the multipart `POST /uploads`, JSON on
    `POST /api/imports/v1/tags`). Each tag: `facet` (one of `Event`, `Team`, `Player`, `Number`, `Car`, `Make`,
    `Model`, `Class`), `value` (free text, trimmed, 1 to 200 characters, no `|` or control characters), `state`
    (`confirmed` or `suggested`), optional `region` `{ x, y, w, h }`: top-left corner and size as fractions 0 to 1
    of the upright photo, `x + w` and `y + h` at most 1. At most 200 tags per photo.
    `POST /api/imports/v1/tags` takes up to 500 `photos`, each `{ captureId }` or `{ path, takenAt? }`, matched as
    `/imports/v1/identify/confirm` matches, and never imports a photo. Scope `imports.write`.
  - **Tags with a folder import.** A culling app hands files over through `POST /api/imports/v1/folders`, and
    Lifer moves or copies them, so their original path no longer matches afterwards. That route also accepts an
    optional per-file `tags` map (path relative to the imported folder to a tags list), applied with the same rules
    as each file is filed, in the same step, so tags can never arrive before their photo. `/imports/v1/tags` stays
    for later edits; the folder import's result lists each source file with its `captureId` or `not_in_lifer`.
  - **Source.** The generic source app id comes from the API key, never the body: `app:<plugin_id>` for a paired
    app's key (migration 162), `key:<api key id>` for a key made by hand. One app cannot write or replace another's
    tags.
  - **Confirmed** tags join `captures_all.tags` as `Facet|Value` and get a source row, unless the photo already had
    that tag with no source row (then it is the user's and stays so). They reach XMP through the existing sidecar
    sync: `lr:hierarchicalSubject` and the leaf in flat `dc:subject`.
  - **Suggested** tags only get a source row. They show as suggestions (Sports chips, Vehicles chips) and never
    reach `tags`, XMP, Lightroom or a share. A suggestion for a tag already confirmed is dropped.
  - **Same-source replace.** Each send for a photo replaces that source's earlier confirmed and suggested rows for
    that photo, in one transaction. A tag leaves `captures_all.tags` only when the removed row was its last source
    row. Sending an empty list clears the source's tags. Rows of other sources, `rejected` rows and tags with no
    source row (the user's own) are never touched.
  - **The user wins.** Any user edit of a tag (add, rename, confirm a suggestion) deletes its source rows, so it
    becomes the user's. Removing a tag or rejecting a suggestion that came from a source turns its rows into
    `rejected`, so a re-send doesn't bring it back.
  - **Answer.** Per photo `status` (`applied` or `not_in_lifer`) and per tag `added`, `already` or `rejected`
    (the user turned it down earlier).
- **Test:** route integration tests on `lifer_test`: confirmed tag lands in `tags` and the managed file's XMP;
  suggested tag in neither; re-send from the same source removes only its own dropped tags; a second source's
  tags and a user-typed copy of the same tag survive; empty list clears; user removal then re-send stays removed;
  a hand-made key cannot replace a paired app's tags; unknown facet, `|` in a value, a region past the edge and
  201 tags answer 400; a second account never sees or changes the first's rows; `POST /uploads` with `tags` gives
  the same rows as the JSON route; a folder import with per-file `tags` tags each filed photo and lists its
  `captureId`. OpenAPI contract test pins the new fields.

#### SPT2-06 Face regions from files and Lightroom

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** `apps/api/src/uploads/exif.ts` (read), `apps/api/src/integrations/lightroom/catalog.ts` (read),
  `apps/api/src/captures/tagSources.ts`.
- **What changes:** on import and on Lightroom sync, MWG face regions (`mwg-rs:Regions`, each `mwg-rs:Type` Face
  with `mwg-rs:Name`) on a Sports photo become confirmed `Player|<Name>` tags with their region, source `file` or
  `lightroom`. MWG areas are centre-based, so convert to the top-left form above, scaled by the region's
  `AppliedToDimensions` and corrected for EXIF orientation so the box lands on the upright photo. Lightroom's catalogue copy gives
  its People keywords and face boxes the same way (a short spike confirms the catalogue tables). A re-read replaces
  only that source's rows (same-source replace). No embedding is computed from them unless faces are opted in for
  that event. Other modes keep the names as plain tags, as today.
- **Test:** fixtures written by Lightroom, digiKam and Photo Mechanic give the right names and boxes, including a
  rotated portrait photo (EXIF orientation 6 and 8) whose box must land on the face once upright; a region with
  no name adds nothing; re-import after a rename in the file replaces the old player tag and keeps the user's own.

### SPT-3: Faces (L)

#### SPT3-01 Model spike

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** a script in the scratch area only; findings into this plan.
- **What changes:** run YuNet and AuraFace in onnxruntime on macOS, Windows and Linux: YuNet output decoding,
  alignment, speed per face on CPU and on the accelerator the worker picks, accuracy on 200 hand-labelled sports
  faces from the owner's cards (helmets, caps, far away). Try an fp16 AuraFace to halve the download. Confirm both
  licence files again.
- **Test:** the spike's numbers; go or no-go recorded here before SPT3-02.

#### SPT3-02 Faces schema and worker

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `<next free + 2>_faces.sql`; `packages/core/src/faces/` (detect, align, embed); the inference worker
  registration in `packages/core/src/species/inferenceWorker.ts`; asset download entry in
  `apps/api/src/settings/assets.ts`.
- **What changes:** detect and embed on previews, background priority, resumable, Sports photos only, only in
  events or rosters the user opted in (`face_scopes (id, user_id, trip_id NULL REFERENCES trips ON DELETE CASCADE,
team_id NULL, season_id NULL)` in the same migration).
- **Test:** unit tests on alignment math; integration: a fixture photo gives the expected face count and a stable
  embedding; nothing runs for an event not opted in, or in another mode.

#### SPT3-03 Suggestions, clusters, confirm and reject

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `apps/api/src/sports/faceSuggest.ts`, routes.
- **What changes:** event-teams-first matching, clustering of unknowns, confirm writes the tag, reject remembered,
  burst carry-over.
- **Test:** synthetic embeddings for threshold and ordering; confirm then Undo removes the tag and keeps the face.

#### SPT3-04 Privacy guards and delete

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** `apps/api/src/sync/changes.ts` (exclusion), shares and export code (exclusion), the OpenAPI route
  list (exclusion), Settings route for delete-all, opt-out per event or roster, and forget-this-face.
- **Test:** guard tests that fail if any sync page, share, export, public API answer or crash report contains a
  face row or embedding; a second account on the same server never sees the first's faces; opting an event out
  leaves zero face rows for its photos; delete-all leaves zero rows.

#### SPT3-05 Review Players tab and Event face strip

- **Model:** Sonnet. **Review:** Opus. **Size:** M.
- **Files:** Review tab registered for Sports; `EventPage.tsx` strip with the per-event opt-in; Teams page per-roster
  opt-in; Settings > Sports face data copy and delete.
- **Test:** Playwright with 2,000 unnamed faces in 300 clusters; naming a cluster is one action with Undo; never
  blocks on a spinner.

### SPT-4: Search, Stats and schedule (S to M)

- **SPT4-01 Search chips** for event, season, sport, team, player, number and `#number` (Opus review; S).
- **SPT4-02 Stats** per event, player and season on the core Stats page (Sonnet; S).
- **SPT4-03 Season schedule from a calendar file** (`.ics`): pre-creates events so imports match them (Opus; S).
  Only if decision 5 is yes.

## Risks

1. **Faces in sports are hard.** Helmets, masks, caps, motion blur and players far away. Face recognition will
   work well for football (soccer), basketball, athletics and swimming on the podium, poorly for hockey, American
   football and motorsport. Burst carry-over and team narrowing help; the spike measures it before the build.
2. **A 261 MB download** for one feature. fp16 or a smaller AuraFace export if the spike shows no loss.
3. **Wrong auto-grouping** at tournaments and meets. It only suggests; merge and split are one click.
4. **Biometric data about children.** Off by default, opt-in per event or roster, local-only, deletable, never
   synced, shared or sent to another app, and covered by guard tests.
5. **Training data provenance** of both models (see research). The licences are clean; the datasets are not fully
   documented. Same class of risk the owner accepted for BioCLIP 2 in Preen.
6. **Tags and tables drifting** (a tag edited by hand outside the roster, or sent by a culling app). Tags win for
   what a photo shows; a `Player|` tag with no player row creates the player on first use.
7. **Two sources disagree** (a culling app confirmed one player, the archive's face suggester says another).
   Confirmed beats suggested, the user beats every app, and each app only replaces its own tags (SPT2-05).
8. **A culling app sends junk** (thousands of tags, odd values). The fixed key list, value limits and per-photo cap
   in SPT2-05 bound it, and every tag it added goes when it re-sends or the user removes them.

## Open decisions (each with a recommendation)

Decided 2026-12-23: the owner accepted every recommendation below, including YuNet plus AuraFace v1 with their training-data grey areas.

1. **Events table core or Sports-only?** Accepted 2026-12-23 as a core-shaped `events` table. Refined 2026-12-24:
   a Sports event is a trip of kind `event` (MOD-2, migration 243), the same thing General's events are, with a
   small `sports_events` table for sport, season, venue, teams and score. One meaning of "event" in the app;
   Vehicles motorsport can hang its own small table off the same trips.
2. **Face data in sync between the user's own instances?** Recommend no. Each instance recomputes faces; confirmed
   player tags sync. Simplest privacy story: face data never leaves the machine that made it.
3. **Face recognition on the NAS server build?** Recommend yes, per account, off by default; the server is the
   user's own machine.
4. **Model pair.** Recommend YuNet plus AuraFace v1. Fallback if AuraFace fails the spike: SFace (smaller, Apache
   2.0) only after accepting its training data concern, which this plan does not recommend.
5. **Season schedule import (.ics)?** Recommend yes, small (SPT4-03), since leagues publish calendars and it makes
   auto-grouping exact.
6. **Jersey number OCR?** Changed 2026-12-24: not in the archive at all. Reading numbers is fast at-cull work and
   belongs to the culling app, which sends `Number|` tags through SPT2-05. The archive keeps typed codes and roster
   picks.
7. **Phone.** Recommend Sports on the phone only as browse (events, players) in MOD-7; no face work on the phone.
8. **Default folder layout.** Recommend `Sports/<season>/<date> <event>`.

Decided 2026-12-24 (owner, with the culling app's session):

9. **Split with a culling app.** Fast at-cull ID (numbers, teams, players by face) is the culling app's; the
   archive stores, searches and browses the tags and keeps its own simpler ID (rosters, typed codes, background
   face suggestions). The archive must work fully with no culling app.
10. **Tag contract.** Fixed facet keys, only confirmed tags in XMP, roster files in two formats, no face data
    across apps, same-source replace (SPT2-05).
11. **Face opt-in granularity.** Per event or roster, not one global switch, because the data is biometric and
    often about children.
12. **MWG face regions.** Read as confirmed players in Sports, on import and Lightroom sync (SPT2-06). Writing MWG
    regions back is not planned.

## Face model research

Requirements: weights we may ship (or host and download) inside an AGPL, free, non-commercial app; ONNX for
onnxruntime; no "non-commercial research only" weights, because such terms add restrictions the AGPL forbids and
would make the code unsafe for Preen (commercial) to reuse.

| Model                                             | Job    | Weights licence                               | Training data and concern                                                                                            | Verdict                  |
| ------------------------------------------------- | ------ | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| YuNet (OpenCV Zoo)                                | Detect | MIT ("all files in this directory")           | Trained with libfacedetection.train on WIDER FACE, a dataset listed as CC BY-NC-ND 4.0                               | **Recommended detector** |
| AuraFace v1 (fal)                                 | Embed  | Apache 2.0                                    | "Commercially available" face data, not named; smaller set than ArcFace's                                            | **Recommended embedder** |
| SFace (OpenCV Zoo)                                | Embed  | Apache 2.0                                    | Paper trains on CASIA-WebFace, VGGFace2 and MS-Celeb-1M; MS-Celeb-1M was withdrawn by Microsoft in 2019 over consent | Fallback only            |
| BlazeFace (MediaPipe)                             | Detect | Apache 2.0 (per mirrors; check Google's card) | Not documented in what we found; tuned for faces near the camera                                                     | Backup detector          |
| InsightFace buffalo_l, antelopev2, SCRFD, ArcFace | Both   | Non-commercial research only                  | MS1M and Glint360K web-scraped celebrity sets                                                                        | **Rejected**             |

Facts and sources:

- **YuNet:** MIT; `face_detection_yunet_2023mar.onnx` (plus int8 versions); WIDER FACE validation AP about 0.88,
  0.87, 0.75 (easy, medium, hard).
  [OpenCV Zoo YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet). digiKam uses
  YuNet with SFace since 8.5 ([KDE bug 435367](https://bugs.kde.org/show_bug.cgi?id=435367)). WIDER FACE's
  dataset licence binds the images, not weights trained on them; still a grey area
  ([dataset card](https://huggingface.co/datasets/wider_face/blob/main/README.md)).
- **AuraFace v1:** Apache 2.0, made to be "commercially usable"; ResNet-100, 512-number embeddings; recognition
  file `glintr100.onnx`, 261 MB; LFW 99.65, CFP-FP 95.18 (ArcFace 98.87), AgeDB 96.10 (ArcFace 98.38).
  Ship only `glintr100.onnx`: the same repo carries `scrfd_10g_bnkps.onnx`, landmark and gender-age files that come
  from InsightFace's non-commercial zoo. [Model card](https://huggingface.co/fal/AuraFace-v1),
  [file list](https://huggingface.co/fal/AuraFace-v1/tree/main),
  [launch post](https://huggingface.co/blog/isidentical/auraface).
- **SFace:** Apache 2.0, about 37 MB, MobileFaceNet;
  [OpenCV Zoo SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface),
  [paper](https://arxiv.org/abs/2205.12010).
- **InsightFace:** code MIT, every model in the zoo "non-commercial research purposes only", with a separate paid
  licence for products ([model zoo](https://github.com/deepinsight/insightface/blob/master/model_zoo/README.md),
  [licensing](https://www.insightface.ai/solutions/face-recognition-licensing)). Immich ships buffalo_l
  ([immich-app/buffalo_l](https://huggingface.co/immich-app/buffalo_l)); we should not follow.
- **BlazeFace:** [MediaPipe face detector](https://developers.google.com/edge/mediapipe/solutions/vision/face_detector).

**Recommendation: YuNet plus AuraFace v1.** Both licences allow redistribution with attribution (add both to the
app's third-party notices), both run in onnxruntime, and neither carries a non-commercial clause. AuraFace is the
best accuracy available under a permissive licence with a stated commercial-data origin; YuNet is tiny (well under
1 MB), strong on small faces and proven in digiKam.
