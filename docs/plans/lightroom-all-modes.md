# Lightroom Classic in every mode

Status: plan, 2026-12-23. No code changed. Task prefix `LRM`. Builds on
[Two-way sync with Lightroom Classic](./lightroom-two-way.md) (its decisions of 2026-12-02 stand unless this plan
says otherwise), [One archive app with modes](./modular-photo-apps.md) and [Sports mode](./sports-mode.md).

## Goal

Owner decisions (2026-12-23), all three wanted:

- **(a) The plugin works in every mode.** Tag a selection with a species, event, team, player or tag; send it to
  the app; identify species or players.
- **(b) Keywords stay in step both ways.** Species, events, teams, players, places and tags show as Lightroom
  keywords on the same photos, and keywords added in Lightroom show in the app.
- **(c) Same originals, no double import.** Lifer works on Lightroom's own RAWs where they are. Lightroom edits
  and exports become versions of that RAW without copying anything.

## What exists today

| Piece                     | What it does                                                                                                                                                                                      | Where                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Catalogue read            | Reads a copy of the `.lrcat` on request, within the remembered scope: ratings, flags, keywords, places, collections, smart collections, folders. Virtual copies fold into their master            | `apps/api/src/integrations/lightroom/catalog.ts` (`readCatalog` `:554`, keywords `:581-598`) |
| Plan and apply, with Undo | Shows what an import would change, applies it in batches, keeps an undo file                                                                                                                      | `plan.ts`, `apply.ts`, routes `/lightroom/preview`, `/apply`, `/undo`                        |
| In both                   | Sorts photos already in Lifer: Lightroom's own file, a copy of it, or only probably the same; fixes relink to Lightroom's file, with Undo. Never writes Lightroom's files                         | `inBoth.ts:1-3`, `/lightroom/in-both`                                                        |
| Versions linking          | Groups edits and exports with their RAW by XMP `DocumentID`, `OriginalDocumentID`, `DerivedFrom*`, and the editor's CreatorTool (Lightroom included)                                              | `apps/api/src/uploads/versionGrouping.ts:83-115`                                             |
| Keyword writing to files  | Managed files get keywords, `HierarchicalSubject` included. Linked files only into a sidecar Lifer made, when opted in; a sidecar Lightroom made is skipped                                       | `apps/api/src/uploads/exif.ts:833`, `uploads/fileWriting.ts:1-3`, `:31-33`                   |
| In-place folder import    | `/api/imports/v1/folders` takes `mode: "in-place"` or `"copy"`                                                                                                                                    | `apps/api/src/imports/folderRoutes.ts:28`, `:136`                                            |
| Plugin                    | Identify species, Tag selection with a species, Send selection, Connect (pairing with `userdata.read`, `imports.write`). Species keywords flat or `Species > name`, plus `Lifer > lifer / target` | `integrations/lightroom-classic/lifer.lrplugin/Info.lua`, `Keywords.lua`                     |

**The gaps:**

- Every plugin command is species-only (menu titles in `Info.lua`, `TagSelection.lua`, `Identify.lua`, and the
  only vocabulary route is `/api/userdata/v1/species`, `LiferApi.lua:133`).
- **Send selection double-imports:** it renders full-size JPEG copies with `LrExportSession` and imports them with
  `mode = "copy"` (`SendSelection.lua`, `LiferApi.lua:146-147`).
- None of the two-way stages is built: no automatic re-read, no change feed, no `LrInitPlugin` loop, no
  `catalog:addPhoto`, no XMP skip for in-scope photos.
- Keywords from a catalogue import become plain tags only; nothing links a Lightroom keyword to a Lifer species,
  event, team or player, so renames and removals can't follow.
- Exports link to their RAW only when Lightroom kept the XMP document ids, which needs checking per export setting
  (risk 2). Nothing tells Lifer "this export came from that RAW" directly.

## One library, one writer

The modes plan's rule, applied to Lightroom. Each thing has exactly one writer:

| Thing                                     | The one writer                                               | Everyone else                                                            |
| ----------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Lifer's library (database)                | The app that owns it (Lifer or the master app), on port 4310 | The plugin asks through the API, never touches the database              |
| The Lightroom catalogue (`.lrcat`)        | Lightroom, through the plugin and SDK                        | Lifer reads a copy, as today                                             |
| Lightroom's RAWs, DNGs and their `.xmp`   | Lightroom                                                    | Lifer links them in place and writes nothing into them or their sidecars |
| Exports made by the Lifer publish service | Lightroom renders them once                                  | Lifer links them as versions in place; never rewrites them               |
| Files Lifer imported itself (card, phone) | Lifer                                                        | Lightroom gets them by `addPhoto` and keywords by the plugin, not by XMP |

Two guards:

