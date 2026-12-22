# Review and reassign fixes

Three tester reports, fixed at the shared code each one runs through.

## 1. Review: "All 50 like this" imports slowly and comes back

**Cause.** `importAs` (apps/api/src/library/setAside.ts) imports the photos one at a time, each a full
import, so 50 photos take minutes. Meanwhile the set-aside list still lists them, so a reload (leaving
and coming back) shows the same group again. On the page, the next page of set-aside photos is
fetched only when the last loaded photo is shown, after every pending request has finished: when the
50 decided were the whole loaded page, nothing is shown and the page says "Nothing to review" while
thousands remain. The sidebar count only drops as the server finishes each photo.

**Fix.**

- `importAs` imports a few at a time (JPEGs, then RAWs, as a reimport does).
- Photos being imported leave the set-aside list at once (an in-memory set of the ids in flight).
- The next page is read by path cursor (`after`), so it needs no wait for pending decisions, and it is
  read as soon as no loaded photo is left. The page shows no empty state while photos remain.
- The nav's Review count drops by the decided photos at once (held until the request settles and the
  count is read again), and comes back on Undo.

## 2. Moving several photos: "19 of 29 couldn't be reassigned"

**Cause.** The web sends one reassign per photo, six at a time. Each runs a transaction that writes
`user_species` rows for the old and new species, and concurrent ones deadlock (Postgres 40P01), so
most fail.

**Fix.** `reassignCaptureSpecies` takes a per-user advisory transaction lock, so one user's reassigns
commit in turn. Integration test: 29 photos sent six at a time all move.

## 3. Correct the ID: no "Not wildlife"

**Existing pieces.** Import's "Not wildlife" remembers the file as skipped (`import_skipped_files`,
reason `no_animal`); Review's Ignore keeps a library scan from listing it again
(`ignored_library_files`); Move to Trash removes a photo with Undo.

**Fix.** A "Not wildlife" button in Correct the ID (single photo dialog, the viewer's dialog, the
Gallery's multi-select dialog, and the species page selection bar's More menu). It moves the photos
to Trash with `notWildlife: true` on `/captures/batch-delete`, which also records their files as not
wildlife for later imports and library scans. Toast with View and Undo, like Delete.
