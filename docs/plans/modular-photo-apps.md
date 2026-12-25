# One archive app with modes, and Lifer on its own

Status: plan, 2026-12-22. No code changed. Prefix `MOD-`. Builds on [Vehicles mode](./vehicles-mode.md) (VEH-1 is
on the `vehicles-mode` branch, not merged), the [vehicles market check](./vehicles-market-check.md), the
[speed review](./speed-review-2026-12.md), [desktop and server sync](./desktop-server-sync.md) and the
[plugin host plan](./plugin-host-and-integration-api.md).

"The master app" below is Beaver (open decision 1, settled).

## Summary and recommendation

The owner's direction, which this plan builds around:

- **One master app with modes.** Wildlife, Vehicles, Sports and General, plus an **All** view across them. Swapping mode is
  one click. Modes are opt-in. First run asks what you shoot, and only Wildlife ever asks for a region or packs.
- **Its job is archive hygiene first, viewing second.** RAWs stay paired with their edits and exports. Versions
  are grouped, and originals are filed into a folder layout you set once per mode, across drives and a NAS, so you
  never think about it again. Browsing is a bonus.
- **GPS tagging from the map**, as Lifer does today, for every mode.
- **Finished edits go where you look at photos:** Immich first, then a shared folder, Apple Photos and the phone.
  They go out with the right metadata, with no duplicates, and are safe to send again.
- **Standalone Lifer stays.** Someone who only wants wildlife downloads Lifer and nothing else. If they later get
  the master app, one click brings their Lifer library over, merged in.

**How to build it: one codebase, two builds.** The master app and Lifer are two builds of the same program, the
way the vehicles branch already builds "Lifer Vehicles Test" from a config overlay and a Cargo feature. Lifer is the
master app with only Wildlife switched on and the mode switcher hidden. Because both builds use the same database
schema, "bring my Lifer over" doesn't convert anything. It hands the same library from one app to the other, with a
safety copy first. Originals never move.

**One library, one writer.** If both apps are installed, they never both write the same library. A library has one
owning app at a time, the other app says where the library lives, and moving it back is one click too.