- **Instance check.** At pairing the plugin stores the library's instance id; every call sends it and Lifer
  refuses a mismatch. If another app now serves port 4310 (both apps installed, or a library moved), the plugin
  stops writing and says "Lifer's library has moved; reconnect". A library brought over keeps its instance id and
  its plugin key (both in the database), so a normal bring-over carries on with no reconnect.
- **No XMP into Lightroom's photos.** For any photo in a Lightroom scope, Lifer's sidecar sync does nothing; the
  plugin carries every keyword change. That removes "metadata changed on disk" warnings and any two-writer race.

## Keyword mapping rules

Roots are names in Lightroom's keyword list. Defaults below; each root can be renamed or pointed at an existing
keyword at setup (people already keep `Animals > Birds > ...` or `Teams > ...`).

| Lifer thing  | Lightroom keyword (default)                                                                      | Notes                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Species      | The person's own tree where it has the species or its family, else `Species > <scientific name>` | Unchanged from the two-way plan and `Keywords.lua`                    |
| Event        | `Events > <season or year> > <event name>`                                                       | One per photo in Lifer                                                |
| Team         | `Teams > <sport> > <team>`                                                                       | Facet tag `Team                                                       | <team>` in Lifer                             |
| Player       | `Players > <player name>`                                                                        | Facet tag `Player                                                     | <name>`; number as a keyword synonym (`#23`) |
| Place        | `Places > <country> > <province> > <place>`                                                      | Also written to Lightroom's location fields, as the import reads them |
| Facet tag `A | B`                                                                                               | `A > B` (Vehicles: `Car number > 46`)                                 | Same `                                       | `form Lightroom's`HierarchicalSubject` uses |
| Plain tag    | A top-level keyword                                                                              | As today's catalogue import reads them                                |
| Lifer status | `Lifer > lifer`, `target`, `needs a better photo`                                                | Wildlife only, unchanged                                              |

**Identity, not names.** A new table (next free migration) `lightroom_keyword_links (catalog_id, keyword_uuid,
kind, entity_id NULL, tag text NULL, name_seen, updated_at)`. `keyword_uuid` is `AgLibraryKeyword.id_global` read
from the catalogue, or the SDK keyword's id when the plugin creates it. A rename on either side follows the link
instead of making a second keyword or tag.

**Lightroom to Lifer:**

1. A linked keyword means its entity.
2. An unlinked keyword under a root is matched by name and synonyms (case-insensitive): species through the
   existing species matching; events, teams and players by name within the sport. No match: a team or player is
   created (Sports plan risk 6); an event is created spanning its photos' times and listed in the sync summary
   with Undo.
3. Keywords outside every root become plain tags, as today. A keyword the person put on the ignore list at setup
   is never read.
4. Only modes the person has on are mapped; keywords under an off mode's root stay plain tags until it is on.

**Lifer to Lightroom:** only confirmed values. Species suggestions, face suggestions and unconfirmed IDs never
become keywords. Sensitive-species and private-place rules stay Lifer's: a place marked private is not sent.

## Conflict handling for two-way sync

Per photo and per keyword, the newest change wins: Lightroom's `touchTime` against Lifer's `updated_at`. A tie, or
a change with no time, goes to Lightroom (decided 2026-12-02).

| Case                                                    | Rule                                                                                         |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Keyword added on one side                               | Added on the other                                                                           |
| Keyword removed on one side                             | Removed on the other, for linked keywords and tags that sync has carried (decision 1)        |
| Added on one side, removed on the other since last sync | Newest wins; tie to Lightroom                                                                |
| Species                                                 | A confirmed Lifer ID beats a keyword; a keyword beats an unconfirmed ID (unchanged)          |
| Two event keywords on one photo                         | Lifer keeps the newest and names the photo in the sync summary                               |
| Renamed on both sides                                   | Newest wins; tie to Lightroom                                                                |
| Keyword deleted in Lightroom                            | Removed from those photos in Lifer; the team, player or event itself is kept                 |
| Entity deleted in Lifer                                 | Keyword removed from photos; the keyword is deleted only if Lifer created it and it is empty |
| Two keywords merged in Lightroom                        | Tags merge; two entities merging (two players) is asked, never automatic                     |

**Loops and accidents:**

- **No echo.** Each applied change is recorded with its source in a small ledger; a re-read that finds the value
  Lifer itself sent does nothing.
- **Mass-change guard.** A re-read that would remove more than 500 keyword assignments or a fifth of a root's
  assignments pauses and asks (a catalogue restored from backup, a scope change). Same for the plugin applying a
  feed batch that size.
- **Offline.** Unchanged from the two-way plan: the feed waits while Lightroom is closed; the cursor moves only
  after a batch is applied.

## Same originals, no double import

