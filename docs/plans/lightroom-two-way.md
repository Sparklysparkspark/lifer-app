# Two-way sync with Lightroom Classic

Lightroom users don't want to manage two libraries. The idea: point Lifer at the photos you keep in
Lightroom, with whatever folder layout you use for each kind of photo, and the two stay in step. What
you change in Lightroom shows up in Lifer, and what Lifer adds or learns shows up in Lightroom.

## What exists today

- **Catalogue import** (`apps/api/src/integrations/lightroom/catalog.ts`): reads the `.lrcat`
  read-only (a temporary copy while Lightroom has it open). It brings in ratings, flags, keywords,
  places, collections as albums and smart collections, and "Import their folders". It runs once, when the
  person asks.
- **Which photos** (being built now): the import's scope step. It covers the whole catalogue, or chosen
  collections and/or folders, as a union, remembered per catalogue (`Scope` in `types.ts`).
- **The plugin** (`integrations/lightroom-classic/lifer.lrplugin`): Tag selection with a Lifer species,
  Identify with Lifer (in progress), Send selection to Lifer, Connect to Lifer. It talks to the Lifer
  API with a key (`LiferApi.lua`) and writes keywords inside `catalog:withWriteAccessDo`.
- **Filing rules** (`packages/shared/src/folderLayout.ts`, `folderNaming.ts`): per kind of file, a
  layout of levels. Each taxon level can follow the person's own naming, learned from their folders
  ("14_Ducks_Geese_Swans", "Anatidae", "01 Ducks"). "Keep my structure" leaves files where they are.
  Watched folders import new files.

## Scope: the same "Which photos" choice, kept

Sync covers only the photos in the import's remembered scope. One person might pick three collections,
one for each year's Animals folder. Another might pick the whole catalogue. Photos outside the scope
are never read, changed or added. Photos Lifer adds go where they stay in scope (see below). Changing
the scope later is the same step in Settings.

## Lightroom to Lifer (read-only, automatic)

Lifer re-reads the catalogue when it changes. It watches the `.lrcat` file's modified time, waits
until there is no `-journal` file and the time has been still for a minute, then reads a copy as it
does today. It reads only in-scope photos and only rows touched since the last read (`touchTime`).
Lifer never writes the `.lrcat`.

| What changed in Lightroom | What Lifer does |
| --- | --- |
| Rating, flag (pick or reject), colour label | Updates the photo, under the conflict rules below |
| Keywords | Species keywords set the species when Lifer's own ID is unconfirmed; other keywords become tags |
| Place (GPS, city, country) | Fills Lifer's place when Lifer has none; never overwrites a place the person set in Lifer |
| Collections in scope | Kept as albums: members added and removed; renamed collections rename the album |
| Folder moved or renamed in Lightroom | Lifer updates the file's stored path once the file is found at the new path (same stem, size, capture time) |
| Photo removed from the catalogue | Out of scope from then on: Lifer keeps the photo and stops syncing it |
| File deleted from disk | Lifer's existing missing-file handling, nothing new |
| New photo in an in-scope folder or collection | Imported like a watched-folder photo, filed by "Keep my structure" |

## Lifer to Lightroom (through the plugin only)

Lifer never writes the `.lrcat` directly:

- Adobe doesn't support it. The schema is private and changes between versions without notice.
- Lightroom must be closed while anything else writes the file, or it can overwrite or corrupt the
  changes. Lightroom is open most of the day for these users.
- One bad write can corrupt the whole catalogue: years of edits, collections and develop history.
  The catalogue import reads a copy for exactly this reason.

So every write happens inside Lightroom, through the plugin and the SDK:

- **New photos Lifer filed.** A photo imported into Lifer (from the phone, a card, a watched folder)
  is filed into the person's own structure for its route. Its folder is named the way theirs are, and
  an existing folder is reused by its exact name. The plugin then adds it to the catalogue with
  `catalog:addPhoto(path)` (SDK doc; not yet used in our plugin). It also adds the photo to the
  in-scope collection that holds that folder's photos, so the photo stays in scope. Lifer works out
  that collection from where most of its members sit. When no collection matches, the photo is added
  to the catalogue in its folder only: Lifer makes no collection the person didn't choose.
- **Species keywords.** These match the person's existing keyword tree. If they keep
  "Animals > Birds > Ducks > Mallard", a new Mallard photo gets that keyword. Species without a place in
  their tree go under the nearest matching parent, or Lifer's own layout (`Keywords.lua`, flat or
  "Species > name"). `catalog:createKeyword(name, synonyms, true, parent, true)` returns the existing
  keyword rather than making a second one (used in `TagSelection.lua`).
- **Albums, only the ones the person picks.** At setup (and later in settings) the person chooses which
  Lifer albums, if any, become Lightroom collections and where they go (a collection set of their
  choosing); none are picked by default. Lifer creates no collection on its own
  (`catalog:createCollectionSet`, `catalog:createCollection`, `collection:addPhotos`; SDK doc, not yet
  used in our plugin) and never touches the person's own collections except to add a photo it filed
  into one that already holds its folder, as above.
- **Ratings, flags and labels changed in Lifer** go back with `photo:setRawMetadata`. Rating is used in
  `TagSelection.lua`; `pickStatus` and `label` are unverified in our plugin.

### How the plugin learns about Lifer's changes

The SDK has no folder watching and no catalogue change events. A plugin runs only while Lightroom is
open. So:

1. An `LrInitPlugin` script starts a background loop (`LrTasks.startAsyncTask`, then
   `LrTasks.sleep` between rounds). The init script is not used in our plugin yet.
