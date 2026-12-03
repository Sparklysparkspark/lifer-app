# Maintainer scripts

A map of the maintainer scripts in `packages/data-pipeline/src/scripts/` and `apps/desktop/scripts/`, and the one command that refreshes everything installs download.

To set up a machine, start from an empty database, or publish to a fork, follow
[Rebuilding the data](https://liferwildlife.com/contributing/rebuilding-data)
(`docs/docs/contributing/rebuilding-data.md`): prerequisites with sizes and times, every
environment variable, and troubleshooting. `npm run doctor -w data-pipeline` checks a machine.

All scripts are run with `npx tsx <path>` from `packages/data-pipeline` and read `DATABASE_URL` from the environment (`.env` at the repo root, or
exported). Several also need `GBIF_USER`/`GBIF_PWD` (a GBIF.org account, for bulk SQL Downloads).

## Refreshing the data: one command

Everything that turns source data into what installs download (the species catalog, every
province and country checklist, rarity tiers, vectors, offline packs, the catalog seed) runs from
one command, meant for about once a quarter or whenever taxonomy changes (splits, lumps, renames)
should reach installs:

```
npm run refresh -w data-pipeline                                  # everything that changed, no publish
npm run refresh -w data-pipeline -- --publish                     # same, then publish if the gate passes
npm run refresh -w data-pipeline -- --countries="Costa Rica,Peru" # just these countries
npm run refresh -w data-pipeline -- --stages=tiers,packs,gate     # just some stages
npm run refresh -w data-pipeline -- --refresh-occurrences         # re-download GBIF files first (--countries, else the priority ones)
npm run refresh -w data-pipeline -- --full                        # redo every country
npm run refresh -w data-pipeline -- --resume                      # continue an interrupted run
npm run refresh -w data-pipeline -- --stages=regions --keep-provinces # every regions step after the province build
npm run refresh -w data-pipeline -- --publish --accept-drift=<pack id>,...
npm run refresh -w data-pipeline -- --resume --allow-tier-skip   # keep old tiers of countries with no province files
npm run refresh -w data-pipeline -- --fix-shared-inat-taxa      # catalog stage also applies fix-shared-inat-taxa.ts
npm run refresh -w data-pipeline -- --rematch-gbif-keys         # catalog stage also applies rematch-gbif-keys.ts
npm run refresh -w data-pipeline -- --publish --accept-stale=tiers # publish past a stage older than its inputs
npm run refresh -w data-pipeline -- --publish --accept-catalog-gaps=corals,... # publish past missing species of reviewed classes
```

The refresh prints the database it works on, and publishing (`--publish`, or `publish` in
`--stages`) needs `DATABASE_URL` set. A new run that changes data first dumps the database to
`data/backups/lifer-db-before-refresh-<time>.dump` (the newest three are kept).

Stages, always run in this order whatever order `--stages` lists them in (`src/scripts/refresh.ts`
has the details): **occurrences** (GBIF country
downloads, and the list of every species name in them), then **catalog** (current names from
Catalogue of Life, iNaturalist and eBird; species the catalog lacks; duplicate merges; species
iNaturalist has split), **enrich** (photos and descriptions for new species, descriptions
straight from Wikipedia and a refetch of edited articles, Wikipedia pageviews), **regions** (iNaturalist places, province checklists, provinces nested
under their regional groups, new catalog species onto lists built before them, iNaturalist photo
counts, escaped pets off the lists, group and country checklists,
introduced flags, sea zone checklists), **places** (example cities and alias names),
**gazetteer** (the offline town list from GeoNames `cities1000`, into `gazetteer_places`; only
changed rows written), **endemic** (which country each endemic species lives in,
rereading only countries whose download changed), **tiers** (absolute local tiers, then worldwide
tiers), **vectors** (CLIP and
identification model embeddings, occurrence stats), **packs** (the photo store, then every pack's
checklist, only changed ones kept), **gate** and **publish** (photo store shards and index, then
packs and their index, then the catalog seed).

Packs hold checklists only. Photos live once in the photo store (`src/pipeline/photoStore.ts`,
release `photos-latest`): shard files of photo bytes plus an index of where each photo sits.
Installs fetch the photos they're missing by byte range, so a species in 200 packs is uploaded
and stored once. A rebuild reuses every unchanged photo's place and writes new shards only for
new or changed photos, so a refresh uploads only those. Vectors ship in the catalog seed.

Each stage's start and end is logged in `pipeline_runs`, so `--resume` continues a run that
stopped. iNaturalist lists are reused while younger than `LIFER_INAT_CACHE_MAX_AGE_DAYS` (90 by
default); `LIFER_INAT_OFFLINE=1` never calls iNaturalist for anything the caches can answer. What it needs
(accounts, keys, PostGIS, the Python environment, `pg_dump` 18, disk) is in
[Rebuilding the data](https://liferwildlife.com/contributing/rebuilding-data);
`npm run doctor -w data-pipeline` checks it.

### The gate

`src/pipeline/gate.ts` checks the data before anything is published and refuses on any failure,
because the build scripts report success whether or not the data is right. Its checks and how to
read its report (`data/build/gate-<date>.json`) are in
[Rebuilding the data](https://liferwildlife.com/contributing/rebuilding-data#the-gate).
Add species to `data/reference/checklist-anchors.json` when you spot a gap, and publish past a
reviewed species-count change with `--accept-drift=<pack id>,...`. Publishing needs the gate to
have passed in the same run, so `--stages=packs,publish` alone refuses; use
`--stages=packs,gate,publish`. The gate also fails when catalog, regions, endemic, tiers or
vectors is older than what it reads (a newer GBIF download, or a later run of the stage it reads
from); rerun that stage, or name it in `--accept-stale=<stage>,...` to ship the older data.

### Still check a real pack

The gate catches what it knows about. After publishing, pull one pack and look inside:
`tar -xzf <pack>.pack.tar.gz manifest.json -O | node -e '...'`. A script's own log can look fine
while what it published is wrong.

### Replacing the sea zones

Sea zones (the "nearby water" for fish) are the IHO Sea Areas' named seas
(`src/fetch/fetch-iho-sea-areas.ts`, 94 zones) plus each country's or territory's part of the
oceans from the EEZ x IHO intersect (`src/fetch/fetch-eez-iho.ts`, 171 zones, e.g. "Chilean part
of the South Pacific Ocean"). After a new version of either source, or on a database that still
has older zones (the MEOW ecoregions), run, with `DATABASE_URL` set to the database you mean:

```
npm run refresh -w data-pipeline -- --stages=regions,packs,gate,publish --replace-sea-zones --publish
```

With `--replace-sea-zones` the regions stage does only the sea zones:

1. `replace-sea-zones.ts --apply` deletes every zone not in the new set (their `sea_zone_species`
   rows cascade, and this database's `downloaded_packs` rows for their packs go too), inserts the
   new ones, and rewrites `regions.nearby_sea_zone_ids` for every region from the zones' full
   outlines. A few minutes, plus downloads of about 250 MB and 75 MB the first time. Unchanged
   zones keep their species. `npm run replace-sea-zones -w data-pipeline` alone is a dry run that
   prints the database and the zones it would remove and insert; rerun the script with `--apply`
   after adding regions, to link them.
2. `fetch-worms-environment.ts`: each fish and marine mammal's habitats (marine, brackish,
   freshwater, land) from WoRMS, 50 names a request. About 15 minutes the first time; later runs
   only look up species not checked in 180 days.
3. `compute-sea-zones-offline.ts --apply`: every zone's fish and marine mammal checklist from the
   GBIF country downloads already on disk (`data/gbif-country-cache`), in one pass over the
   coastal countries' files. Each record goes to the zones whose full outline contains it (islands
   count as part of their sea), and each zone's list follows the live path's rules. About 15
   minutes and 2 GB of memory. Records GBIF gave no country (the high seas) aren't in the
   downloads, and the type-specimen check needs a field they lack; the script's header lists the
   other differences from `compute-sea-zones.ts`.

Then packs builds the new sea zone packs and every country pack again (their sea zone
dependencies changed), drops the old zones' packs from the index, and publish ships a catalog
seed carrying the new zones and links. Installs drop the old zones when they apply that seed
(`catalogSeedUpdate.ts`). Checklists and tiers don't read sea zones, so this regions run doesn't
count as one for the gate's freshness check, and nothing else needs to rerun.

## Script inventory by category

### Catalog names and species (`packages/data-pipeline/src/scripts/` unless noted)

- `reconcile-species-names.ts`: links catalog species to the names GBIF (Catalogue of Life),
  iNaturalist and eBird use now, as synonyms, iNaturalist ids and eBird codes. `--zip-names`,
  `--stage=col,gbifkey,inat,history,ebird` (gbifkey moves a checklist species whose GBIF key became a synonym to the accepted key), `--checkpoint=` (resumable), `--report=`, `--apply`, or
  `--apply-report=<reviewed.json>`.
- `add-missing-species.ts`: adds species on cached iNaturalist place lists or in eBird's taxonomy
  that the catalog lacks, and links respellings and genus moves to their existing entry instead.
  Bivalves, ceriths and nerites need an OBIS marine or brackish record (marine only). Offline, clade
  ids and family names come from the iNaturalist dump (`data/open-vectors/inat/taxa.csv.gz`).
  `--apply`, `--offline`.
- `widen-marine-catalog.ts` (`npm run widen-marine-catalog`): adds the marine clades of
  `docs/plans/marine-coverage.md` option C (bivalves, chitons, ceriths, nerites, limpets, sea
  slugs, octocorals, zoanthids, sea cucumbers, brittle and feather stars, barnacles, mantis
  shrimp) and lists them everywhere, in stages `species,checklists,audit,tiers,photos,vectors`.
  Dry run by default (read-only: counts per group and country, `data/build/marine-widening-dry-run.tsv`).
  `--apply` refuses to start while the gallery top-up runs or is unfinished (`--ignore-top-up` to
  skip an abandoned one) or under 20 GB free, holds `/tmp/lifer-catalog-write.lock`, backs up the
  tables it touches first. `--stages=`, `--resume`, `--countries=` (dry run output).
- `find-species-splits.ts`: records which catalog species iNaturalist has split, and into what
  (`species_splits`); possible duplicates and missing replacements go to
  `data/review/inat-taxon-changes.tsv`. `--apply`.
- `fix-shared-inat-taxa.ts`: gives each iNaturalist taxon to one catalog species. The rest move to
  iNaturalist's taxon for their own name, merge into the owner when eBird (birds) or Catalogue of
  Life (the rest) counts them as it (rows added to `species-merges.tsv`), or lose the link and the
  photos and text they borrowed. Every decision goes to `data/review/shared-inat-taxa.tsv`.
  Preview by default; `--apply`, or `refresh --fix-shared-inat-taxa`. The gate fails while any
  taxon is shared.
- `rematch-gbif-keys.ts`: re-matches every species' GBIF key by scientific name (exact, accepted
  or doubtful, in the expected phylum and class; never a synonym), then fetches occurrence stats
  only for species whose key changed or that have no records. Changed, held-back and unsure
  matches go to `data/review/gbif-key-rematch.tsv`. Birds with no records, unsure synonyms, tiny
  counts on 10+ country lists and every moving key then take the key with the most records
  among their own, eBird's and iNaturalist's names, never one another species holds (a lump,
  whose few records are set to 0); every decision is in `data/review/gbif-no-records-review.tsv`.
  Preview by default; `--apply`, or
  `refresh --rematch-gbif-keys`. `--limit=`, `--concurrency=` (4), `--cache-days=` (30),
  `--recheck-after-days=` (30).
- `merge-duplicate-species.ts`: folds the reviewed pairs in
  `data/reference/species-merges.tsv` into one species each, the same way installs apply them.
  `--apply`, `--list=`.
- `fix-catalog-audit.ts` (`npm run fix-catalog-audit -w data-pipeline`): the reviewed fixes from
  the data audits, in `data/reference/catalog-audit-fixes.json`, applied to data already in the
  database or on disk (nothing is downloaded). Passes, in this order: `inat-ids` (iNaturalist ids
  from the local taxa dump `data/open-vectors/inat/taxa.csv.gz`, for species whose exact name is
  one active iNaturalist species no other catalog species holds; species the shared-taxon review
  unlinked stay unlinked), `names` (merges the file names from `species-merges.tsv`, renames with
  the old name kept as a synonym, wrong common names cleared, then `species-corrections.json`),
  `ranges` (species taken off zones, countries or ocean basins they don't live in, and old names a
  split replaced where the new one is listed and the old has no records of its own), `additions`
  (species an open regional list names for a country, added to the country row with evidence
  `list`), `unlisted-birds` (bird listings with 5 or fewer records that the region's cached eBird
  list in `data/ebird-spplist-cache` lacks, where that list already has 95% of the region's
  well-recorded birds; known feral and reintroduced populations stay), `flags` (vagrant and
  introduced overrides, kept through rebuilds by `region_species_manual_overrides`),
  `resident-mammals` (native bats and rodents flagged vagrant from record counts alone, where the
  species is listed as resident in a region within 300 km, or linked to one by a chain of such
  listings, as the escape rule does), `classes` (species filed under another
  class than the rest of their order, such as whales as fish), `sea-basins` (sea zone rows kept only
  by a neighbour across a land bridge, and strays recorded overwhelmingly in another ocean; deep-sea
  species are listed for review, not removed) and `shared-names` (report only). Every decision goes
  to `data/review/catalog-audit-fixes.tsv`. Preview by default; `--apply`, `--passes=`. Rerun it
  after any regions-stage run and before the tiers stage; a second run changes nothing.
- `apply-species-corrections.ts`: hand-checked fixes in `data/reference/species-corrections.json`
  (common name, Red List status, extinct flag, each with a reason) for species an upstream source
  describes wrongly, usually a lump whose name iNaturalist and IUCN use for one narrow part (the
  Galápagos tortoise). `refresh` applies the file at the end of its catalog and enrich stages, so a
  refresh never undoes one; run this after editing the file between refreshes.
- `fetch-wiki-pageviews.ts`: a year of English Wikipedia pageviews per tiered species, the
  interest correction for photo-rated tiers. Skips species fetched in the last 90 days.
- `catalog-quality-report.ts <out.json>`: tier spread and must-have species for a few regions, to
  compare before and after a rebuild.
- `backfill-aba-codes.ts`: eBird codes and ABA codes from `data/reference/ebird-taxonomy.csv`.
- `backfill-iucn-status.ts`: IUCN Red List status for every catalog species, into
  `species_traits.iucn_status` as the IUCN code (EX, EW, CR, EN, VU, LR/cd, NT, LC, DD, NE; the
  mapping is `packages/shared/src/iucn.ts`). Reads the Red List archive GBIF hosts (one 20 MB
  download, cached 30 days in `data/raw/iucn-red-list`) and matches by accepted name, IUCN's
  synonyms, the catalog's synonyms, GBIF's key link and Latin-ending spelling, in that order
  (`src/pipeline/iucnMatch.ts`). A split IUCN still assesses as part of its parent gets NE with a
  note naming the parent, not the parent's status. A species with no assessment is stored as NE
  with `iucn_checked_at`, except in groups IUCN covers comprehensively (birds, mammals,
  amphibians, reptiles, sharks and rays, corals), where it stays NULL with a note unless GBIF's
  own key link finds nothing either. Report only without `--apply`; `--report=FILE` writes every
  decision as TSV; `--gbif-fallback=listed|comprehensive|all|none` (default listed: about 2,000
  cached calls the first time). The refresh's catalog stage runs it.
- `build-species-synonym-map.ts`: the gbif_key synonym map `load-seed.ts` uses.

### Region checklists (`packages/data-pipeline/src/scripts/`)

- **`refresh-all-provinces.ts`**: runs `compute-provinces-bulk.ts`'s per-country GBIF download
  cycle for every country, one at a time. Checkpointed after each country, so rerunning the same
  command resumes with the next one without re-submitting downloads. `--countries=`, `--apply`,
  `--reset-checkpoint`, `--checkpoint=`. A full sweep runs for hours.
- `compute-provinces-bulk.ts`: province checklists from one GBIF SQL Download per country, with
  coordinates matched to province outlines, and the per-province partitions
  `compute-local-tiers.ts` rates tiers from (it writes no tiers itself). Exits non-zero when any
  country failed, eBird outages included, so `refresh-all-provinces.ts` retries it.
  `--countries=`, `--provinces=`, `--apply`, `--cache-only`, `--refresh-gbif-cache`,
  `--refresh-aggregate-cache`.
- `sync-vernacular-regions.ts`: keeps countries that have familiar regional groupings
  (`src/build/vernacular-regions-data.ts`) as country > group > province, nesting provinces the
  province build created flat, and moves isolated provinces (Galapagos) under their continent
  while they stay their country's for data. Idempotent; reports listed names that match no
  province. The refresh's regions stage runs it. `--apply` (previews without it)
- `compute-provinces-inat.ts`: lists for provinces with none, from iNaturalist Research Grade
  records only.
- `resolve-inat-places.ts`: iNaturalist place ids for regions that have none. Rerunnable.
- `fix-ebird-region-codes.ts`: points each province's `ebird_region_code` at a region eBird
  knows, from eBird's own lists per country (cached in `data/ebird-region-cache`): the code eBird
  uses that ends the same way (FR-38 to FR-ARA-38), else the one region of the same name (CN-BJ
  to CN-11). Reports the provinces with no single match. Then fetches eBird's species list for
  every corrected code and asks once more for any cached empty under a code eBird knows, at
  eBird's pace; a rerun carries on. `--apply`
- `add-new-species-to-checklists.ts`: puts species the catalog gained after a province was built
  onto that province's list, from the cached iNaturalist and eBird lists only. Rerunnable.
  `--apply`
- `refresh-inat-counts.ts`: every place's iNaturalist research-grade list with photo counts, for
  places cached without them. About 1 request a second; run it on its own. Exits non-zero when
  more than `--max-failed=` places (10) couldn't be fetched; a rerun fetches only those.
- `check-ebird-only.ts`: takes province listings backed by eBird alone (under 5 records, no open list in
  `data/reference/open-region-lists.json` naming them there) off the checklists, and drops an eBird split
  whose accepted species the province already lists (`data/reference/ebird-taxon-map.json`). Does nothing
  while the open-list file is empty. Writes every removal to `data/review/ebird-only-unsupported.tsv`.
- `remove-escapes.ts`: takes escaped pets and one-off releases off province and country lists.
  Land mammals except bats, reptiles, amphibians, flightless birds and the pet and collection birds in `data/reference/captive-origin-species.json` only; a thin listing goes
  only when no chain of nearby listings links it to an established population (where the species
  is introduced, established takes a real share of the province's records, not a few photographed
  pets). In a province too little recorded to judge, an introduced species with one or two
  records goes by the same rules. Farm and pet animals (cats, cattle, goats, sheep, horses,
  donkeys, camels, guinea pigs and the like) stay only with 20 records or more. Listings in
  `data/reference/known-feral-populations.json` (species, region, country, reason) always stay.
  A preview leaves the database untouched. `--apply`
- `build-country-checklists.ts`: each country's list from its provinces, its own well-evidenced
  species, and its iNaturalist list, and each regional group's from its provinces.
  `--countries=`, `--apply`
- `apply-inat-common-names.ts` (`npm run apply-inat-common-names`): iNaturalist's name for every non-bird; `data/reference/common-name-overrides.json` (scientific name to display name) wins over it and is never held back. `--apply`
- `apply-inat-membership.ts` (`npm run apply-inat-membership`): iNaturalist decides each province's
  and country's list (one research-grade observation in its place) and its vagrants (seen in at
  most 2 of the last 10 complete years, where the group is well observed; GBIF's flag only where
  iNaturalist can't tell). Groups are rebuilt from their provinces. Yearly counts are cached in
  `data/inat-year-counts-cache`, so a rerun resumes. Prints per-region changes and spot checks;
  with `--apply` it then reruns the escape, eBird exotics and introduced passes
  (`--no-followups` skips them). Rerun the tiers afterwards. `--countries=`, `--apply`
- `apply-ebird-exotics.ts`: birds' exotic status from eBird's observations of the last 30 days in
  each province (needs `EBIRD_API_KEY`; cached in `data/ebird-exotic-cache`, one more window per
  run once the newest is 90 days old, at most `--max-requests` a run as eBird allows 500 an hour).
  Birds eBird has seen there only as Escapees come off province, group and country lists, and so
  do thin listings (under 5 records) of birds eBird has seen escaped elsewhere when nowhere within
  1,000 km has them wild, naturalized or well recorded; Naturalized and Provisional ones get the
  Introduced flag, except natives reintroduced in their old range
  (`data/reference/reintroduced-natives.json`). A province eBird has no region for borrows the
  status of its group's eBird region, else its country's (status only, never the species list).
  `--apply`, `--max-failed=` (20), `--max-requests=` (1000)
- `apply-introduced-flags.ts`: which listings are introduced species, from iNaturalist's
  establishment status for each province and country (cached, about 1 request a second).
  Established ones get the Introduced flag, strays the Vagrant flag, and natives only flagged by
  the old distance guess lose it. Rewrites `species_nonnative_countries`. `--apply`
- `fetch-worms-environment.ts`: WoRMS habitats (marine, brackish, freshwater, land) for every
  fish and marine mammal, into `species_traits.worms_*`. Run by the regions stage before the sea
  zones. `--recheck-after-days=` (default 180), `--limit=`
- `compute-sea-zones-offline.ts`: every sea zone's fish and marine mammal checklist from the
  cached GBIF country downloads, in one pass (see "Replacing the sea zones"). Freshwater-only
  species (by WoRMS) are left off, and a marine species with only a sliver of its records in a
  zone stays when a neighbouring zone has it well recorded, unless that neighbour is across a land
  bridge (`src/build/sea-basins.ts`: the Caribbean and Panama's Pacific coast). Run by the regions stage. `--apply`, `--zones=`, `--countries=` (some downloads only, for trying it out),
  `--concurrency=`
- `build-sea-zones-marine.ts` (`npm run build-sea-zones-marine`): every sea zone's molluscs,
  cnidarians, echinoderms, crustaceans, sponges, tunicates, sea turtles and sea snakes from OBIS
  checklists of the zone polygon, cached in `data/obis-checklist-cache/`. Replaces only those
  classes' rows; strays from another ocean go to `data/review/sea-zones-marine-strays.tsv`. Run by
  the regions stage after the fish. `--apply`, `--zones=`, `--offline`
- `build-country-marine-obis.ts` (`npm run build-country-marine-obis`): country rows for the same
  classes from OBIS country areas (5+ records, or 1+ and photographed there, and on a nearby sea
  zone), evidence `obis`, rows from other sources left alone. Cached in
  `data/obis-checklist-cache/areas/` with each area's dataset licences; rows and the licence mix in
  `data/review/obis-country-*.tsv`. The regions stage runs it after the country lists, before 6c.
  `--apply`, `--countries=`, `--offline`, `--any-records`
- `compute-sea-zones.ts`: one sea zone's checklist from live GBIF polygon searches, for a targeted
  recompute; ~13s a request, so not for every zone. `--apply`, `--zones=`, `--recompute`
- `restore-published-rows.ts` (`npm run restore-published-rows`): puts back checklist rows the
  2026-10-10 province rebuild dropped only for lack of an iNaturalist photo, read from the
  published packs (cached in `data/published-packs-cache`), flagged vagrant.

### Rarity tiers (`packages/data-pipeline/src/scripts/`)

- `compute-local-tiers.ts`: absolute tiers for every checklist row from the province data on disk
  and the cached iNaturalist counts (`packages/data-pipeline/src/build/local-tier-model.ts`), plus
  the removal checks that need those inputs (unconfirmed, extinct, never-photographed species, and
  birds eBird never had). A country's and a regional group's tier for a species is its easiest
  province's; a province with too little data takes its group's, else its country's. Offline,
  minutes for every country. A country whose rows carry tiers
  but whose partitions are gone from disk fails the run, since its old tiers would ship unchecked;
  rebuild its provinces, or pass `--allow-skip` (the refresh's `--allow-tier-skip`) to keep them.
  `--countries=`, `--inputs`, `--calibrate[=anchors.json]`, `--strict`, `--allow-skip`, `--apply`.
- `compute-endemic-countries.ts`: `species_traits.endemic_country_iso3`, the one country each
  endemic species lives in (endemic badges, trip endemic counts, species pages), from the GBIF
  country downloads, or a live GBIF call for a country with none, leaving out countries where its
  records look like escapees (`src/rarity/endemicCountries.ts`). Each country's counts are kept in
  `data/build/endemic-country-counts`, so a rerun rereads only countries whose download changed and
  writes only species whose answer changed. The refresh's endemic stage runs it. Report only
  without `--apply`; `--full` rereads every country; `--live-max-age-days=` (180).
- `compute-global-tiers.ts`: each species' worldwide tier, its easiest native country's tier.
  `--apply`.

### Gallery top-up (`src/scripts/top-up-galleries.ts`)

Species with fewer than `--min-photos` (5) publishable gallery photos get photos from their most-voted
research-grade iNaturalist observations (publishable licences only, one per observation, none
already in the gallery), up to `--target` (6). Photos that aren't of the animal are left out; the
rest are stored with their matching vectors. Writes the database in `DATABASE_URL`.

```
npm run top-up-galleries -w data-pipeline                                  # every thin species
npm run top-up-galleries -w data-pipeline -- --class=squamata,amphibia     # some taxon classes
npm run top-up-galleries -w data-pipeline -- --region=BLZ --per-class=100  # a capped regional run
npm run top-up-galleries -w data-pipeline -- --species-file=<ids.txt>      # only these species
```

`--region=` takes a country code (`BLZ`) or a province's ISO code (`BZ-SC`).

**Resume:** rerun the same command; only species still under `--min-photos` are read again, from the
iNaturalist response cache. Prints a per-class summary (photos added, licences, photos left out).

### Open gallery vectors (`src/scripts/open-vectors.ts`, plan item D-06)

CLIP vectors of openly licensed iNaturalist photos, with every photo's credit, so the gallery
vectors can be shared without non-commercial or share-alike conditions. The job writes files
only, never the database; importing them into the catalog waits for a republish and the
maintainer's go-ahead (`docs/plans/next-catalog-republish.md`).

```
npm run open-vectors -w data-pipeline                          # every group, birds first
npm run open-vectors -w data-pipeline -- --taxa=birds,mammals  # just these groups
npm run open-vectors -w data-pipeline -- --per-species=10      # photos per species (default 6)
npm run open-vectors -w data-pipeline -- --limit=50            # stop after 50 species
npm run open-vectors -w data-pipeline -- --dry-run --limit=5   # show the picks, fetch no photos
npm run open-vectors -w data-pipeline -- --refresh-metadata    # switch to iNaturalist's newest dump
```

`--taxa` takes `birds`, `mammals`, `reptiles`, `amphibians`, `fish` or any `taxon_class`. To run it
in the background: `nohup nice -n 19 npm run open-vectors -w data-pipeline > /dev/null 2>> packages/data-pipeline/data/open-vectors/run.log &`.
Progress (species done of total, photos, photos a second, ETA) goes to
`data/open-vectors/run.log` about once a minute: `tail -f` it. Stop it with `kill <pid>`: it
finishes the species it's on and writes the files.

**Resume:** rerun the same command. Downloads continue by byte range, the index is built once,
finished species are skipped and a half-done species keeps the photos it has. Nothing is redone.
A finished species that is short of `--per-species` (counting Lifer's own open gallery photos) is
looked at again, fetching only candidates not tried before.

**What it collects**, all under `data/open-vectors/` (git-ignored):

- `inat/`: the [iNaturalist Open Data](https://github.com/inaturalist/inaturalist-open-data)
  metadata (taxa, observers, observations, photos; about 34 GB), each checked against its S3 ETag.
- `candidates.parquet`: up to 80 candidate photos per species, built once with DuckDB (a few
  minutes). Only research-grade observations of animals, and only photos whose own licence is CC0,
  CC BY or public domain (never NC, SA, ND or unknown), at least 500 px.
- Species come from `DATABASE_URL`, read-only: matched by iNaturalist taxon id, then by
  scientific name or synonym (a name only for species no taxon matched by id). A species whose
  open gallery vectors already reach `--per-species` is skipped, and photos already in Lifer's
  gallery are never taken again.
- Per species, photos from different observers first, then different places and seasons. Each
  medium photo is fetched into memory (never saved), re-encoded and embedded exactly as Lifer's
  gallery vectors are (CLIP ViT-L/14, `EMBEDDING_MODEL_VERSION`), then appended to `rows.jsonl`
  with its photo id, taxon, photographer, licence, credit line and source page.
- At the end of every run: `lifer-open-vectors-<model>.prve.gz` in the open reference vectors
  format (PRVE version 1), read back and checked, and
  `lifer-open-vectors-<model>-provenance.tsv`, one line per row.

**Credits:** every vector names its photographer, licence and iNaturalist photo page; whatever
uses the vectors shows the credits grouped by photographer and licence, as CC BY requires. The
metadata is iNaturalist Open Data on the AWS Open Data Sponsorship Program. GBIF photos for the
species iNaturalist leaves without open photos are a later step.

### Enrichment and vectors

- **`enrich-all-species.ts`**: photos and descriptions from iNaturalist and Wikipedia.
  `--taxa=`, `--listed-only`. Skips enriched species, safe to rerun. Without `--taxa=` it first
  builds a GBIF checklist for each North American country that has none, to order the work
  (membership, frequency and vagrant flags only, never tiers); the refresh always passes `--taxa=`.
- `recheck-null-photo-species.ts`: retries enriched species that came up with no photo, taking only
  photos whose license allows publishing. Each species is checked again only after
  `--recheck-after-days` (90 by default, tracked in `species.photo_checked_at`); the refresh passes
  `--listed-only`. It stops early if iNaturalist keeps refusing requests, and carries on next run.
  `--countries=`
- **`backfill-descriptions.ts`**: descriptions straight from the Wikipedia article for every
  species without Wikipedia-sourced text (none, or iNaturalist's cut-off copy of the lead). Finds
  the article by the catalog's `wikipedia_title`, iNaturalist's cached link, Wikidata (GBIF id or
  taxon name) or the scientific name, 20 leads a request, and keeps text by the shared rule in
  `packages/core/src/species/descriptionText.ts`. Stores the article's revision id
  (`species.wikipedia_revision_id`); `--refresh` checks 50 revisions a request and refetches only
  edited articles. Resume-safe (each batch is stamped in `species.wikipedia_checked_at`, species
  without an article are looked up again after `--recheck-after-days`, 90). Stops early when
  Wikipedia or Wikidata keeps refusing. `--missing-only`, `--lead-only`, `--limit=`, `--species=`,
  `--dry-run`, `--lang=` (only `en` is stored today). About an hour for 76,000 species with no text.
- `repair-missing-reference-photos.ts`: re-downloads cached main and gallery photos
  whose file is missing. `--dry-run`, `--countries=`, `--adopt`. Needs `APP_DATA_DIR` set to the
  folder the recorded paths live under. `build-region-pack.ts` fails on a missing photo file and
  names this script (`ALLOW_MISSING_PHOTOS=1` overrides).
- `flag-non-photo-reference-images.ts`: finds reference images that are range maps,
  charts or spectrograms by comparing their CLIP vectors with text descriptions. Report first
  (`--out=flagged.json`), review, then `--apply=reviewed.json`: each URL goes into
  `reference_photo_blocklist` (shipped in the catalog), gallery images are deleted, and a map used
  as a main photo is replaced by the first real gallery photo. Hits above a margin of 0.06 are
  reliably maps or charts; between 0.02 and 0.06, review by eye.
- `build-captive-species.ts`: writes `core/src/species/captiveSpecies.json`, the animals iNaturalist
  users most often record as captive (zoos, aquariums, pets; at least 30 captive records). Species
  matching offers them in every region, weighted by how captive the photo's scene looks. Rerun
  before a catalog update: `npx tsx packages/data-pipeline/src/scripts/build-captive-species.ts`.
- `build-portrait-prompt-vectors.ts`: one-time. Embeds the text prompts that tell portraits from
  eggs, nests, specimens, drawings and the like into `core/src/species/portraitPromptVectors.ts`.
  Rerun only when the prompts or the CLIP model change, then clear `portrait_kind` and
  `reference_portrait_kind` so the refresh command's `vectors` stage scores everything again.
- `fetch-occurrence-stats.ts`: `species_traits.occurrence_count` / `last_occurrence_year` (powers
  Hide-Obscure/Ghost/Lost), the same values one GBIF call per species gives, but about 200
  species per request, grouped by order. Each species GBIF answered for is stamped in
  `occurrence_checked_at` (no records means 0 and no year) and skipped until older than
  `--recheck-after-days` (90 by default; 0 takes every species). `--only-missing` (species
  with no count yet; the refresh passes this), `--no-data` (count 0 or none), `--limit=`, `--batch-size=`, `--interval-ms=`
  (1000). Stops early if GBIF keeps answering 429; the next run carries on.
- `backfill-reference-embeddings.ts`: CLIP vectors for reference and gallery photos that have
  none, with the app's own inference code on the full-precision model (both CLIP files are
  downloaded the first time, checksum-verified). `--region=<name>`, `--dry-run`, and
  `--grayscale-only`, which recomputes just the vectors of photos whose file is grayscale.
- `backfill-text-embeddings.ts`: `species_text_embeddings`, the zero-shot text blend
  used when a species has no photo vector yet.
- `python/compute_id_model_vectors.py`: the identification model's (BioCLIP 2) text,
  reference-photo and gallery-photo vectors, into the `id_model_*` tables. Full precision on the
  GPU; installs match against them with the int8 ONNX export. `--only=text|reference|gallery`,
  `--region=<name>`.
- `python/export_id_model.py <dir>`: the identification model files installs download: int8 for
  the CPU (`bioclip-2-v1.onnx`) and full precision for GPUs (`bioclip-2-v1-fp32.onnx`). Only when
  the model or its version changes. Update both checksums in
  `packages/core/src/species/modelChecksums.ts` before uploading. Publish with `gh release upload models <file> --clobber` (create the release once with
  `gh release create models --title "Models" --notes "Model files installs download." --prerelease`).
- `python/export_scene_model.py <dir>`: the scene model files installs download for Gallery search:
  int8 for the CPU (`upernet-convnext-tiny-ade-v1.onnx`) and full precision for Intel Macs
  (`upernet-convnext-tiny-ade-v1-fp32.onnx`). Only when the model or its version changes. Update both
  checksums in `packages/core/src/species/modelChecksums.ts` before uploading. Publish with
  `gh release upload models <file> --clobber`.
- `python/export_clip_model.py <dir> [fp32.onnx]`: the CLIP model's per-channel int8 CPU file
  (`<dir>/clip-vit-l14-v2.onnx`) from Xenova's full-precision export, which it downloads to
  `<dir>/clip-vit-l14-v2-fp32.onnx` (1.2GB, checked by sha256) unless given. GPUs run the fp32
  file. Publish the int8 file with `gh release upload models <dir>/clip-vit-l14-v2.onnx --clobber`.
- `regenerate-clip-vectors.ts`: CLIP vectors at `clip-vit-l14-v2` for every reference and gallery
  photo, at full precision, through the app's own inference code. Resumable and incremental.
  Stages into `clip_vector_regen`; `--apply` swaps them into `species_reference_embeddings` /
  `species_reference_gallery_embeddings` in one transaction, refusing while any photo is missing
  one. `--limit=N`, `--dry-run`, `--model=<fp32.onnx>` (or `CLIP_V2_FP32_MODEL`; default
  `data/build/models/clip-vit-l14-v2-fp32.onnx`). Switch `EMBEDDING_MODEL_VERSION`
  (`packages/core/src/config.ts`) and the catalog seed's default in the same change as
  the `--apply`, or the vectors stage recomputes every vector with the old model.
- `load-species-notes.ts` (`npm run load-species-notes`): loads the offline-written habitat,
  identification and summary notes into `species`. Skips unchanged rows. `--dry-run`

### Data checks (`packages/data-pipeline/src/scripts/`)

- `check-fossil-status.ts`: flags fossil-only species as fully extinct.
- `detect-unobserved-legendary.ts`, `detect-implausible-regions.ts`: read-only passes flagging
  likely-bad data for review.
- `flag-vagrant-mismatch-inat.ts`: a read-only report of listings iNaturalist doesn't back up.
- `verify-vagrant-flags.ts`: checks vagrant flags against GBIF distributions.
- `benchmark-matching.ts` (`npm run benchmark-matching`): species-matching quality per taxon class
  on the catalog's own gallery photos, through the import path. `--per-class=`, `--label=`.
- `label-smart-tags.ts` (`npm run label-smart-tags -w data-pipeline -- --photos=<folder> --labels=<file>`):
  a local labelling page (http://127.0.0.1:5199) for the smart tags benchmark set
  (`docs/plans/smart-tags.md`, section (g)). Reads the photo copies, never writes to that folder;
  saves a labels TSV after every photo and resumes from it. `--vocab=`, `--port=`.
- `calibrate-smart-tags.ts` (`npm run calibrate-smart-tags -w data-pipeline -- --labels=<file> --photos=<folder> --out=<folder>`):
  fits a threshold per CLIP vocabulary term on half the sessions (95% precision) and judges it on
  the other half (90% bar, 50 hits); writes `calibration.json` and `report.txt` to `--out`.
  Photo vectors are cached in `--out`, so a rerun only embeds new photos. `--bootstrap-catalog`
  labels the Subject terms on catalog reference photos instead (read-only on `DATABASE_URL`;
  `--per-class=`, default 120). `--vocab=`, `--fit-precision=`, `--bar=`, `--min-predicted=`.

The two vagrant scripts write their JSONL logs to `data/reports/vagrant/` at the repo root
(gitignored), or to `VAGRANT_REPORTS_DIR` when it's set.

### Packs and the catalog seed (`packages/data-pipeline/src/`)

- **`scripts/refresh.ts`**: the one command (see above). Its pack stage is `pipeline/packs.ts`
  and its gate `pipeline/gate.ts`.
- `scripts/doctor.ts` (`npm run doctor -w data-pipeline`, `-- --publish` for publishing too):
  checks this machine against what the refresh needs and prints a pass/fail list. Read-only.
- `build/build-region-pack.ts`: builds one region's or sea zone's pack archive (taxon-split); used
  by the pack stage, and runnable alone for one pack.
- `scripts/replace-sea-zones.ts` (`npm run replace-sea-zones`): swaps the sea zones for the IHO
  seas and national parts of the oceans, and relinks every region to them (see "Replacing the
  sea zones"). `--apply`
- `build/build-pack-index.ts`: builds `pack-index.json` from built packs' manifests and merges in
  every published pack this batch didn't rebuild, so a build in a scratch folder never drops
  published packs.
- `pipeline/packStore.ts`: the pack store. Packs are published as a few shard files
  (`lifer-packs-<build>-<n>.bin`) next to `pack-index.json` on `packs-latest`, not one release
  asset per pack; each index entry has its shard's `url`, a `range` and a `sha256`, and installs
  fetch just that range. Rebuilt packs go into new shards, unchanged ones keep their place, and a
  shard nothing uses is deleted on publish.
- `scripts/build-catalog-seed.ts <out.sql.gz>`: the bootstrap snapshot every fresh install
  (desktop and Docker) restores on first launch, published as `catalog-latest`, plus one float16
  `*.bin.gz` per vector table (CLIP and identification model) and `catalog-manifest.json` with
  each file's sha256. `refresh --publish` builds it and checks every file against the manifest
  before uploading anything, then uploads it after the packs. Needs
  `DATABASE_URL` pointed at a fully enriched database and a `pg_dump` 18: `PG_DUMP_BIN`, else a
  desktop build's bundled one (`LIFER_POSTGRES_DIR`, the staged `resources-staging/postgres`, an
  installed Lifer.app), else `docker exec <container> pg_dump` when `DATABASE_URL` is a port a
  local Docker container publishes, else `PATH`'s (`src/pipeline/pgDump.ts`). Run alone, follow
  it with `gh release upload catalog-latest <seed>.sql.gz <dir>/*.bin.gz --clobber`, then the
  manifest last (or `scripts/publish-catalog-seed.ts <dir>`). A session lock lets one build run per
  database at a time. It dumps copies of the catalog tables made in a scratch `seed_export` schema
  without local file paths or Other Taxa rows, so the source database is never modified; a build
  that dies partway leaves only that schema, which the next build drops.

### Recurring ops

- `backup.ts` (data-pipeline): the one cron-worthy script outside the refresh: a `pg_dump -Fc` of
  `DATABASE_URL` (through the Docker container when no matching `pg_dump` is installed,
  `pipeline/dbSnapshot.ts`) and an archive of `DATA_DIR`, into `LIFER_BACKUP_DIR`
  (default `data/backups`). The doctor warns when the newest dump is over 30 days old.
- `clear-gbif-cache.ts` (data-pipeline): clears cached GBIF responses. `--like=`

### Desktop build tooling (`apps/desktop/scripts/`)

`npm run dist -w desktop` chains `prepare-resources.js`, `fetch-node-sidecar.js`,
`fetch-catalog-seed.js`, `tauri-build.js` and `resign-macos.js`. `headless-postgres.js`
(`start`/`stop`/`status`/`url`) runs the app's embedded Postgres as an independent process, so a
long-running script can point `DATABASE_URL` at it while the app is rebuilt or relaunched.

### npm aliases

Besides the build-seed aliases below, `npm run <alias> -w data-pipeline` runs: `refresh`,
`doctor`, `migrate`, `load-seed`, `fix-catalog-audit`, `build-region-pack`, `build-pack-index`, `replace-sea-zones`,
`backup`, `enrich-all-species`, `backfill-descriptions`, `apply-photo-licenses` (the photo license
policy once, after editing photos by hand; the vectors stage also applies it before computing
vectors) and
`backfill-photo-withheld` (`species.photo_withheld` for listed species with no publishable photo;
`--dry-run`, `--no-network`).

### Taxon seeds (`packages/data-pipeline/src/build/`)

`build-seed-*.ts` build one taxon group's species from GBIF and the trait sources in
[DATA_SOURCES.md](./DATA_SOURCES.md). Each has an npm alias: `build-seed` (birds),
`build-seed-mammals`, `-fish`, `-amphibians`, `-squamata`, `-testudines`, `-corals`,
`-jellies-anemones`, `-sponges-tunicates`, `-echinoderms`, `-crustaceans`, `-marine-mollusks`,
`-cephalopods`, `-nudibranchs`, and `build-seed-test` (a handful of species, to run the whole pipeline end to end in minutes). Run one with
`npm run build-seed-<group> -w data-pipeline`, then `npm run load-seed -w data-pipeline`. The groups
with no trait source of their own are entries in `seed-groups.ts`, built by
`build-seed.ts --group=<name>` (what their aliases run).
`build-seed-generic.ts` is the shared builder (GBIF, common names, Wikidata) for groups with no
trait source of their own. They're only rerun
when onboarding a new taxon group; the refresh keeps existing groups current. A seed assigns no
tiers: `load-seed` starts a new species as unrated (reason `no_data`) and never touches an
existing tier, and the refresh's tiers stage rates it.

### Everything else

`packages/data-pipeline/src/fetch/*.ts` are library modules, one per source, used by the seed
builders and the refresh.