- **Send selection in place.** The plugin sends the selected photos' file paths (desktop only) to a new
  `/api/imports/v1/files` route with `mode: "in-place"`. Lifer links Lightroom's RAWs where they are, runs its
  checks, and files nothing (the "Keep my structure" route). A photo Lifer already holds as a copy goes through
  the existing in-both fix (relink to Lightroom's file, with Undo). On a server, Send stays as today (rendered
  copies), since a server can't read the laptop's paths, and says so.
- **Edits and exports as versions: a "Lifer" publish service.** A Lightroom Publish Service
  (`LrExportServiceProvider`) named Lifer. Publishing a photo renders it once, into the folder Lifer's edits rule
  gives for that photo (the plugin asks Lifer), then calls `/api/imports/v1/versions` with the export's path and
  the source RAW's path. Lifer links the export in place as a version of that RAW. Lightroom marks a photo
  "modified, to republish" when its develop settings change; republishing replaces the file and Lifer updates the
  version (same path, new hash). Removing from the service removes the version in Lifer (to Trash).
- **Ordinary exports** (not through the service) keep linking by XMP document ids as today; a plugin post-process
  action ("Add to Lifer as versions") is a later option if people ask (decision 3).
- **Virtual copies** publish as their own versions of the master RAW, named with the copy name.
- **Develop edits with no export** stay in Lightroom; Lifer does not read previews from the catalogue.

## Phases and tasks

