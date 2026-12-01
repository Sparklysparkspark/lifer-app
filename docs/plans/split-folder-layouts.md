# Separate folder layouts for RAWs and edits

Planned 2026-12-01. Not yet built.

## The ask

Camera RAWs filed by the date they were taken (`2026/2026-11-30/`), while edits (JPEGs, edited DNGs,
TIFFs, PSDs) stay filed by species, in one library.

## Today

- One layout for every file (`users.folder_layout`, `packages/shared/src/folderLayout.ts`), outermost
  level first, then a `RAW`, `Adjusted`, `Video` or `Audio` folder last. Presets: species, taxonomy,
  year, date, trip, location, plus custom.
- `managedFolders.ts`'s `speciesFolder` is the one place every file is filed through, on purpose, "so
  a species' JPEGs, RAWs and videos always share one species folder". `organizedPath.ts` builds the
  path. Reorganize (`ReorganizeRow`) refiles existing files to the current layout.
- A species change (`moveManagedOriginalToSpeciesFolder`) moves every file of the photo, RAWs too.
- Lifer already tells a camera DNG from an edited one: `versionGrouping.ts`'s `classifyFile` reads the
  XMP derivation (and editor software), so an Enhanced-NR or Photoshop DNG counts as an edit while a
  DNG straight from the camera or a converter counts as a RAW.

## Proposal

**A second layout for camera RAWs, off by default.** `users.raw_folder_layout`, null meaning "same as
everything else" (today's behaviour, so nothing moves for anyone until they opt in).

- Settings > Library > Folder layout gains one row: **RAW files: Same as other files / By date taken
  / Custom**. "By date taken" is `year/date`; Custom reuses the existing level picker. The example
  path under it shows both trees side by side:
  `Lifer Originals/RAW/2026/2026-11-30/IMG_1234.CR3` and
  `Lifer Originals/Birds/Swainson's Hawk/Adjusted/IMG_1234.jpg`.
- When split, RAWs file under a top `RAW` folder in the same root (library, drive or trip folder),
  with no trailing `RAW` folder. One clear place for every RAW, and the species tree holds only edits.
- What counts as a RAW for this: a camera RAW, or a DNG whose XMP says it came straight from the
  camera or a converter. Edited DNGs, TIFFs and PSDs follow the edits layout.

**Filing.** `speciesFolder` takes the file's kind and picks the layout; `originalsFolder` is unchanged
apart from skipping the trailing subfolder under the RAW tree. Every caller already passes the kind
through `subfolderFor`, so this stays the single place that decides.

**Side effects worth having:**

- A RAW in a date layout never moves when its species is corrected: the move skips it. Fewer file
  moves, and Lightroom catalogs pointing at the RAWs stay valid.
- A RAW with no species yet (imported before a JPEG claims it) can be filed straight away by date.
- XMP sidecars travel with their RAW, as they do now.

**Reorganize** applies both layouts, previews both, and lists how many RAWs and edits move.
Switching back to "Same as other files" plus Reorganize puts everything back.

## Decided 2026-12-01

1. Camera JPEGs shot alongside a RAW stay with the edits, by species; the RAW tree holds only RAWs.
2. Videos stay by species, unchanged.
3. The RAW tree sits under a top `RAW` folder in each root.

## Risks and checks

- Version grouping's folder rule links files with the same name in neighbouring folders
  (`Moose/IMG_1.CR3`); split trees lose that cue. The time, sub-second, body and serial rules still
  pair RAW and JPEG, and pairing happens at import before filing, so this only affects files found
  later by a rescan. Test: a split library, rescan, RAW and JPEG still one photo.
- Trip folders: RAWs under `<trip>/RAW/<date>`, edits under `<trip>/<group>/<species>`.
- Extremes: a 60,000-photo Reorganize from one layout to split, a day with 3,000 RAWs in one
  folder, RAWs whose date is unknown (`RAW/Undated`).
- Tests: `organizedPath` for both trees and each kind, the edited vs camera DNG split, species change
  leaves a date-filed RAW in place, Reorganize round trip (split then same) puts every file back.