2. Each round asks Lifer `GET /api/lightroom/v1/changes?since=<cursor>`. This is a change feed per
   catalogue: new filed photos, keyword, rating, flag and album changes, and deletions as tombstones,
   built on the `updated_at` and tombstone work in `docs/plans/desktop-server-sync.md`.
3. It applies them in one `withWriteAccessDo` per batch, using the timeout callback when another write
   holds the catalogue, then posts the new cursor back.

It runs on Lightroom start, every two minutes while open, and on demand ("Sync with Lifer now" in Plug-in
Extras).

## Conflict rules

Each field resolves on its own and the newest change wins: Lightroom's `touchTime` against Lifer's
`updated_at`. Ties, and fields with no time, go to Lightroom, the person's main tool.

| Field | Rule |
| --- | --- |
| Rating, flag, label | Newest wins; tie to Lightroom |
| Species | A confirmed Lifer ID wins over a keyword; a keyword wins over an unconfirmed ID |
| Other keywords and tags | Merged, never removed by the other side |
| Place | Whichever side set it first keeps it; the other side fills blanks only |
| Album and collection membership | Merged; a removal on either side removes it on both, but only inside "Lifer" collections |
| Deletion | Never sent across. A photo deleted in Lifer stays in Lightroom with a "Lifer > Removed" keyword |

Lifer also writes species into the files' XMP. With the plugin active, Lightroom would flag those
in-scope files as "metadata changed on disk". So Lifer skips XMP writes for in-scope photos and lets
the plugin set the keyword.

## Routes for different things

A "route" is a filing rule. One rule per kind of file already exists (edits, RAWs, camera JPEGs,
video, audio), each with its own drive, folder and layout. Two-way sync adds nothing here: whatever
layout a route has, read from the person's folders or picked, is the one Lifer files into and the
plugin adds from. Rules per group ("Birds by family, Amphibians by species") are a separate, later
filing feature, and sync follows them when they exist.

## Offline: Lifer or Lightroom not running

- Lightroom closed: Lifer queues changes in the feed. The plugin applies them on the next start.
- Lifer not running: the plugin's round fails quietly and retries next round. Nothing is lost, because
  the cursor only moves after a batch is applied.
- Catalogue moved or a second catalogue opened: the feed is per catalogue (by its path and the
  `Adobe_variablesTable` UUID). Lifer asks which one to follow.
- Photos on an unplugged drive: added to the catalogue anyway. Lightroom shows them as missing until
  the drive returns, as it does for its own photos.

## First-time setup

1. In Lifer: Import > Lightroom catalogue, choose the catalogue, then "Which photos" (scope).
2. Lifer reads the chosen folders' layout and shows it as the route: "2024 Pictures > Animals > Birds >
   14_Ducks_Geese_Swans > Mallard". The person confirms it or adjusts each level in Where files go.
3. "Keep in sync with Lightroom": Lifer shows a key and the plugin download, with Connect steps.
4. In Lightroom: Plug-in Extras > Connect to Lifer, then it runs.

The first sync only reads. Writes start once the person sees "Lifer will add N photos and M keywords
to Lightroom" and agrees.

## Optional stage: Identify with Lifer inside Lightroom

The person selects photos, chooses Library > Plug-in Extras > Identify with Lifer, and gets species
suggestions without leaving Lightroom (`Identify.lua`, in progress). The plugin sends the file path
(`/api/imports/v1/identify`), or a rendered JPEG (`/identify/upload`) when Lifer can't read the file.
It shows suggestions in a dialog and writes the confirmed species as a keyword in the person's tree.
In batch mode it applies confident answers on its own and lists the rest for review. This works
without two-way sync and is a good first step towards it.

## Stages

1. **Automatic re-read** of the catalogue in scope (Lightroom to Lifer only). Low risk, no plugin
   changes.
2. **Change feed API** and a "Sync now" plugin command for keywords, ratings and flags.
3. **Background loop** in the plugin (`LrInitPlugin`) and the conflict rules.
4. **New photos into Lightroom**: `addPhoto` and the matching existing collection.
5. **Albums** the person picked, as collections where they chose.

Identify with Lifer can ship at any point.

## Risks

- `addPhoto`, `pickStatus`, collection writes and `LrInitPlugin` loops are not yet tried in our
  plugin. Prove each in stage 2 before building on it.
- A busy catalogue: `withWriteAccessDo` can wait or time out while Lightroom is importing. Batches
  stay small and retry.
- A wrong folder match would add a photo to the wrong place. Lifer only reuses folders it read, and
  stage 4 starts with a preview.
- Lightroom versions: the SDK is stable but the `.lrcat` schema isn't. Reading stays defensive, as
  today.

## Decided 2026-12-02

1. **Conflicts:** the newest change wins per field; an exact tie goes to Lightroom.
2. **Deletions are mirrored**, as people expect, with Lifer's 7-day Trash as the safety net. A photo
   removed from the catalogue (in scope) goes to Lifer's Trash. A photo deleted in Lifer is removed
   from the catalogue through the plugin if the SDK allows removing photos; if it doesn't (to verify
   against Adobe's SDK docs before building), the plugin rejects it and adds it to a "Deleted in
   Lifer" collection so Delete Rejected Photos clears it in one step. Files are never deleted by the
   plugin; Lifer's own Trash rules handle files.
3. **New Lifer photos go into Lightroom automatically** once the person agrees at setup, into the
   matching folder and its existing collection. Lifer creates no collections unless the person picks
   albums to mirror (decided 2026-12-02: let people decide what collections are made).
4. **Keywords go into the person's own tree** where it has the species or its family, Lifer's layout
   otherwise.