Sizes: **S** days, **M** one to three weeks, **L** a month or more. Opus builds and reviews schema, sync, file
writes and the plugin's catalogue writes; Sonnet handles copy, simple UI and docs. Standing rules as in
[Sports mode](./sports-mode.md#phases-and-tasks). Plugin and public routes are part of the versioned public
contract (modes plan, "Repos and code drift"): additions get a contract test and no breaking change.

### LRM-1: The plugin in every mode (M)

Depends on MOD-1 (`users.modes`) and MOD-3 (modes switchable). Sports parts need SPT-1 and SPT-2.

#### LRM1-01 Vocabulary routes

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** `apps/api/src/userdata/` (new `GET /api/userdata/v1/modes` and `/vocabulary?kind=&cursor=` for
  events, teams, players and tags, beside the species route); OpenAPI regen; contract test.
- **Test:** paged results per kind; only the key's user; off modes return nothing; `userdata.read` is enough.

#### LRM1-02 Tag selection with Lifer

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `Info.lua` (titles: "Tag selection with Lifer...", "Identify with Lifer..."), `TagSelection.lua`,
  `Picker.lua`, `Keywords.lua` (roots for every kind), `LiferApi.lua`, `tests/keywords_test.lua`.
- **What changes:** the picker lists what the person's modes offer (species, events, teams, players, tags), with
  search and `#23`; writes keywords by the mapping rules inside `withWriteAccessDo`, and tells Lifer so it
  applies the same tags.
- **Test:** `keywords_test.lua` for every kind and root rename; manual run in Lightroom on 1,000 photos, recorded.

#### LRM1-03 Identify players

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** `Identify.lua`, `/api/imports/v1/identify` (mode-aware answer).
- **What changes:** in Sports, Identify returns player suggestions by face (SPT-3) for photos Lifer holds; the
  dialog confirms them and writes player keywords. Wildlife unchanged.
- **Test:** route integration test with a fixture face; Wildlife identify output unchanged.

#### LRM1-04 Instance check

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** `LiferApi.lua`, `ConnectDialog.lua`, `apps/api/src/plugins/pairing.ts`.
- **Test:** a key from one instance is refused by another; bring-over fixture keeps working.

### LRM-2: Same originals (M)

#### LRM2-01 Send selection in place

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `apps/api/src/imports/` (new `filesRoutes.ts`, in-place by path list, desktop only);
  `SendSelection.lua`, `LiferApi.lua`.
- **Test:** integration: 50 paths in place, no file copied (inode and hash unchanged), re-send adds nothing; a
  photo already held as a copy is offered the in-both relink.

#### LRM2-02 Lifer publish service and version linking

- **Model:** Opus. **Review:** Opus. **Size:** L.
- **Files:** `PublishServiceProvider.lua` (new), `Info.lua` (`LrExportServiceProvider`); `apps/api/src/imports/`
  (new `/api/imports/v1/versions` and a destination-path query); `apps/api/src/captures/versions.ts`,
  `uploads/versionGrouping.ts` (explicit link evidence beats inferred).
- **What changes:** publish renders into the edits rule's folder, links as a version in place; republish updates;
  remove sends the version to Trash. Spike first: incremental publish, republish of virtual copies, and what XMP
  ids an export keeps.
- **Test:** integration: link, republish (hash changes, version id stays), remove and Undo; an export never moves
  or rewrites its RAW.

#### LRM2-03 No XMP into Lightroom's photos

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** `apps/api/src/uploads/xmpSidecarSync.ts`, `uploads/fileWriting.ts`.
- **Test:** a photo inside a Lightroom scope gets no sidecar or in-file write on tag, rating or place change; one
  outside scope still does.

### LRM-3: Keywords two-way (L)

This is the two-way plan's stages 1 to 3, widened to every mode.

#### LRM3-01 Keyword links and the change ledger

- **Model:** Opus. **Review:** Opus. **Size:** S.
- **Files:** next free migration (`lightroom_keyword_links`, `lightroom_sync_ledger`); integration test.
- **Test:** a rename on either side keeps one link; deleting an entity removes its links.

#### LRM3-02 Automatic re-read (Lightroom to Lifer)

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `apps/api/src/integrations/lightroom/watch.ts` (new), `catalog.ts`, `plan.ts`, `apply.ts`.
- **What changes:** watch the `.lrcat` modified time, wait for no lock or journal and a quiet minute (the busy
  check at `catalog.ts:83-84` exists), read in-scope rows touched since the last read, map keywords by the rules
  above, read People and face regions as in SPT2-06, apply with conflict rules and the mass-change guard.
- **Test:** catalogue fixtures (the existing ones in `catalog.integration.test.ts`) edited between reads: add,
  remove, rename, merge, two events on one photo, a restored-backup catalogue triggering the guard.

#### LRM3-03 Change feed and the plugin loop (Lifer to Lightroom)

- **Model:** Opus. **Review:** Opus. **Size:** M.
- **Files:** `apps/api/src/integrations/lightroom/feed.ts` (new, `GET /api/lightroom/v1/changes`), built on the
  sync plan's `updated_at` and tombstones; `InitPlugin.lua` (new, `LrInitPlugin` loop every two minutes),
  `SyncNow.lua` (new menu item), `Info.lua`.
- **What changes:** per-catalogue cursor; batches applied in one `withWriteAccessDo` with a timeout retry; the
  cursor moves after apply.
- **Test:** feed integration tests (paging, tombstones, per catalogue); plugin unit tests for batch apply logic;
  a recorded manual run with Lightroom busy importing.

#### LRM3-04 Setup and summary screens

- **Model:** Sonnet. **Review:** Opus. **Size:** S.
- **Files:** Lightroom catalogue page in `apps/web/src/pages/` (roots, ignore list, "Keep in step" switch, first
  sync preview "Lifer will add N keywords"), sync summary with Undo.
- **Test:** Playwright with 5,000 keywords and long names; HIG screenshot review.

### LRM-4: New Lifer photos into Lightroom (M, optional)

The two-way plan's stages 4 and 5 (`catalog:addPhoto`, matching collection, picked albums), unchanged; only after
LRM-3 has run for a while.

## Risks

1. **SDK calls not yet tried in our plugin:** `catalog:addPhoto`, publish services, keyword rename and removal,
   `LrInitPlugin` loops. Each gets a short spike before its task; anything the SDK can't do drops to "read only
   from Lightroom" for that field.
2. **Exports losing XMP ids,** depending on export metadata settings. The publish service makes the link explicit,
   so it doesn't depend on them.
3. **Mass keyword loss** from a restored catalogue or a scope change. The mass-change guard and Undo.
4. **Two apps, one plugin.** The instance check stops writes to the wrong library.
5. **Keyword trees people already keep** don't match our roots. Roots are pickable at setup; matching by name
   falls back to plain tags, never to a wrong entity.
6. **Catalogue schema changes** between Lightroom versions. Reading stays defensive, as today.

## Open decisions (each with a recommendation)

Decided 2026-12-23: the owner accepted every recommendation below, including mirroring removals (1), which replaces the 2026-12-02 "merge, never remove" rule for linked keywords and synced tags.

1. **Mirror keyword removals?** The two-way plan said other keywords and tags merge and are never removed by the
   other side. "In step both ways" needs removals. Recommend: mirror removals for linked keywords and tags that
   sync carried, never for keywords Lifer has never seen, with the mass-change guard.
2. **Default roots.** Recommend `Species`, `Events`, `Teams`, `Players`, `Places`, each renameable or pointed at
   an existing keyword at setup.
3. **Ordinary exports.** Recommend the publish service only in LRM-2; add an export post-process action later if
   people ask.
4. **Places as keywords as well as location fields?** Recommend yes, under `Places`, since the owner wants places
   as keywords; location fields keep being written too.
5. **Player numbers in Lightroom.** Recommend as keyword synonyms (`#23`) so they search but don't clutter the
   keyword list; numbers change between seasons, so the synonym follows the current roster.
6. **Send selection on a server.** Recommend keeping rendered copies there, labelled, since a server can't link a
   laptop's files.
