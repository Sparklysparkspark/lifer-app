# Filing rules: where each kind of file goes

Planned 2026-12-01. Not yet built.

## The ask

Every part of filing is the user's choice. For example: camera RAWs onto one or more chosen SSDs or
hard drives, filed by the date they were taken; edits (JPEGs, edited DNGs, TIFFs, PSDs) on the
library drive, filed by species. When a file's drive isn't connected, Lifer asks for it.

## Today

- One layout for every file (`users.folder_layout`, `packages/shared/src/folderLayout.ts`), outermost
  level first, then a `RAW`, `Adjusted`, `Video` or `Audio` folder last. Presets: species, taxonomy,
  year, date, trip, location, plus custom.
- `managedFolders.ts`'s `speciesFolder` is the one place every file is filed through, so a species'
  JPEGs, RAWs and videos always share one species folder. `organizedPath.ts` builds the path.
  Reorganize (`ReorganizeRow`) refiles existing files to the current layout.
- Drives: `storage_volumes` holds the user's drives (by hardware id), network shares and server
  roots, each file stores its volume and a path relative to it, and `storageVolumes/resolve.ts`
  answers whether a volume is connected. Settings > Library locations lists them, with "Connect" for
  shares and banners for files on a missing drive.
- An import can write to one chosen drive (`volumeId` in `uploads/photo.ts`), which fails at once
  when that drive isn't connected. The destination is per import, not a standing rule.
- A species change moves every file of the photo, RAWs too.
- Lifer already tells a camera DNG from an edited one: `versionGrouping.ts`'s `classifyFile` reads the
  XMP derivation and editor software.

## Proposal

### Filing rules

Settings > Library > **Where files go** replaces the single Folder layout setting with one rule per
kind of file:

| Kind                                | Default                      |
| ----------------------------------- | ---------------------------- |
| Camera RAWs (and camera DNGs)       | Same as edits                |
| Camera JPEGs (beside a RAW)         | Same as edits                |
| Edits (JPEG, edited DNG, TIFF, PSD) | Library, layout "By species" |
| Videos                              | Same as edits                |
| Sound recordings                    | Same as edits                |

Each rule has three parts, every one the user's choice:

- **Where**: the library, or one or more drives or network shares from Library locations (any number,
  each picked from the list; new drives can be added from the picker).
- **Layout**: any preset or a custom list of levels, the same picker as today.
- **Top folder** (optional): a folder name the tree starts in, such as `RAW`.

"Same as edits" keeps a kind together with edits, so a library that never touches this behaves exactly
as today and nothing moves until the user changes a rule. A preview under each rule shows a real
example path, for example `Samsung T7 › Lifer Originals › RAW › 2026 › 2026-11-30 › IMG_1234.CR3` and
`Library › Birds › Swainson's Hawk › Adjusted › IMG_1234.jpg`.

Stored as `users.filing_rules` (JSON: kind to `{ volumes: uuid[] | "library", layout, topFolder }`),
replacing `folder_layout` with a migration that writes today's layout as the edits rule.

### Filing

`speciesFolder` takes the file's kind, finds its rule, and returns the drive and folder. It stays the
single place that decides, so imports, trips, species changes, rescans and Reorganize all follow the
rules. A trip's own destination folder still wins for files imported into that trip; it gets the
kind's layout inside it.

### Drive not connected

At import, before any file is copied, Lifer checks every drive the import's rules need:

- **All connected**: the import runs.
- **One missing**: a prompt names it: "Connect **Samsung T7** for this import's RAWs." It watches for
  the drive and continues by itself the moment it appears. By default the RAWs are held: copied to a
  holding folder on the library drive (with a size check first) and moved onto the drive
  automatically next time it's connected, shown in Activity until done. The prompt also offers **Use
  another drive this time** (one of the rule's other drives, or any drive).
- The import itself never waits on the prompt: the edits keep importing while the user decides.

Later, a species change or Reorganize that needs a disconnected drive queues those moves, shows "12
files wait for Samsung T7", and finishes them when it's connected. The rest are moved meanwhile.

### Several drives for one kind

A rule with more than one drive has a **When there's more than one drive** setting, chosen per rule:

- **Fill one, then the next**: files go to the first drive until it nears full (a margin the user
  can set), then the next, each file stored once.
- **Copy to every drive**: each file lands on every chosen drive, a built-in backup. A drive that is
  missing at import gets its copies when it's next connected, like held files.

### Side effects worth having

- A RAW whose rule has no species level never moves when its species is corrected, so Lightroom
  catalogs pointing at RAWs stay valid.
- A RAW with no species yet can be filed straight away when its layout doesn't need one.
- XMP sidecars travel with their RAW, as they do now.

### Reorganize

Reorganize applies every rule, previews each kind's moves by drive ("2,140 RAWs to Samsung T7"), and
queues moves for disconnected drives. Changing a rule back plus Reorganize puts files back.

## Decided 2026-12-01

1. Camera JPEGs shot beside a RAW default to the edits rule (still changeable, as every rule).
2. Videos default to the edits rule.
3. The suggested setup for date-filed RAWs uses a top `RAW` folder.
4. Several drives: chosen per rule, fill one then the next, or copy to every drive.
5. A missing drive at import: by default its files are held on the library drive and moved when it's
   next connected; the prompt still offers connecting it now or another drive.

## Risks and checks

- Version grouping's folder rule links files with the same name in neighbouring folders; split trees
  lose that cue. Time, sub-second, body and serial still pair RAW and JPEG, and pairing happens at
  import before filing, so only later rescans are affected. Test: split library, rescan, still one
  photo.
- The holding folder can fill the library drive: check free space first and say how much is needed.
- A drive removed from Library locations while a rule uses it: the rule falls back to the library and
  Settings says so.
- Extremes: a 60,000-photo Reorganize across three drives, a day with 3,000 RAWs in one folder,
  undated RAWs (`Undated`), a drive full mid-import, a drive unplugged mid-import (the file being
  copied is retried, nothing is half-written).
- Tests: each kind finds its rule; edited vs camera DNG; species change leaves a date-filed RAW in
  place; the missing-drive prompt and automatic continue; held files move on reconnect; Reorganize
  round trip puts every file back.
- UI: plan plus screenshots of the Where files go page and the connect prompt before building, with a
  HIG review.
