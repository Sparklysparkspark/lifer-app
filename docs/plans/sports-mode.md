# Sports mode: events first, players by face

Status: plan, 2026-12-23. No code changed. Task prefix `SPT`. Builds on
[One archive app with modes](./modular-photo-apps.md) and [MOD-1](./mod-1-implementation.md). The Lightroom side is
in [Lightroom in every mode](./lightroom-all-modes.md).

## Goal

A sports photographer (parent at youth games, club shooter, pro covering a league) imports a card and Lifer:

- groups the photos into **events** (one game, race or meet) from time and place, and asks before saving;
- files the originals as `Sports/<season>/<date> <event>` across drives, like every other mode;
- lets them tag **teams and players** like tags, with rosters to pick from;
- **suggests players by face**, on this computer only, and never writes a suggestion anywhere until confirmed;
- finds "every photo of Sam this season" in one search.

Owner decisions (2026-12-23), settled: one combined app with modes; Sports is organised events first; teams and
players are tags; players are suggested by face recognition; Lightroom works in every mode.

**Scope test.** Fits the archive goal: no third party files sports RAWs by event and links them to players. Photo
Mechanic code replacement covers number-to-name text but not faces or filing; Lightroom has no face matching for
sports and its People view is per catalogue. Immich has faces but no events, rosters or RAW handling. Not in scope:
live scoring, team schedules from leagues, selling photos, galleries for parents, jersey-number OCR (later, see
decision 6).

## What Sports adds on top of General

Sports is General (MOD-2: Library, per-mode filing, versions, search, map, trips, albums, Publish) plus:

| Piece             | What it is                                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| Events            | One game, race or meet: sport, start and end, venue, teams, optional score. Every Sports photo has at most one |
| Seasons           | A named span per sport ("2026 Spring"), used for filing and browsing                                           |
| Teams and players | Tags with a small roster behind them (number, position, season); applied as facet tags                         |
| Faces             | Detected faces with an embedding, suggested as a player, confirmed by the user                                 |
| Sports pages      | Events, Event, Teams, Player; a Players tab in Review                                                          |

### Events model (schema sketch)

Migration numbers are written as "next free": take the next numbers above whatever main holds when the task starts
(241 is the latest today).

- **Next free, `<n>_events.sql`:**
  - `seasons (id, user_id, sport text, name text, starts_on date, ends_on date, updated_at, deleted_at)`.
  - `events (id, user_id, mode text NOT NULL DEFAULT 'sports', sport text, name text, starts_at timestamptz,
ends_at timestamptz, tz text, venue text, lat, lon, season_id NULL, trip_id NULL, cover_capture_id NULL,
score text NULL, updated_at, deleted_at)`. `mode` is there so Vehicles (motorsport, car shows) and General
    (weddings) can reuse events later without a new table (decision 1).
  - `event_teams (event_id, team_id, side text NULL CHECK (side IN ('home','away')))`, several per event (a meet
    has many teams).
  - `captures_all.event_id uuid NULL REFERENCES events ON DELETE SET NULL`, partial index where not null. Recreate
    both views after the `ALTER` (they are `SELECT *`, see MOD1-01's note).
  - `updated_at` touch triggers and `sync_tombstones` rows like other synced tables, so events sync between the
    user's own instances (desktop-server sync).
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
through the existing rename (`apps/api/src/captures/tags.ts:125`) in the same transaction.

### Filing layout default

- Default for Sports: `Sports/<season>/<date> <event>`, for example `Sports/2026 Spring/2026-03-14 Lions v Tigers`.
  Changeable per file kind, like every mode's rule (MOD-2's per-mode filing).
- New folder levels in `packages/shared/src/folderLayout.ts`: `season`, `event` (Vehicles wants `event` too), and
  `sport`. A photo with no event yet files under `<season>/<date>` and moves when it joins one, through the filing
  queue (copy, verify, record, remove).