**What we don't build:** a separate launcher or hub. The research shows hubs are the most complained-about pattern
(Adobe Creative Cloud), and the mode switch already gives "one app, opt in to the rest". Separately branded
downloads (a vehicles-named app, say) are a later, optional layer; probably worth it only for Vehicles, and only
once it is strong on its own (see [Branded downloads](#branded-downloads-later-and-optional)).

**Build order:**

1. MOD-1: split core from wildlife inside today's code, invisible to users.
2. MOD-2: the General mode and per-mode filing rules.
3. MOD-3: the master app build, with the mode switcher, All view and first run.
4. MOD-4: bring my Lifer over.
5. MOD-5: publish edits (a folder and Immich first).

Vehicles (MOD-6, done), the phone (MOD-7) and branded downloads (MOD-8) follow.

## The research: hub, one app with modes, or sister apps

| Pattern                                         | Examples                                                                                   | What people like                                                                                   | What people complain about                                                                                                          | Fit for us                                                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A launcher or hub that hosts separate apps      | Adobe Creative Cloud desktop, JetBrains Toolbox, Setapp                                    | One place to install and update; Toolbox's side-by-side versions and rollbacks                     | Background processes and bloat, forced sign-in, licensing tied to the hub, subscription pricing                                     | Poor. An extra install and updater, and our modes are one codebase anyway                               |
| One app with modes or modules                   | Lightroom Classic modules, Affinity (2025), Capture One, Mylio                             | One library, one import, one learning curve; modules can be hidden; Affinity's merge reviewed well | Steep learning curve when everything shows at once; extras pushed on you (Affinity's account and AI upsells); half-finished modules | Best. This is the master app, as long as modes you didn't pick truly disappear                          |
| Separate sister apps sharing a library or brand | Lightroom vs Lightroom Classic, Excire Foto vs Excire Search, digiKam and showFoto, Office | Each app is simple; works when names and roles are clearly different (digiKam vs showFoto)         | Similar names confuse people; two databases for one collection; features in one app and not the other                               | Right for Preen (a different job). For Lifer vs the master app, only if they share one library, not two |

### Evidence

**Launchers and hubs**

- Adobe Creative Cloud: users count many background processes and call it bloated, from 2017 to 2023
  ([13 background processes](https://community.adobe.com/questions-729/13-background-processes-360mb-general-bloat-why-1421573),
  [still bloated in 2023](https://community.adobe.com/t5/creative-cloud-desktop-discussions/why-is-adobe-creative-cloud-still-bloated-in-2023/m-p/14304104)).
  Adobe said in 2024 it is "working on reducing our resource footprint"
  ([Adobe community](https://community.adobe.com/t5/creative-cloud-desktop-discussions/adobe-background-processes/m-p/14554868)).
  Because the hub licenses the apps, signing out or going offline breaks them
  ([offline verification](https://community.adobe.com/t5/photoshop-ecosystem-discussions/cannot-verify-when-working-offline/td-p/14429652),
  [login every time](https://community.adobe.com/t5/lightroom-classic-discussions/need-to-login-every-time-i-use-lightroom-classic/m-p/12647393)).
  That clashes with our offline-first rule.
- JetBrains Toolbox is the well-liked hub: install, update, roll back and run several IDE versions side by side
  ([JetBrains](https://www.jetbrains.com/toolbox/app/)). A support reply recommends it because it "manages updates
  much better" ([JetBrains support](https://intellij-support.jetbrains.com/hc/en-us/community/posts/33323162483474/comments/36598386301842)).
  Its 2.0 upgrade reportedly lost settings ([Softpedia changelog](https://www.softpedia.com/progChangelog/Toolbox-App-Changelog-266781.html)).
  It works because JetBrains sells a dozen genuinely separate IDEs.
- Setapp: liked for value and discovery ([Yahoo Tech](https://tech.yahoo.com/general/articles/one-subscription-hundreds-mac-appsshould-180013651.html)),
  disliked for pricing and billing ([G2](https://www.g2.com/products/setapp/reviews),
  [Capterra](https://www.capterra.com/p/240554/Setapp/reviews/?page=2)).

**One app with modules**

- Affinity by Canva (October 2025) merged Photo, Designer and Publisher into one free app. Reviews are broadly
  positive ([Creative Bloq](https://www.creativebloq.com/design/design-software/affinity-by-canva-review-free-is-the-magic-number),
  [TechRadar](https://www.techradar.com/pro/affinity-by-canva-2026-review)). The complaints are about the required
  account and AI upsells, not about one app
  ([Creative Bloq debate](https://www.creativebloq.com/design/design-software/free-affinity-app-sparks-huge-debate-among-artists-and-designers),
  [TidBITS](https://tidbits.com/2025/10/31/canvas-affinity-combines-photo-designer-and-publisher-into-one-free-app/)).
  The separate apps are no longer sold ([MacRumors](https://www.macrumors.com/2025/10/31/canva-relaunches-affinity-free-app/)).
  Lesson for us: keeping standalone Lifer avoids the "you took my app away" reaction.
- Lightroom Classic lets you right-click the module picker and untick modules to hide them
  ([O'Reilly, 2018 book](https://www.oreilly.com/library/view/how-do-i/9781681984223/Text/chapter62.xhtml); Adobe's own page
  covers only hiding the whole picker, [Adobe help](https://helpx.adobe.com/lightroom-classic/desktop/workspace/workspace-basics.html)).
- Capture One's two ways to hold a library (catalogs and sessions) is a known pet peeve
  ([Fstoppers](https://fstoppers.com/capture-one/five-changes-better-capture-one-301818),
  [Capterra](https://www.capterra.com/p/200094/Capture-One-Enterprise/reviews/)). Lesson: one library model.
- DxO PhotoLab's library "always felt like a bit of an afterthought" ([Shotkit](https://shotkit.com/dxo-photolab-review/)),
  so users pair it with a separate asset manager ([DxO forum](https://forum.dxo.com/t/digital-asset-management-in-photolab/3394/63)).
  That is the gap an archive-hygiene app fills.
- Mylio Photos is praised for privacy and offline design ([Shotkit](https://shotkit.com/mylio-photos-review/)) but
  requires a login even when free ([AlternativeTo](https://alternativeto.net/software/mylio/about)).

**Sister apps**

- Lightroom vs Lightroom Classic: years of "Why did you name it the same bloody thing" and people buying the wrong
  one ([Adobe community](https://community.adobe.com/t5/lightroom/why-did-you-name-it-the-same-bloody-thing/m-p/9636731),
  [rename request](https://community.adobe.com/t5/lightroom-classic-ideas/p-change-app-names/idi-p/14660217)).
- Excire sells one engine as a plugin and as a standalone app, each with its own database, and the vendor tells
  people to "try both" ([Digital Camera World](https://digitalcameraworld.com/photography/photo-editing/excire-search-2026-review-ai-powered-image-searching-in-lightroom-classic),
  [Excire support](https://support.excire.com/portal/en/kb/articles/excire-foto-or-excire-search)).
  Lesson: Lifer and the master app must never hold two copies of one library.
- digiKam and showFoto come from one source package with clearly different jobs
  ([digiKam docs](https://docs.digikam.org/en/showfoto_editor/showfoto_overview.html)).

**Takeaway.** One app with hideable modes over one library is the best-received way to "use only what you need".
A standalone Lifer is fine as long as it is the same library, not a second one.

## The master app

### Modes and the All view

- **Settings > Modes** lists Wildlife, Vehicles, Sports and General, each with one line of description and a switch. This
  is the "switch between collections" screen; no launcher is needed.
- **The mode switcher** sits at the top of the sidebar once two or more modes are on: `All | Wildlife | Vehicles |
Sports | General`, showing only the modes that are on. One mode on: no switcher at all.
- **Each mode has its own home and pages.** Wildlife: Collection, Taxa, Review, iNaturalist. Vehicles: the
  group-by-any-axis page (VEH-1). General: Library (timeline and folders). Sports: added 2026-12-23; its pages,
  catalog and filing are a later decision. Like General, its photos carry no species.
- **All** shows the core pages across every mode: Library, Search, Map, Albums, Trips, Stats (core parts), Trash.
  A trip with birds and cars is one trip. Each photo carries a small mode marker in All.
- **Shortcuts:** the switcher uses the same keys in both apps where they overlap, under the shared keymap rule.
- **Off means invisible.** A mode that's off adds no sidebar item, first-run step, download or background job. Its
  photos stay in the library and come back when it's switched on again.

### First run

1. "What do you photograph?" Tick any of Wildlife, Vehicles, Sports, General (everything else). Nothing is preselected.
2. Pick the library folder (default `Pictures/<app name>`), and optionally add existing folders or drives.
3. Per mode, only what that mode needs:
   - **Wildlife:** today's regions and groups steps (`apps/web/src/pages/OnboardingPage.tsx:49`).
   - **Vehicles:** kinds and a shooter preset (VEH-1's existing switch-on screen).
   - **General:** nothing more.
4. The folder layout per mode is shown with a sensible default and "change any time" (see below), and isn't a
   required step.
5. If a Lifer library is found on this computer, step 1 starts with "Bring your Lifer library over" instead (see
   [Bring my Lifer over](#bring-my-lifer-over)).

A car person never sees a region or a pack.

## Core job: archive hygiene

The owner's point: the app makes RAWs, edits and originals stay straight on their own. Most of this exists in Lifer
today; the work is making it per mode instead of per species.

### What exists today

| Piece                         | What it does today                                                                                                                                                                             | Where                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Folder layout                 | Ordered folder levels: year, month, date, trip, country, province, place, and taxon levels. Presets: species, taxonomy, year, date, trip, location. Custom date patterns and fixed words.      | `packages/shared/src/folderLayout.ts:6-34`, `:48-51`                                       |
| Filing rules per file kind    | Separate rules for edits, RAWs, camera JPEGs, video and audio. Each can go to the library, a folder, or drives, filling one drive then the next or copying to every drive, keeping free space. | `packages/shared/src/folderLayout.ts:95-137`, `apps/api/src/uploads/managedFolders.ts:1-8` |
| Waiting for drives            | A file whose drive isn't connected waits in a holding folder, then moves with copy, verify (size and hash), record, then remove.                                                               | `apps/api/src/uploads/filingQueue.ts:1-7`                                                  |
| Reorganize                    | Re-files every managed original when the rules change, onto other drives too, and rewrites metadata.                                                                                           | `apps/api/src/uploads/reorganizeOriginals.ts:1-4`                                          |
| RAW and edit pairing          | Finds which imported JPEG a RAW belongs to: file name stem checked against capture time, then EXIF fingerprint.                                                                                | `apps/api/src/uploads/rawMatching.ts:1-2`, `apps/api/src/library/rawCatchUp.ts:1-2`        |
| Versions                      | Edits and exports of one moment grouped so the moment counts once, with a cautious rule: wrong merges are worse than missed ones.                                                              | `apps/api/src/uploads/versionGrouping.ts:1-6`, `apps/api/src/captures/versions.ts`         |
| Identical copies              | Finds byte-identical files.                                                                                                                                                                    | `apps/api/src/captures/identicalCopies.ts`                                                 |
| Archive health                | Rehashes every original about every 90 days to catch bit rot, missing or unreadable files.                                                                                                     | `apps/api/src/originals/health.ts:1-3`                                                     |
| Moving the library            | Moves the whole library folder, blocks writes while it moves, and recovers an interrupted move at startup.                                                                                     | `apps/api/src/settings/storageMove.ts:63`, `:206`                                          |
| Watched folders, card imports | Folder walks, watched folders, app staging, source trash after a verified import.                                                                                                              | `apps/api/src/library/watchedFolders.ts`, `apps/api/src/uploads/sourceTrash.ts`            |

### Where it is still wildlife-shaped

- **Filing rules are per person, not per mode.** `users.filing_rules` has one rule per file kind. A mode needs its
  own set: wildlife by species, vehicles by date and event, general by date or event.
- **Folder levels lack vehicle and general words.** General can already use year, month, date, trip and place.
  Vehicles needs make, model, event and registration levels (deferred in VEH-1, which files under
  `Vehicles/<year>/<date>`). General may want camera.
- **A species change moves files.** `managedFolders.ts` re-files when a species changes and names folders from the
  species (`apps/api/src/uploads/managedFolders.ts:399`). The same logic is needed for "moved to another mode".
- **Versions link only within one species** (`apps/api/src/uploads/versionGrouping.ts:6`, `:206`). For the other
  modes this becomes "within one mode", and for General simply "same shutter press or same XMP document id".
- **RAW pairing for vehicle photos** was deferred in VEH-1, so the import paths need checking per mode.

### What each mode adds

| Mode     | Default layout (changeable)                                                                                                                                                    | Extra hygiene                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Wildlife | Today's default (group, species), unchanged                                                                                                                                    | Nothing new                                                                        |
| Vehicles | `Vehicles/<year>/<date> <event>` (vehicles plan decision 3)                                                                                                                    | Make, model, event and registration folder levels; Photo Mechanic code lists later |
| General  | No single default: presets (by year and date, by date, events and trips), any layout, or one matched from a folder the user already keeps ([MOD-2](./mod-2-implementation.md)) | Nothing new; this is the core working without species                              |

## GPS tagging for every mode

What Lifer has today, all of it core already:

- **The map's "Needs placing" tray** lists photos with no location
  (`apps/web/src/components/map/NeedsPlacingTray.tsx`, on `PhotoMap.tsx`).
- **Bulk placing:** typed, pasted or placed on the map, for many photos at once, run in the background above 5,000
  photos, with Undo (`apps/api/src/captures/routes.ts:384-410`). Every change goes through one undo history
  (`apps/api/src/captures/locationHistory.ts:1-3`), which is held in memory and gone after a restart.
- **Written into files:** the GPS is rewritten into XMP sidecars in the background
  (`apps/api/src/captures/locationHistory.ts:64-73`).
- **Offline place search:** saved spots, then regions, then towns from the offline town list
  (`apps/api/src/places/locate.ts:1-5`). Suggested places from the user's own photo clusters
  (`apps/api/src/places/suggestions.ts:1-4`).

What's needed:

- **Make the places data core.** Region outlines and the town list arrive inside the species catalog seed today:
  the seed loader also upgrades region place names (`apps/api/src/species/catalogSeedUpdate.ts`, importing
  `upgradeRegionLocalities` from `apps/api/src/places/gazetteer.ts`). A Vehicles or General user must not load
  134,000 species to get place search. Split the seed into a small places part (core, every mode) and the species
  part (Wildlife only). Needs checking: how big the places part is and which tables it covers.
- **Keep wildlife-only rules in Wildlife.** Sensitive-species location handling stays wildlife-only.
- **Not proposed:** GPX or phone track-log geotagging, which the owner ruled out earlier.

## Getting finished edits out: Publish

### What exists today

- **Immich, inbound only, server only.** Lifer brings photos in from chosen Immich albums by reference and writes
  back only the species tags the user turned on (`apps/api/src/integrations/immich/sync.ts:1-5`,
  `apps/api/src/integrations/immich/client.ts:1-2`). The desktop app answers 404 to all of it
  (`apps/api/src/integrations/immich/routes.ts:1-3`).
- **Apple Photos keywords, Mac only.** Lifer sets species and tag keywords on photos already in Photos and never
  imports (`apps/api/src/integrations/applePhotos/send.ts:1-4`).
- **Album and portfolio export:** copies an album's photos into a chosen folder, never touching the library
  (`apps/api/src/albums/export.ts:1-3`, `apps/api/src/portfolio/routes.ts:188`).
- **The phone** already gets renditions of the library through pairing and sync.

Nothing today sends the finished edit of each moment somewhere on its own, keeps it up to date, or works from the
desktop to Immich.

### The plan: destinations and a publish ledger

A **destination** is a place finished edits go: a folder, an Immich server, Apple Photos, later Google Photos. Each
has a **rule** for what goes there and how:

- **What:** finished edits only (each moment's chosen version, never the RAW), filtered by mode, album, trip, rating
  or tag. Default: every finished edit in the modes you pick.
- **Metadata written:** capture time with time zone, GPS (unless the photo's place is private or a sensitive
  species), caption, keywords (species or vehicle names, tags), and album name. For Immich, the album is created or
  reused by name. For a folder, metadata goes into the file and the folder follows its own layout (for example
  `<year>/<album>`).
- **Updates:** when an edit is replaced by a newer version, the destination gets the new file. For Immich: upload
  the new one and move it into the same albums, and with the user's permission archive the old one. Lifer never
  deletes anything in a destination unless the user turned that on for it.

**No duplicates, safe to re-run.** One table records, per version and destination, what was sent: the remote id or
file path, the content hash, and the metadata hash. A run sends only what's missing or changed. If the ledger is lost
or the destination already held the file, the destination is checked by content hash first. Folders compare the
hash; for Immich, the upload's checksum should be reported as a duplicate (needs checking against the Immich API
version Lifer supports, `apps/api/src/integrations/immich/client.ts:9`).

**Runs like filing does.** A background job, resumable, never blocking the user. A destination that's offline (NAS
asleep, Immich down) waits in a queue like `filingQueue.ts` and catches up later. Status shows per destination:
"412 sent, 3 waiting for the server".

**Order of destinations:**

1. **A folder.** The simplest, and it covers a NAS share, Syncthing, Dropbox, OneDrive, iCloud Drive, a photo
   frame, and Google Photos through its desktop uploader. Builds on album export.
2. **Immich, from desktop and server.** Today's client gains upload and album calls. Upload is a new write into the
   user's Immich and must say so plainly when linking.
3. **Apple Photos (Mac).** Importing into Photos is new: today Lifer only sets keywords, using AppleScript because
   PhotoKit can't write keywords (`apps/api/src/integrations/applePhotos/scripts.ts:1-3`). Needs a check on what
   PhotoKit's add-only access allows ([PhotoKit](https://developer.apple.com/documentation/photokit.md)).
4. **Google Photos directly.** Only after checking Google's current API terms for third-party uploads and album
   management. Until then, the folder route covers it.

**Scope test.** Immich, Apple Photos and Google Photos are far better places to view and share photos. Lifer
shouldn't compete there; its job is to hand them the right file with the right metadata, once. That fits Lifer's
goal and no third party does it: none of them link a RAW to the edit exported from it
([Immich stacks are manual](https://www.Github.com/immich-app/immich/discussions/2479),
[Apple Photos loses RAW+JPEG pairing after outside edits](https://forums.macrumors.com/threads/photos-edited-by-third-party-apps-will-no-longer-switch-between-jpeg-and-raw-in-photos.2238194/),
[Lightroom RAW+JPEG stacking request](https://community.adobe.com/t5/lightroom-classic-ideas/p-improving-raw-jpg-stacking/idi-p/12729242)).

## Standalone Lifer and the master app

### How the two relate

**Two builds of one codebase.** The vehicles branch shows the mechanism: `tauri.vehicles-test.conf.json` overrides
the name and identifier, and a `vehicles-test` Cargo feature (branch `apps/desktop/src-tauri/Cargo.toml:18-19`)
changes ports (`src/api.rs:14`), where settings live (`src/api.rs:360`) and the start screen (`src/lib.rs:125`).
Tauri calls this pattern flavours, and the identifier also decides the app's data folder
([Tauri configuration files](https://v2.tauri.app/pt-br/develop/configuration-files/),
[config reference](https://v2.tauri.app/pt-br/reference/config/)).

|                     | Lifer (standalone)                                                                     | The master app                                                                        |
| ------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Identifier          | `app.lifer.desktop`, unchanged (`tauri.conf.json:5`)                                   | New                                                                                   |
| Modes               | Wildlife only; no switcher, no Modes page                                              | Any; switcher and All                                                                 |
| Bundled data        | Species catalog seed, as today (`tauri.conf.json:36`)                                  | Places seed only; species loads when Wildlife is switched on                          |
| Update feed         | Today's `latest.json` (`tauri.conf.json:47-49`)                                        | Its own `latest.json` in the same release                                             |
| Library default     | `Pictures/Lifer` (`apps/desktop/src-tauri/src/commands.rs:385-387`)                    | `Pictures/<app name>`, or the Lifer library after bringing it over                    |
| API and phone ports | 4310 and today's phone port                                                            | The same ports, so the Lightroom plugin and phone find whichever app owns the library |
| Version             | Same number, same release run                                                          | Same                                                                                  |
| Server (Docker)     | One server image for both: Lifer-only is just Wildlife being the only mode switched on | Same image                                                                            |

Why not let Lifer simply update into the master app? Because the owner wants Lifer to stay its own focused
download, and renaming an app people already use is the Lightroom-naming trap. Lifer's identifier, name, icon and
data folders stay exactly as they are.

Why not two codebases? Every archive fix would have to land twice. One codebase keeps Lifer and the master app at
the same quality forever.

### Bring my Lifer over

**On a desktop.** From the master app's first run, or Settings, "Bring your Lifer library over". The master app:

1. **Checks.** Lifer isn't running (it asks Lifer to quit through the shared lock below). Both apps are the same
   version; if not, it asks to update the older one first. There is room for a safety copy.
2. **Makes a safety copy of Lifer's database, not of the photos.** It clones Lifer's database folder into its own
   data folder. It uses a copy-on-write clone where the disk supports it (APFS, Btrfs, XFS), else a plain copy,
   the same approach the Postgres upgrade already uses (`apps/desktop/src-tauri/src/pg_upgrade.rs:15`). Originals
   are not copied or moved: the library folder and every drive stay where they are, and the clone points at them
   as Lifer did.
3. **Carries the links over** with the database. API keys, the Lightroom plugin's key, iNaturalist sign-in
   (migration `075_inaturalist_sync.sql`) and sync cursors live in the database. The rest are copied files:
   - desktop settings (`apps/desktop/src-tauri/src/store.rs:39-58`);
   - the NAS server link (`server-link.json`, `apps/desktop/src-tauri/src/server_link.rs:16-30`);
   - the phone pairing certificate (`companion-cert.pem` and `companion-key.pem`,
     `apps/desktop/src-tauri/src/companion_listener.rs:80-81`), so a paired phone that pins its fingerprint keeps
     working with no new pairing;
   - window state.

   `~/.lifer/settings.json` is already outside app data (`apps/desktop/src-tauri/src/api.rs:355-359`), so it
   needs no copy. The models cache can be shared or downloaded again (`model_cache.rs:1-4`).

4. **Upgrades and checks the copy.** The master app starts on the copy and runs its migrations; existing photos
   become Wildlife photos by the column default. Then it verifies: row counts per table match the source, a sample
   of originals resolve to the same files, and the instance id is unchanged. Keeping the instance id is what lets
   the NAS server, the phone and sync carry on as if nothing happened.
5. **Hands over.** Only after the checks pass, it writes a "moved to the master app" marker into Lifer's data
   folder, like today's "library moved" marker that Lifer already follows at launch (`api.rs:361-366`). From then
   on, opening Lifer shows "Your library now lives in <app name>", with Open and Move back. Lifer never writes to
   its old copy again.
6. **Keeps the old copy** as a backup. Settings shows it with its size and a Remove button. Nothing is deleted
   automatically.

**Safety rules:**

- **The old library is untouched until the copy is verified.** Steps 1 to 4 only read Lifer's files.
- **Resumable.** A step marker in the master app's data folder records how far it got, the same way an interrupted
  library move is recovered at startup (`apps/api/src/settings/storageMove.ts:206`). A rerun picks up at the last
  finished step, or starts the copy again if it was half done.
- **No duplicates if run twice.** Once the marker says "handed over", running it again finds the same instance id
  already here and does nothing.
- **Never blocks the user.** It runs as a background job with progress. A big copy on a disk without copy-on-write
  can take minutes, and the window stays usable.

**If the master app already has photos** (someone started with General, then brings Lifer over), the copy isn't
enough: two libraries must merge. That reuses the sync machinery, which already merges two libraries without
duplicates: photos match by fingerprint, edits by newest-wins, deletions by tombstones
([desktop and server sync](./desktop-server-sync.md), "How it works" 4 and 5). One new piece is needed: today a push
uploads originals, and here the originals must be referenced where they are, never copied. This is the larger job,
so it comes after the empty-library case (MOD-4b). Until then, the first run offers Bring over before anything is
imported, and a non-empty master app says plainly that merging comes in a later update.

**With a NAS server library.** There is one server image, so there is nothing to bring over on the server itself:
each person switches modes on in Settings. A master desktop app links to an existing Lifer server exactly as Lifer
does, by instance id ([sync plan, journey B](./desktop-server-sync.md)). If the person's desktop Lifer was already a
mirror of that server, bringing it over keeps the server link, so the mirror carries on.

### If both apps are installed

- **One library, one writer.** Every library records which app owns it. The app that doesn't own it shows where
  the library lives and offers Open. It never starts a second database on the same files.
- **A shared lock.** Both apps use the same API port (4310) and phone port, so only one can serve at a time. That
  is also what keeps the Lightroom plugin (`integrations/lightroom-classic/lifer.lrplugin/LiferApi.lua:15` uses
  `127.0.0.1:4310`) and the phone pointing at the right app. Opening the second app while the first runs brings the
  first forward, via a small shared lock file in a family folder next to `~/.lifer`.
- **A newer schema is never opened by an older app.** Both ship in the same release, so versions match. If one
  updated first, the other says "Update to open your library" and writes nothing.
- **Needs checking:** where the Lightroom plugin is installed from. It ships inside the app's resources
  (`tauri.conf.json:33`), so removing Lifer after bringing it over must not break the plugin. The master app should
  offer to point Lightroom at its own copy.

### Dropping back to Lifer only

- **Simplest:** switch the other modes off in the master app. Nothing is deleted.
- **Or move the library back to Lifer.** "Move back" reverses the handover: Lifer becomes the owner again, opens
  the library, and sees only Wildlife photos, because its `captures` view filters to wildlife. Vehicle and general
  photos stay safe in the database, and Settings > Library says "312 photos in other modes are kept; open them in
  <app name>". Their files stay where their filing rules put them.
- **Version rule:** Lifer must be at least the master app's version to open the library, which the shared release
  train guarantees.

## Architecture: core plus modes

### What is core and what is a mode

| Core (every mode)                                                                 | Wildlife                                                                        | Vehicles                                    | General                       |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------- |
| Import, folder and card imports, watched folders, Immich and Apple Photos sources | Species catalog, packs, regions and checklists                                  | Vehicle subject catalog                     | No catalog                    |
| Filing rules (per mode), drives, filing queue, Reorganize, archive health, trash  | Life list, Collection, Taxa Explorer, rarity                                    | Group-by-any-axis page, chip row            | Library: timeline and folders |
| RAW and edit pairing, versions, identical copies                                  | Species matching, Review's species suggestions, breeds                          | Make, model and kind suggestions, later OCR | No matching                   |
| Search (CLIP text, similar photos), smart tags                                    | iNaturalist, eBird import, sensitive species, seasonality, hotspots, range maps | Facet tags (event, number, livery)          | Plain tags                    |
| Map, GPS tagging, places, trips, albums, shares, portfolio, Publish               | Species parts of Stats and year in review                                       | Stats by make, event, airport               | Stats by camera, place, year  |
| Sync, the Lightroom plugin, the phone, the plugin host (Cull)                     | Phone Identify and offline ID                                                   | Phone browse by axis (VEH-4)                | Phone browse and search       |

### Where wildlife is assumed today (the seams)

- **Every capture needs a species:** `species_id uuid NOT NULL`
  (`packages/data-pipeline/migrations/002_phase2_app.sql:45`). 114 non-test API files mention `species_id`.
- **The `captures` view** has been a view over `captures_all` since `061_captures_trash.sql:21`, rebuilt most
  recently in `236_capture_subject_score.sql:8` with no mode filter. 76 non-test API and core files read it.
- **The vehicles branch's answer, adopted for every mode.** `240_vehicles.sql:13-25` on the branch adds
  `captures_all.domain` (default `wildlife`) and a CHECK that only wildlife rows carry a species. It also makes the
  `captures` view wildlife-only and adds `library_captures` across all domains. Here the CHECK allows `wildlife`,
  `vehicles`, `general` and `sports`. Shared features move to `library_captures` one at a time, each with a test. Known
  merge hazard: main's migration 236 rebuilds `captures` without the filter, so the merged migration must be
  renumbered above main's latest (MOD-1's `241_user_modes.sql` today), and its domain column, CHECK and views are
  already on main in `240_capture_domain.sql`.
- **First run forces region and packs.** Collection sends a fresh desktop install to onboarding
  (`apps/web/src/pages/CollectionPage.tsx:124-129`, `:442-443`, rule at
  `apps/web/src/pages/collection/useFirstRunRegion.ts:7`), and so does a new account
  (`apps/web/src/pages/LoginPage.tsx:80`).
- **The species catalog loads on every new install** from the bundled seed (`tauri.conf.json:36`,
  `apps/api/src/index.ts:347`, `apps/api/src/species/catalogSeedUpdate.ts:1-2`).
- **Collection is home** (`apps/web/src/App.tsx:273`) and is imported eagerly (`App.tsx:7`), so every launch parses
  it.
- **The sidebar is fixed** (`apps/web/src/components/AppSidebar.tsx:346-377`).
- **Stats is species-first** (`apps/api/src/stats/overview.ts`, 33 species references).
- **Sync joins species** (`apps/api/src/sync/changes.ts:209`), so non-species photos would never sync until that
  becomes a left join.
- **Non-wildlife photos are set aside.** The wildlife check calls "a car" and similar not wildlife
  (`apps/api/src/species/wildlifeCheck.ts:29`), and such photos go to the set-aside list
  (`apps/api/src/library/setAside.ts:1-3`, migration `216_set_aside_not_wildlife.sql`). With General on, they
  become General photos instead. This is the cheapest seam.
- **Filing and versions follow species** (`managedFolders.ts:1-8`, `:399`; `versionGrouping.ts:6`, `:206`).
- **The phone is wildlife-shaped:** tabs are Collection, Gallery, Albums and Identify
  (`apps/mobile/src/navigation/tabs.ts:6-11`), offline ID downloads a 300 MB model and species vectors
  (`apps/mobile/src/identify/offlineId.ts:1-4`), and standalone use is built on packs
  (`apps/mobile/src/standalone/packs.ts`).

### Switching modes on and off, and load cost

- **One setting: the modes switched on, per person.** The build sets the install default (Lifer: Wildlife,
  locked). Existing accounts get Wildlife by migration, with no prompt.
- **Web:** the sidebar, home route, Settings sections, Review tabs and command palette read it. Mode pages are
  lazy-loaded, Collection included.
- **API:** routes stay registered, but each mode's background work runs only when someone has it on. The speed
  review shows what Wildlife costs someone who doesn't want it:
  - the catalog seed load;
  - the 7.35 MB pack index and 1.7 MB region list on first paint;
  - the 25-million-row hotspot table and its background species index (commit `02ffc290`);
  - the tree-of-life rebuild on the main thread (`apps/api/src/collection/tree.ts:334`).

  A Vehicles or General user pays none of these, and Wildlife users lose nothing.

- **Downloads per mode:**
  - Core: the CLIP model and the subject detector, for search, similar photos and the mode checks.
  - Wildlife: the species seed and the region packs picked.
  - Vehicles: nothing at first, since VEH-1's starter catalog is in its migration.
  - General: nothing.
- **Offline first:** a network failure never hides a mode's installed data.

### How a photo moves between modes

- A photo has exactly one mode. "Move to Wildlife / Vehicles / General" changes that one column, with Undo, as
  VEH-1's Move to Vehicles already does. The files follow the new mode's filing rule, through the filing queue.
- Moving out of Wildlife keeps its species links (VEH-1 keeps `capture_species` rows), so moving back restores them.
- On import: Wildlife matching first (if on), then the vehicle check (if on), then General (if on). With only
  General on, nothing is matched.

## General mode

The smallest useful version is the core with no species: Library (timeline and folder tree), per-mode filing,
pairing, versions, identical copies, drives and health, search, map and GPS tagging, trips, albums, and Publish.
Left out: faces, editing, phone backup and family sharing.

**Scope test.** It fits Lifer's goal only as archive hygiene for photographers, not as a family photo app. Third
parties view and share better:

- Immich has faces and phone backup
  ([comparison](https://dev.to/selfhostingsh/immich-vs-google-photos-can-self-hosted-replace-google-9o)).
- Apple Photos is the easiest everyday viewer.
- digiKam has deeper metadata, but versions only for edits made in digiKam
  ([digiKam features](https://www.digikam.org/about/features/)).
- Lightroom edits.

None of them files RAWs and edits across drives and links each edit to its RAW. With Publish, General mode
feeds those viewers instead of competing with them. Where it is weak: no faces, no editing, no shared family
library. Say so on the website, and point Google Photos refugees to Immich.

## Preen in the family

The rules don't change. Preen is a separate, closed, paid app; Lifer never loads Preen code, Preen never reads
Lifer's database, and Preen works fully on its own (Preen culling spec, "Legal guardrails" and "Distribution").

- **Same entry in both builds.** The hideable Cull entry and offer page are data
  (`apps/web/src/data/suggestedApps.json`, shown by `AppSidebar.tsx:298-317`, installed by
  `apps/desktop/src-tauri/src/plugin_install.rs`), so Lifer and the master app show the same entry, behind the
  same "Show suggested apps" switch. In the master app the offer words must suit any mode, not only lifers. Preen
  already plans for people, landscape and general culling (Preen `docs/beyond-wildlife.md`). The words stay on the
  offer page.
- **Handoff.** Preen sends keepers through the public import scope, as today. They land in whichever mode the
  import decides, so Preen needs no knowledge of modes. A culling app also sends facet tags (confirmed and suggested, each with a
  source) through the import API (SPT2-05). Only user data crosses, never pack data, and no face data crosses apps.
- **Look and keys.** Shared keymap and the same theme inside the window through the plugin host.
- **Bring over keeps Preen working.** Preen's key lives in the database and the port stays 4310, so a paired Preen
  finds the master app after a bring-over. Needs checking against Preen's own connection code.
- **No new mentions** of Preen anywhere else. Server and browser never show the offer.

## Brand marks and icons for the family

### What we have today

- **Interface icons are one meaning each, drawn as inline SVG from one module.** Lifer's web sidebar draws 18 px
  line icons "to sit with SF Symbols' weight" (`apps/web/src/components/AppSidebar.tsx:70`, the `ICONS` set at
  `:90`). The phone uses the real platform symbols: SF Symbols on iPhone and Material names on Android
  (`apps/mobile/src/ui/Icon.tsx:6-45`). Preen picks SF Symbols shapes on macOS and Fluent System Icons on Windows
  and Linux, from one icon module, one meaning per icon (Preen `docs/preen-ux-plan.md`, "Iconography").
- **The only brand marks inside the interface are two birds:** Lifer's perched bird
  (`apps/web/public/branding/icon.png`) and Preen's heron head (`preen.png`, used by the Cull entry through
  `suggestedApps.json`).
- **Wildlife colour and illustration:** one colour per broad taxa group (option B, signed off 2026-10-25) and
  maintainer-drawn group tile illustrations (`docs/design/visual-language/summary.md`, "Decision"). Map clusters take
  the colour of their main group.

### Icons that are wildlife-specific today

| Icon or visual                                                        | Where                             | In the master app                                                                                                               |
| --------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Phone Identify (`binoculars.fill`)                                    | `apps/mobile/src/ui/Icon.tsx:10`  | Wildlife only, as now                                                                                                           |
| Phone Regions (`globe.americas.fill`), Target (`scope`), Seen (`eye`) | `Icon.tsx:13`, `:18-19`           | Wildlife only. Target and Seen keep their meaning; vehicles' "collect" axes (VEH-3) reuse them only if the meaning is identical |
| Collection (a 2x2 grid)                                               | `AppSidebar.tsx:91`, `Icon.tsx:6` | Stays Wildlife's home. General's Library needs its own icon (a photo stack or calendar), so the grid keeps one meaning          |
| Taxa group colours and group tiles                                    | visual-language summary           | Wildlife only. Vehicles' kinds (car, aircraft, boat) use platform symbols at first, not new illustrations                       |
| Map clusters coloured by taxa group                                   | visual-language summary, "Map"    | In Wildlife, as now. In All, Vehicles and General, clusters use the neutral accent; mode is shown by symbol, never colour alone |
| Gallery, Albums, Map, Stats, Search, Review, Settings                 | `AppSidebar.tsx:92-101`           | Already neutral; shared by every mode                                                                                           |

### Three directions

**A. A silhouette for every mode.** Each mode gets a drawn flat silhouette in the same hand as the perched bird and
heron: the bird for Wildlife, a car in profile for Vehicles, a mountain with a sun for General. The master mark
shows the three together.

- For: the strongest family look; the switcher becomes a row of little brand marks.
- Against: it adds brand glyphs to the interface, breaking today's "only two birds" rule. A single car shape
  leaves out aircraft and boat people and dates quickly. It is three new marks to draw well.

**B. A bird-rooted master mark.** The master app's mark is a nest: a place where things are kept safe, which is
exactly the archive's job, and kin to the perched bird and the heron. Modes in the switcher use platform symbols,
and Wildlife uses Lifer's bird.

- For: one new mark, and a clear family of three birds' things across Lifer, Preen and the master app.
- Against: a car or general photographer meets a bird-themed app, which is the problem the owner raised.
  Wildlife's bird next to plain symbols for the other modes looks uneven.

**C. A neutral master mark in the family's drawing style, platform symbols for modes (recommended).** The master
mark is drawn in the same flat style, corner radius and palette as the perched bird and heron, but of a neutral
subject that says "kept in order": for example three photo prints squared into a neat stack, or a filing tab on a
frame. Inside the app the mode switcher uses platform symbols with a text label:

| Mode     | macOS (SF Symbols) | Windows and Linux (Fluent)                                                                                              | Phone (iOS / Android)           |
| -------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| All      | `square.stack`     | Stack                                                                                                                   | `square.stack` / `layers`       |
| Wildlife | `bird`             | an animal symbol (needs checking: Fluent has no bird we know of; else a small Lifer-drawn bird in the same line weight) | `bird` / `pets` or a drawn bird |
| Vehicles | `car`              | Vehicle Car                                                                                                             | `car` / `directions_car`        |
| General  | `photo`            | Image                                                                                                                   | `photo` / `photo_library`       |

Symbol names need checking against the current SF Symbols and Fluent sets before drawing.

- For: keeps the one-meaning icon rule and the "two brand birds" rule. Reads as native on every platform, and
  is neutral for car and general photographers.
- How the family still shows: the three brand marks (master, Lifer's bird, Preen's heron) share one drawing style
  and sit side by side on the website, installers and About boxes.
- Against: the family look lives in the brand marks, not inside the switcher.

**Recommendation: C.** It answers the owner's worry directly (no bird for a car person) without inventing brand
glyphs per mode. Lifer itself is untouched: its perched bird stays its app icon and in-app mark.

### Names and accent colours (decided 2026-12-23)

- **Beaver** is the master app (working title; beavers build dams). Its accent is a neutral graphite, so each
  mode's colour stands out inside it: `#5b5750` on light (white text 7.2:1), `#77726a` on dark (3.8:1 on the dark
  canvas).
- **Clutch** is the Vehicles mode, and the name for a vehicles-only download if one is ever made (MOD-8). Its colour
  is a slate blue in the same family as Lifer's sage green (`#68745e`) and Preen's rust red (`#a5432a`): `#4a6a8a`,
  link `#3d5873` on light and `#a9bfd6` on dark.
- Wildlife keeps Lifer's green. General and Sports colours are still to choose.
- The build overlay sets these in `theme.css` (MOD-3); Lifer itself keeps green.

### App icons

- **Lifer:** unchanged, the perched bird, every platform.
- **The master app:** the new mark on its own background shape, so the two are easy to tell apart in the Dock,
  taskbar and Start menu when both are installed. Per platform: macOS's layered icon format at the current system
  size, a Windows `.ico` and Start tile, and a Linux PNG set plus Flatpak metadata if it goes to Flathub. The same
  build overlay that sets the name sets the icon.
- **Phone:** one app (decision 12). It keeps Lifer's bird until the master app's name exists, then takes the master
  mark.
- **The Cull entry** keeps Preen's heron in both builds.

## Repos and code drift

### One monorepo for Lifer, its modes and both builds

Everything open source stays in the existing `lifer-app` repo:

- **Modes are folders, not repos.** Core stays in `packages/core`, `packages/shared` and the shared API and web
  code. Each mode's code sits in its own folder per app (for example a mode folder under `apps/api/src` and its
  pages under `apps/web/src/pages`), registered with a mode id. The phone stays one app.
- **Builds are variants, not forks.** Lifer and the master app are config overlays plus a Cargo feature, the
  pattern the vehicles branch already uses (`tauri.vehicles-test.conf.json`, the `vehicles-test` feature in
  `apps/desktop/src-tauri/Cargo.toml:18-19` on the branch). No code is copied between builds.
- **The server image is one image** for both, with modes as a setting.

**What CI must check so no change breaks one build unnoticed.** Today's workflows are `ci.yml`,
`desktop-build.yml`, `release.yml` and friends (`.github/workflows/`). Add:

- **The API and web test suites run under three mode sets:** Wildlife only (Lifer's setup), all modes on, and
  General only. The wildlife fixtures must pass unchanged in the first two.
- **A guard test** that fails if the `captures` view ever returns a non-wildlife row, and one that fails if a
  Wildlife-only install starts any non-wildlife background job, or a General-only install starts a wildlife one
  (catalog seed, pack index, hotspot indexing).
- **A first-run smoke test per build.** Lifer reaches regions and packs. The master app with only General ticked
  reaches the library without ever requesting the pack index or regions.
- **`desktop-build.yml` builds both variants** on macOS, Windows and Linux for every release, and at least once a
  week on main. `release.yml` publishes both, with the same version and separate update feeds.
- **A bring-over test:** a Lifer-built database fixture brought over into the master app, then moved back, with row
  counts and the instance id checked both ways.

### Preen: separate, closed repo, kept in step three ways (decided)

Preen stays in its own private repo (`~/Development/preen-app`). The owner chose all three of these, with one rule:
**the drift check runs only in Preen's CI, never in Lifer's.** Lifer's public repo and CI reveal nothing about
Preen's code, its file layout, or what it copies.

1. **A versioned public contract, tested on both sides.**
   - Lifer's side: the generic import, user-data and pairing API, described in Lifer's OpenAPI document
     (`apps/web/src/api/openapi.gen.json`), carries a version, and Lifer's own tests check it the way any client
     would. They test the public contract, never a particular app.
   - Preen's side: Preen's CI runs its Lifer client against a real Lifer build at the version it supports, and
     against Lifer's main branch to warn early.
   - Breaking changes to the contract need a version bump and a deprecation window, like any public API.
2. **A small owner-only shared package under a licence Preen can use.** The keymap, design tokens and icon module
   move into one small package that the owner publishes under a permissive licence (MIT), separate from Lifer's
   AGPL code. It holds nothing Preen-specific, so it says nothing about Preen. Lifer and Preen both depend on a
   tagged version of it.
   - Owner-only: CODEOWNERS on the package's folder, and outside contributions to it are not accepted (or only with
     the contributor agreement below), so it stays the owner's to license.
3. **A drift check in Preen's CI.**
   - Preen keeps its own list of the Lifer files it copied, with their upstream path and hash, inside Preen's repo.
   - Preen's CI checks out Lifer's public repo, compares each copied file and the shared package version, and fails
     when something drifted. A person then decides whether to take the change.
   - The same job runs `git blame` on each copied upstream file and fails if any line came from someone other than
     the owner. That catches outside code before it is copied into a closed product.

**Copyright.** The owner holds sole copyright of Lifer today, which is what allows copying their own Lifer code into
closed Preen. Once Lifer accepts outside contributions, those lines belong to their authors under the AGPL and must
not go into Preen. So, before the first outside contribution is merged, either:

- adopt a contributor agreement that lets the owner also license contributions under other terms (the Preen culling
  spec already calls for one, "Legal guardrails"); or
- keep the shared package and any area Preen copies from owner-only.

The `git blame` check above is the backstop either way.

## Branded downloads (later and optional)

A car photographer searching for "car photo organiser" won't find "Lifer Wildlife Archive". The same build
mechanism could ship a vehicles-named download that is the master app opening in Vehicles.

**Is it worth it?** Not now, and maybe only ever for Vehicles:

- Desktop isn't sold in app stores today, so store search is a small part of discovery. A website page for car and
  plane photographers ("organise your car and aircraft RAWs") gets most of the benefit for a fraction of the work.
- Each name adds an update feed, a website, support and a crash-report tag. Signing reuses the same Apple and
  Windows certificates, so that part is free.
- Two names on one computer need the same one-library rule as Lifer and the master app, which this plan builds
  anyway. A third name adds little new risk once that works.
- Phone stores are different: each listed phone app needs its own bundle id
  ([Android build variants](https://developer.android.com/build/build-variants); today `app.lifer.mobile`,
  `apps/mobile/app.json:9,31`).

Revisit after Vehicles' VEH-2 (OCR, better IDs), if car people find the master app hard to discover.

## Phases

Sizes: **S** is days, **M** is one to three weeks, **L** is a month or more of focused work. Rough, excluding review.

**MOD-1: Core and Wildlife split, invisible (L).**

- Domain column and both views from the vehicles branch, renumbered (the merge hazard).
- The modes setting, with existing accounts defaulting to Wildlife by migration.
- Wildlife background work gated on Wildlife. Collection made lazy.
- Sidebar, home route, onboarding redirect, Review, Stats and command palette read the setting.
- Shared features moved to `library_captures` one by one, each with a test. Sync's species join made a left join.
- Split the catalog seed into places (core) and species (Wildlife).
- Check: Lifer looks and behaves exactly as today. Wildlife tests pass unchanged, and a screenshot pass of every
  page matches.

**MOD-2: General mode and per-mode filing (M to L). Done** ([plan](./mod-2-implementation.md)): waves 1 to 5 shipped. The MOD-1 statements about what is shown are left for MOD-3.

Owner decisions, settled:

- **Which folder a new trip or event files into under the "Events and trips" layout.** It follows the layout: a
  trip or event started under a General layout with event or trip branches files its General photos by the branch
  for its kind (`Events/` or `Trips/`), and switching the kind refiles them, with Undo (`trips.follows_layout`).
  Wildlife photos still go in the trip's own folder; a matched folder or a folder the user picks still wins.
- **The layout matcher's fit threshold.** Kept at 70 percent (`FIT_SHARE` in `library/layoutMatch.ts`): the owner
  confirmed the matcher's proposal on their real library.

- Filing rules per mode, General's default layout, Move to another mode with files following.
- Versions linking within a mode. Not-wildlife photos become General photos when General is on.
- The Library page (timeline and folders) and core Stats.
- Left over from MOD-1, needing General's filing rules or copy: pairing a RAW with a species-less photo (uploads
  `rawMatching.ts`, `raw.ts`, `library/reimport.ts`), saving a frame from a General video (`videoFrame.ts`), the
  gallery and album/trip photo grids moving to `library_captures` together with the album and trip counts, covers,
  cover picks and excluded count (`albums/routes.ts`, `trips/routes.ts`, `lib/autoCovers.ts:58`, `trash.ts:312`)
  and the album suggestions' pre-filters (`albums/suggestions.ts`), the version link candidates
  (`captures/versions.ts:270`, `:327`) with `describeCandidates`, a photo API mark (`userdata/writeRoutes.ts:186`)
  with `applyPhotoMarks`, a species-less photo in the metadata template preview, and Review with Wildlife off (the
  set-aside folder list and the species-review empty state wording). Album membership, tags, trip membership, the
  library records file, shares and portfolio already take every mode.
- Seen in MOD-1's General-only screenshots: Stats still has the "Tree of life" button, the Birds/Mammals/Other
  series and "Best month: N lifers"; Explore, the archived, hidden and sensitive species pages, the Species, Regions
  and Offline data settings and Year in review ("N new species") still open by direct address. Gate them on Wildlife.

**MOD-3: The master app build (M). Done** ([plan](./mod-3-implementation.md)).

- The config overlay and Cargo feature, its update feed and its default library folder.
- The Modes page, the mode switcher and All view, and the "What do you photograph?" first run.
- The shared lock and the one-library, one-writer rule.
- The master mark and app icons (direction C), the mode symbols, and a neutral Library icon.
- CI: both builds on all three systems, the three mode-set test runs, the guard tests and first-run smoke tests.
- Separately, at any time: move the keymap, tokens and icon module into the owner-only MIT package, and set up
  Preen's drift check and contract tests in Preen's repo.

**MOD-4a: Bring my Lifer over, into an empty master app (M). Done on macOS** ([plan](./mod-4-implementation.md); the Windows and Linux runs are still to do). Clone, carry links, verify, hand over, Move back,
resumable. Spike first on all three desktop systems, including copy-on-write cloning and the Lightroom plugin path.

**MOD-4b: Merge into a master app that already has photos (L). Done on macOS** ([plan](./mod-4-implementation.md); the Windows and Linux runs are still to do). Sync's
fingerprint merge with originals referenced in place.

**MOD-5: Publish (M per destination).** The ledger and a folder destination first, then Immich from desktop and
server, then Apple Photos. Google Photos after an API terms check.

**MOD-6: Vehicles as a mode (M). Done** ([plan](./mod-6-implementation.md)). Rebase VEH-1 onto the MOD-1 seams and add vehicle folder levels. Only with the
owner's go on the branch.

**MOD-7: Phone (M).** Tabs follow the desktop's modes (Identify only with Wildlife), plus General browse by date and
place.

**MOD-8: Branded downloads (M each, optional).** Only if the discovery problem shows up.

The master app's first public release is MOD-1 to MOD-4a, plus the folder destination from MOD-5 if it's ready:
hygiene, General, modes and bring-over.

## Migration for existing Lifer users

- Nothing changes unless they choose to. Lifer keeps its name, icon, identifier, data folders, update feed and
  library.
- Every existing photo gets the Wildlife mode by the column default, and the `captures` view returns exactly
  today's rows.
- Lifer has no Modes page and no switcher. The only new thing a Lifer user may ever see is "Bring over" if they
  install the master app themselves.

## Risks

- **Views drifting.** Any future migration that rebuilds `captures` without the mode filter leaks other modes into
  wildlife. A test must fail if `captures` returns a non-wildlife row.
- **Wildlife getting worse by accident** while 76 files move views. One test per move.
- **Two writers on one library** if the shared lock fails, for example after a crash leaves a stale lock. The lock
  must check that the owning process is really alive (the Postgres upgrade already tracks a pid,
  `pg_upgrade.rs:66`).
- **Same instance id in two databases** (the old Lifer copy and the master app). Safe only while the old copy is
  never opened for writing. The "moved" marker enforces it, and Remove backup ends it.
- **Publishing duplicates or overwriting** in someone's Immich or Apple Photos. The ledger, hash checks and
  "never delete unless turned on" are the guard. Every destination needs a dry run with counts before the first
  send.
- **Testing load:** two builds, three modes, desktop and server.
- **General chasing Google Photos.** Faces, sharing and phone backup are deep holes. Keep the scope test in front
  of every request.
- **The places seed split** may be bigger than it looks (needs checking).
- **Maintainer time** for a second app's website, support and release notes.

## Open decisions (each with a recommendation)

1. **The master app's name. Settled: Beaver.** Recommended a neutral name without "wildlife", chosen before MOD-3, with Lifer kept
   as "Lifer Wildlife Archive". "Lifer" is birding slang, so it won't speak to car or general photographers.
2. **Build a separate launcher?** Recommend no. The Modes page and switcher do the job.
3. **Lifer and the master app: two builds of one codebase, or two codebases?** Recommend two builds, same version,
   same release run, as the vehicles test build already shows.
4. **Bring over by copying the database or by adopting Lifer's folder in place?** Recommend copy then hand over,
   so the old library stays untouched until verified and Move back is easy. Copy-on-write makes it nearly free
   where the disk supports it.
5. **Merging into a non-empty master app in the first release?** Recommend no. Ship bring-over into an empty
   library first (MOD-4a) and offer it at first run; merging follows (MOD-4b).
6. **Modes per person or per install?** Recommend per person, with the build setting the default, so one server
   can hold a wildlife person and a car person.
7. **Is General free?** Recommend yes, AGPL like the rest. Preen stays the only paid product.
8. **Faces in General?** Recommend no for now. Immich and Apple Photos do faces well; a weak version would
   disappoint.
9. **First Publish destination.** Recommend a folder, then Immich. A folder covers NAS shares, sync tools and
   Google Photos' uploader on day one.
10. **May Publish ever delete in a destination?** Recommend off by default, per destination, and only for items
    Lifer itself sent.
11. **Vehicles as its own branded download?** Recommend not now. Mode first, a website page for car and plane
    photographers, and revisit after VEH-2.
12. **One phone app or one per build?** Recommend one phone app that follows the paired desktop's modes. Name it
    with the master app's family name later; until then it stays Lifer.
13. **Does the Cull entry show in the master app?** Recommend yes, with mode-neutral offer words, behind the same
    switch.
14. **Default General folder layout.** Decided 2026-12-24: no single default. Presets, an editable pattern for
    every layout, and "Match a folder I already have", confirmed by the user before use
    ([MOD-2](./mod-2-implementation.md), "Folder layouts").
15. **Brand direction for the master app and modes.** Recommend direction C: a neutral master mark drawn in the
    family's style, platform symbols with labels for modes, and the two birds kept for Lifer and Preen.
16. **When to adopt a contributor agreement.** Recommend before the first outside contribution is merged, and
    keeping the MIT shared package owner-only regardless.