- No event name typed yet: the event's default name is `<date> <venue>` or `<date> <home> v <away>`.

### Event auto-grouping from time and place

On import (card, folder, watched folder, Lightroom send), Sports photos with no event are grouped and offered, the
way `apps/api/src/trips/tripFit.ts` offers a trip: it only asks, the user decides.

1. **Match an existing event first.** A photo whose time falls in an event's span (plus 30 minutes either side)
   and, with GPS, within 2 km of its venue joins that event's suggestion. This is how a season schedule entered
   ahead works (decision 5).
2. **Otherwise split by gaps.** Sort by capture time (with the camera clock fix applied); a new group starts at a
   gap over 90 minutes or a GPS jump over 2 km. A group under 10 photos joins its neighbour if within 3 hours.
3. **Offer it.** Import shows "New event: Sat 14 Mar, Riverside Park, 412 photos" with sport, season and teams
   prefilled from the last event at that venue. Accept, rename, merge with the next, or split at a photo. Undo
   covers the whole step.
4. **Tournaments and meets** become one event per game where gaps show it, all inside one trip. A two-day meet
   with no long gap stays one event; the user can split it.

Thresholds are constants in one file with a unit test; tune after real cards (risk 3).

### Teams and rosters

- **Teams page:** add a team, pick its sport, add players with number and position per season. Paste a roster as
  text (one `number name` per line) or import a Photo Mechanic code replacement file (tab-separated code and text,
  [Camera Bits](https://docs.camerabits.com/support/solutions/articles/48000223660)), the format sports shooters
  already keep.
- **Tagging:** in any grid, the tag field offers teams and players (by name or `#23` for number within the event's
  teams). Applying a player also adds their team for that season, unless the photo already has a team.
- **Event teams** narrow every suggestion: in a Lions v Tigers game, only those rosters are offered first.

### Players and face recognition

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

Runs only for Sports photos, only with face recognition switched on, as a resumable background job.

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

**Privacy shape:**

- **Off by default,** even in Sports. Switching it on says, in one line: "Faces are matched on this computer.
  Face data never leaves it."
- **Never leaves the instance.** The `faces` table is excluded from desktop-server sync, shares, Publish, album and
  portfolio export, phone pairing and crash reports. Only confirmed `Player|` tags travel, because the user chose
  them. Suggestions are never written to files or Lightroom.
- **Never shared between accounts** on a server: every query is scoped by `user_id`, with a test.
- **Deletable.** Settings > Sports > Face recognition: "Delete all face data" removes every row and turns the
  feature off. A player's page has "Forget this face", which removes that player's faces and keeps their tags.
  Deleting a photo deletes its faces (cascade). Lifer's own database backups keep old rows until they rotate; the
  delete dialog says so.
- **Minors and biometrics.** Youth sports means children's faces. Local-only processing is the guard; Lifer the
  project never receives any of it. The Settings help notes that face data is biometric data in some places
  (GDPR, Illinois BIPA) and that the user decides whether to use it.

### Sports pages

- **Events** (mode home): seasons as sections, newest first; each event a card with cover, date, venue, teams,
  score and photo count. Must hold up with hundreds of events and long names (design for extremes).
- **Event:** its photos in the shared photo grid, a teams and players strip with counts (tap to filter), "N faces
  to name" when face recognition is on, edit details, merge and split.
- **Teams:** teams by sport, each with its roster for a season and a face thumbnail per player.
- **Player:** every photo across events, by season; their numbers and teams over time.
- **Review > Players tab** (Sports only): suggested and unnamed face clusters, named a cluster at a time, with
  Undo. It is not a re-check of the user's own choices; confirmed tags never come back for review.
- **All view:** an event's photos show in Library and Trips like any other mode; a trip can hold events.
- **Stats (core parts plus):** photos per event, per player, per season.

### Search

- Existing tag search already finds `Player|Sam Lee` and `Team|Lions`. Add search chips for event, season, sport,
  team and player, and `#23` within a team.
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
  tables.

## Phases and tasks

Sizes: **S** days, **M** one to three weeks, **L** a month or more. Models follow the review split: Opus for
schema, data, engine, models and file writes; Sonnet for simple UI, copy and docs.

Standing rules: themed commits on main, no AI attribution, never `git add -A` or stash. Migrations and integration
tests run against `lifer_test`. API servers outside vitest run with `HOME` set to a scratch folder. UI tasks follow
`docs/plans/ux-rules.md`, use house components, and get a screenshot HIG self-review. No em dashes anywhere.

### SPT-1: Events (M)

#### SPT1-01 Events and seasons schema

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** `packages/data-pipeline/migrations/<next free>_events.sql`; `packages/shared/src/sports.ts` (types,
  sports list); migration integration test.
- **What changes:** the tables above, `captures_all.event_id`, both views recreated, touch triggers, tombstones.
- **Test:** migrate a seeded `lifer_test`; `captures` rows unchanged; an event with Sports captures survives a
  round trip; deleting an event nulls `event_id`; the view-columns guard from MOD1-01 still passes.

#### SPT1-02 Events API and sync

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `apps/api/src/sports/events.ts`, `apps/api/src/sports/routes.ts` (new); `apps/api/src/sync/changes.ts`
  (events, seasons carried); OpenAPI regen.
- **What changes:** CRUD for events and seasons; assign, merge, split (one batch each, Undo); sync carries them.
- **Test:** route integration tests per action and Undo; sync round trip between two `lifer_test` databases.

#### SPT1-03 Auto-grouping on import

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `apps/api/src/sports/eventFit.ts` (new, beside `trips/tripFit.ts` in spirit); the import suggestions
  route; Import page suggestion card in `apps/web/src/pages/` (Sonnet sub-task).
- **What changes:** match existing events, then gap split, then offer, as above. Never assigns without a click.
- **Test:** unit tests on fixed photo times and places (two games same park, a meet with a lunch gap, a clock
  offset); e2e: import, accept, rename, split, Undo.

#### SPT1-04 Folder levels and default layout

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** `packages/shared/src/folderLayout.ts`, `apps/api/src/uploads/managedFolders.ts`.
- **What changes:** `sport`, `season`, `event` levels; Sports default layout; joining or leaving an event re-files
  through the filing queue.
- **Test:** layout unit tests; integration: a photo joins an event and its RAW, edit and sidecar move together,
  verified by hash.

#### SPT1-05 Events and Event pages

- **Model:** Sonnet. **Review:** Opus (data loading). **Size:** M.
- **Files:** `apps/web/src/pages/sports/EventsPage.tsx`, `EventPage.tsx` (new, lazy); sidebar entry via the modes
  registry from MOD-3.
- **Test:** Playwright with 500 events and 40-character names; screenshot HIG review; empty and offline states.

### SPT-2: Teams, rosters and tags (M)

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

#### SPT2-03 Roster import

- **Model:** Sonnet. **Review:** Sonnet. **Size:** S.
- **Files:** `apps/api/src/sports/rosterImport.ts`, its test; Teams page import button.
- **What changes:** paste `number name` lines, or a Photo Mechanic code replacement file; preview before saving.
- **Test:** fixtures with tabs, BOMs, duplicate numbers and 300 lines.

#### SPT2-04 Teams and Player pages, tag field suggestions

- **Model:** Sonnet. **Review:** Opus. **Size:** M.
- **Files:** `apps/web/src/pages/sports/TeamsPage.tsx`, `PlayerPage.tsx`; the shared tag input (extended, not
  copied) for `#23` and roster names.
- **Test:** Playwright: tag a selection by number; a 60-player roster; long names wrap.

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
- **What changes:** detect and embed on previews, background priority, resumable, Sports photos only, only when
  switched on.
- **Test:** unit tests on alignment math; integration: a fixture photo gives the expected face count and a stable
  embedding; nothing runs with the switch off or in another mode.

#### SPT3-03 Suggestions, clusters, confirm and reject

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `apps/api/src/sports/faceSuggest.ts`, routes.
- **What changes:** event-teams-first matching, clustering of unknowns, confirm writes the tag, reject remembered,
  burst carry-over.
- **Test:** synthetic embeddings for threshold and ordering; confirm then Undo removes the tag and keeps the face.

#### SPT3-04 Privacy guards and delete

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** `apps/api/src/sync/changes.ts` (exclusion), shares and export code (exclusion), Settings route for
  delete-all and forget-this-face.
- **Test:** guard tests that fail if any sync page, share, export or crash report contains a face row or
  embedding; a second account on the same server never sees the first's faces; delete-all leaves zero rows.

#### SPT3-05 Review Players tab and Event face strip

- **Model:** Sonnet. **Review:** Opus. **Size:** M.
- **Files:** Review tab registered for Sports; `EventPage.tsx` strip; Settings > Sports face switch and copy.
- **Test:** Playwright with 2,000 unnamed faces in 300 clusters; naming a cluster is one action with Undo; never
  blocks on a spinner.

### SPT-4: Search, Stats and schedule (S to M)

- **SPT4-01 Search chips** for event, season, sport, team, player, `#number` (Opus review; S).
- **SPT4-02 Stats** per event, player and season on the core Stats page (Sonnet; S).
- **SPT4-03 Season schedule from a calendar file** (`.ics`): pre-creates events so imports match them (Opus; S).
  Only if decision 5 is yes.

## Risks

1. **Faces in sports are hard.** Helmets, masks, caps, motion blur and players far away. Face recognition will
   work well for football (soccer), basketball, athletics and swimming on the podium, poorly for hockey, American
   football and motorsport. Burst carry-over and team narrowing help; the spike measures it before the build.
2. **A 261 MB download** for one feature. fp16 or a smaller AuraFace export if the spike shows no loss.
3. **Wrong auto-grouping** at tournaments and meets. It only suggests; merge and split are one click.
4. **Biometric data about children.** Off by default, local-only, deletable, never synced or shared, and covered
   by guard tests.
5. **Training data provenance** of both models (see research). The licences are clean; the datasets are not fully
   documented. Same class of risk the owner accepted for BioCLIP 2 in Preen.
6. **Tags and tables drifting** (a tag edited by hand outside the roster). Tags win for what a photo shows; a
   hand-typed `Player|` tag with no player row creates the player on first use.

## Open decisions (each with a recommendation)

Decided 2026-12-23: the owner accepted every recommendation below, including YuNet plus AuraFace v1 with their training-data grey areas.

1. **Events table core or Sports-only?** Recommend core-shaped (`events.mode`), used by Sports first, so Vehicles
   motorsport and General weddings can adopt it later with no migration.
2. **Face data in sync between the user's own instances?** Recommend no. Each instance recomputes faces; confirmed
   player tags sync. Simplest privacy story: face data never leaves the machine that made it.
3. **Face recognition on the NAS server build?** Recommend yes, per account, off by default; the server is the
   user's own machine.
4. **Model pair.** Recommend YuNet plus AuraFace v1. Fallback if AuraFace fails the spike: SFace (smaller, Apache
   2.0) only after accepting its training data concern, which this plan does not recommend.
5. **Season schedule import (.ics)?** Recommend yes, small (SPT4-03), since leagues publish calendars and it makes
   auto-grouping exact.
6. **Jersey number OCR?** Recommend not now. Owner chose faces; revisit after SPT-3 if helmeted sports need it,
   sharing any OCR with Vehicles' VEH-2.
7. **Phone.** Recommend Sports on the phone only as browse (events, players) in MOD-7; no face work on the phone.
8. **Default folder layout.** Recommend `Sports/<season>/<date> <event>`.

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
