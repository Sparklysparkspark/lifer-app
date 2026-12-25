# MOD-4 implementation plan: bring my Lifer over, and merge into a Beaver that has photos

Status: plan, 2026-12-24. No code changed. Breaks down MOD-4a and MOD-4b from
[One archive app with modes](./modular-photo-apps.md) ("Bring my Lifer over", "If both apps are installed", "Dropping
back to Lifer only", "Phases", "Risks"), on top of [MOD-3](./mod-3-implementation.md) (the Beaver build, the family
lock, `library-owner.json`, separate settings folders, sync protocol 4). Task prefix `MOD4-`.

**Goal.** One click in Beaver brings a Lifer library over: the database, every link (server, phone, Lightroom,
iNaturalist, API keys) and the derived files, while every original stays exactly where it is. The old Lifer copy is
untouched until the new one is verified, stays as a backup until the person removes it, and Lifer never writes to it
again. Move back reverses it. MOD-4a does this into an empty Beaver; MOD-4b merges a Lifer library into a Beaver
that already holds photos, with no duplicates and no copied originals.

**The two rules that bind every task.**

1. **Never two writers.** At no moment may Lifer and Beaver both be able to open one database or one library
   folder for writing. The family lock (`apps/desktop/src-tauri/src/family.rs`, `~/.lifer-family/running.json`)
   already keeps the two apps from running together, and `library-owner.json` in the library folder already makes
   an app refuse a library another app owns (`check_library_owner`, called from `api.rs:357` before Postgres
   starts). MOD-4 adds a third guard, a handover marker in the app data folder, because the owner file alone can't
   stop Lifer opening its old database when the library folder is on an unplugged drive (`claim_library` returns
   `Ok` for a missing folder, `family.rs:157-160`).
2. **Never lose a photo.** No step deletes or moves an original. No step deletes a database or app data folder;
   replaced ones are set aside as backups, listed in Settings with their size and a Remove button. Every step is
   resumable from a marker, and a crash at any point leaves one of the two libraries whole and owned.

**What MOD-4 doesn't do.** Publish (MOD-5), Vehicles (MOD-6), the phone app (MOD-7), and bringing over between two
computers (that is sync's job: link both to a server). A NAS server needs nothing brought over (main plan, "With a
NAS server library").

**How we know Lifer is unchanged.** A Lifer that never sees Beaver runs no new code path: the handover marker is
absent, so startup is byte-for-byte today's; Settings > Library's new line shows only when photos in other modes
exist (never for a Wildlife-only account); every existing Rust, API and web test passes unedited, and the MOD-3
screenshot pass of Lifer's pages matches.

**Models.** Opus 5.5 builds and reviews everything that copies, swaps, merges or deletes (the shell job, the merge
engine, the markers, recovery). Sonnet 5.5 builds the UI and docs, with an Opus review on any UI that starts the job
or removes a backup.

## Open decisions (owner to answer later; the plan builds the recommendation)

1. **When the copy is verified and Beaver is still empty: switch at once, or ask?** Recommend switch at once (it is
   the action the person started, nothing in an empty Beaver can be lost, and the old copy stays as a backup). One
   constant, `SWITCH_WHEN_EMPTY` in `bring_over.rs`; `false` shows a "Your Lifer library is ready" row with Open.
2. **MOD-4b direction: which library is the base?** Recommend Lifer's copy becomes Beaver's library and Beaver's own
   photos merge into it. Lifer's side is almost always the big one (fewer rows move), and it keeps Lifer's instance
   id, so the NAS server, the paired phone, the Lightroom key and iNaturalist carry on untouched. The merge engine
   (MOD4-12) takes any source and target, so flipping it changes only which cluster MOD4-13 stages.
3. **A photo that is in both libraries (same fingerprint).** Recommend newest edit wins per photo, judged by
   `updated_at`. That is safe here because both databases were written on this one computer with one clock (sync
   avoids comparing clocks only because a server and a desktop have two). One exception: a wildlife species is
   never dropped, so if the newer copy is a General photo with no species and the older one has a species, the
   photo stays Wildlife with its species. One rule in `mergeCaptures.ts`.
4. **Albums and trips with the same name in both.** Recommend keep both, and list them in the finished summary so
   the person can merge them (user decides). Merging by name is one `ON CONFLICT` change if the owner prefers it.
5. **Beaver's library folder after bring-over.** Recommend Lifer's library folder becomes Beaver's (that is where
   nearly every original lives, so nothing moves). Beaver's own earlier folder (`Pictures/Beaver`) keeps its files,
   referenced in place. If Lifer's library sits inside Lifer's app data folder (older installs, `commands.rs:389`),
   Settings > Library shows one line with the existing Move action; nothing moves by itself.
6. **The models cache.** Recommend clone or copy Lifer's (`model_cache.rs`, the OS cache folder) so matching works
   offline straight away; skipped, not failed, when space is short (it downloads again). One entry in the copy list.

## Settled by the main plan or MOD-3 (not reopened)

- Copy then hand over, never adopt Lifer's folders in place (main plan decision 4). Copy-on-write where the disk
  supports it, a plain copy elsewhere, both behind one function.
- Merge into a non-empty Beaver is not in the first release (main plan decision 5): MOD-4a ships first, and until
  MOD-4b lands a non-empty Beaver says "Merging into a library that already has photos comes in a later update".
- Nothing is deleted automatically. Backups stay until Remove.
- Ports stay shared (4310 and the phone port), so the Lightroom plugin and the phone reach whichever app runs.

## What today's code already gives us

| Need                                    | Already there                                                                                                    |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Lifer isn't running                     | The family lock: while Beaver runs, Lifer can't (`family.rs` `claim_at_startup`)                                 |
| A stopped, consistent database to copy  | Lifer's cluster is stopped when Lifer isn't running; `embedded_db.rs:59` `clear_stale_lock_if_dead`              |
| A second Postgres on a spare port       | `pg_upgrade.rs` `Servers::start`, `psql`, `stop_server`, `free_port`, `free_bytes`, `dir_size` (private today)   |
| Migrating a copy                        | `api.rs:723` `run_migrations(app, resources, url, backups)`; exit code 3 means "newer library" (`NEWER_LIBRARY`) |
| A crash-safe, phased marker             | `pg_upgrade.rs` `Marker` with `Converting`, `Swapping`, `Swapped` and `recover`                                  |
| Startup progress on the window          | `pg_upgrade::report_setup`                                                                                       |
| One owner per library                   | `library-owner.json` (`family.rs` `claim_library`)                                                               |
| Fingerprint merge, newest wins          | `apps/api/src/sync/pushServer.ts` `applyPushedCaptures`, `applyPushedUserSpecies`; `sync/library.ts` feeds       |
| Shell to API calls only the shell makes | `x-lifer-shell-token` (`api.rs:934` `report_picked_files`, `apps/api/src/plugins/routes.ts:89` `requireShell`)   |
| Background jobs with progress           | `apps/api/src/lib/job.ts` `createJob`                                                                            |
| Lightroom plugin outside the app        | `apps/api/src/integrations/lightroom/plugin.ts` copies it into Lightroom's own `Modules` folder                  |
| Phone found by instance id              | `companion_listener.rs:577`: the mDNS name carries the instance id, not the app name                             |

**What lives where (the inventory every copy task works from).** Per app, the app data folder is
`<OS data dir>/<identifier>` (`app.lifer.desktop`, `app.lifer.beaver`), so each app finds the other's as a sibling.

| Item                                                                                               | Where                                                                                      | Bring-over                                       |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| Database cluster, its password                                                                     | `app-data/postgres-data`, `app-data/postgres-password`                                     | Clone                                            |
| At-rest key for iNaturalist tokens and share links                                                 | `app-data/secrets` (`apps/api/src/lib/secretBox.ts:130`)                                   | Clone (without it those values can't be read)    |
| Derived images (thumb, display, medium, large, card, full, video-preview, reference-*, cover-clip) | `app-data/<kind>`, rows hold absolute paths (`packages/core/src/uploads/image.ts:103-111`) | Clone, then rewrite the paths                    |
| Offline maps, uploads work folder, plugins, approvals                                              | `app-data/maps`, `app-data/uploads`, `plugins/`, `plugin-approvals.json`                   | Clone                                            |
| Desktop config, window state, companion settings                                                   | `desktop-config.json`, `window-state.json` (`store.rs`)                                    | Copy                                             |
| Server link, phone certificate                                                                     | `app-data/server-link.json`, `companion-cert.pem`, `companion-key.pem`                     | Copy                                             |
| API settings (`dataDir`, `librarySeen`)                                                            | `~/.lifer/settings.json` (Beaver: `~/.beaver`)                                             | Write Beaver's from Lifer's, never touch Lifer's |
| Models, GPU runtime                                                                                | OS cache folder (`model_cache.rs`)                                                         | Clone or copy (open decision 6)                  |
| Pre-update dumps, pids, pack index caches                                                          | `database-backups`, `api.pid`, `pack-*-cache.json`                                         | Skipped                                          |
| The library itself (originals)                                                                     | The library folder, possibly `<app data>/data`                                             | Never copied, never moved                        |

The copy is "everything in the app data folder except the skip list", so a folder added later is carried by default
and a test (MOD4-05) fails when a new top-level item appears that is neither copied nor skipped on purpose.

## Blockers and gaps found in today's code

None block MOD-4. These must be handled, and are, by the tasks named:

- **Absolute derived-file paths.** `photos.display_path`, `thumb_path`, `preview_path`, `species.reference_*_path`
  and `species_reference_photos` paths are absolute paths into Lifer's app data. Left alone, Beaver would read
  Lifer's files, and Remove backup would empty every thumbnail (`healDerivatives` in `apps/api/src/photos/routes.ts`
  would then rebuild them one by one, and can't for a photo on a disconnected drive). MOD4-05 rewrites them.
- **Library inside Lifer's app data.** Older installs keep the library at `<app data>/data`
  (`commands.rs` `local_library_dir`). Lifer's Remove all data (`remove_data.rs`) would then delete a library Beaver
  now uses. MOD4-03 makes it skip any library folder whose `library-owner.json` names another app.
- **Unplugged library drive.** `claim_library` lets an app start when the library folder is missing, so the owner
  file can't stop Lifer opening its old database. MOD4-03's app-data marker does.
- **Lock race.** `family.rs:133` notes two apps launched in the same instant can both claim the lock. Bring-over also
  refuses while Lifer's `postmaster.pid` names a live Postgres (MOD4-05).
- **A Lifer run after the copy.** If Lifer is opened between the copy and the switch, its database changes and the
  copy is stale. MOD4-06 compares Lifer's `global/pg_control` (size, mtime, hash) at copy time and switch time, and
  starts the copy again when it changed.

## Standing rules for every task

- Commits: organised, themed commits on main, no branches or PRs, no AI attribution. Never `git add -A`, never stash;
  `git add -p` for files another session may touch (`apps/web/src/locales/en.json`, `lib.rs`'s command list,
  `capabilities/default.json`).
- Migrations and integration tests run with `DATABASE_URL` pointing at `lifer_test`, never `lifer`. MOD-4b's
  two-database tests create their second database from `TEST_DATABASE_URL` the way
  `apps/api/src/sync/journeys.integration.test.ts` does.
- **Never touch the owner's real data.** No task, spike or test reads or writes the owner's real library, real
  `~/Library/Application Support/app.lifer.desktop`, `~/.lifer`, `~/.beaver` or `~/.lifer-family`. Rust tests use
  temp folders; any built app or dev server runs with `HOME` (and on Windows `APPDATA`, on Linux `XDG_DATA_HOME`)
  pointed at a scratch folder, and with an invented library (`/Volumes/Archive A/Family Trips`, 2,000 generated
  photos).
- No rebuild of the desktop dev app while any worker is editing `apps/web` or `apps/api`.
- Generated API types: API tasks in one wave don't commit `schema.gen.ts` or `openapi.gen.json`; the wave's stabilise
  pass runs `npm run gen:api-types` once.
- New Tauri commands go in `lib.rs`'s handler list and `capabilities/default.json` (the
  `every_registered_command_is_permitted` test enforces it), and check `is_trusted_sender` or `from_bundled_page` like
  their neighbours.
- No em dashes in code, comments, copy or docs. Short why-comments. Copy uses `{appName}` and names the other app
  with the shell's `APP_NAME` or `appName()`.
- UI tasks read `docs/plans/ux-rules.md`, name the rules they touch, use house components (`SettingsGroup`,
  `SettingRow`, `Button`, `ProgressBar`, `Modal`, `EmptyState`), and finish with the screenshot HIG self-review in
  light and dark at 390, 1280 and 2560 px, with extremes: a 500,000-photo library, a 200-character library path,
  a 3 TB plain copy (progress that runs for an hour), and a 120-character translated line.
- **Owner principles here.** The copy runs in the background with real progress and Cancel (F2, F4, P6); the window
  stays usable. Offline: nothing in bring-over needs the network. Zero config: no setting, no file to edit.

## Migration numbers

MOD-4 owns 249 to 254. **None is needed:** the handover state lives in marker files (it must be readable before any
database starts), and the merge's resume point lives in `install_settings` (key `library_merge`), which is
key-value already. The range stays reserved for MOD-4 follow-ups. Main's latest is `248_user_modes_stamp.sql`.

## The shell's command contract (fixed here so UI and shell tasks run in parallel)

Beaver build only unless noted. All return plain-words errors, never raw ones (S1, S10).

| Command                 | Returns                                                                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bring_over_find`       | `null`, or `{ libraryFolder, bytes, clone: boolean, freeBytes, remote: boolean, blocked: null \| "updating" \| "moving" \| "newer" \| "older-database" \| "no-room" }` |
| `bring_over_start`      | `()`; starts or resumes the job                                                                                                                                        |
| `bring_over_status`     | `{ phase: "idle" \| "copying" \| "checking" \| "ready" \| "switching" \| "merging" \| "done" \| "failed", fraction, bytesDone, bytesTotal, error, summary }`           |
| `bring_over_cancel`     | `()`; allowed until `switching`                                                                                                                                        |
| `bring_over_open`       | `()`; switches now (when `ready`, open decision 1)                                                                                                                     |
| `library_backups`       | `[{ id, label, bytes, createdAt }]` (both builds)                                                                                                                      |
| `library_backup_remove` | `()` (both builds)                                                                                                                                                     |
| `handover_move_back`    | `()` (both builds; runs the same job in the other direction)                                                                                                           |
| `handover_use_old_copy` | `()` (both builds; only when the other app's copy is gone, see MOD4-03)                                                                                                |

`summary` after a merge: `{ added, alreadyThere, keptBoth: [{ kind: "album" \| "trip", name }], reconnect: string[] }`.

---

## Waves

Tasks in one wave edit disjoint files (apart from `en.json`, `lib.rs`'s command list and `capabilities/default.json`,
see above) and can run in parallel. A wave starts when the one before is committed and its stabilise pass is done.

| Wave | Tasks                                                                         | Workers                  | Why this order                                                         |
| ---- | ----------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------- |
| 1    | MOD4-01                                                                       | 1 Opus (plus owner runs) | The spike decides the clone method per system before anything is built |
| 2    | MOD4-02, MOD4-03, MOD4-04                                                     | 2 Opus, 1 Sonnet         | Clone helper, markers and family page, the API's library state         |
| 3    | MOD4-05 then MOD4-06 (one worker), MOD4-07 then MOD4-09 (one worker), MOD4-08 | 1 Opus, 2 Sonnet         | The job, and its UI against the fixed contract                         |
| 4    | MOD4-10, MOD4-11                                                              | 1 Sonnet, 1 Opus         | Docs, then MOD-4a verified on three systems                            |
| 5    | MOD4-12, MOD4-13, MOD4-14                                                     | 2 Opus, 1 Sonnet         | MOD-4b: merge engine, its orchestration, its UI                        |
| 6    | MOD4-15                                                                       | 1 Opus                   | MOD-4b verified, docs updated                                          |

15 tasks. MOD-4a (waves 1 to 4) ships on its own; MOD-4b (waves 5 and 6) follows.

---

## Wave 1: the spike

### MOD4-01 Spike: cloning, a moved cluster, Lightroom and the phone on three systems

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S. Throwaway code in the scratchpad plus one ignored Rust
  test that stays; results written into this doc under "Spike findings".
- **Files:** `apps/desktop/src-tauri/src/fsutil.rs` (an `#[ignore]` test `clone_spike` only), this doc.
- **What it answers, each with a number or a yes/no:**
  1. **Clone method per system.** macOS APFS: `libc::clonefile` per file (or `cp -c`). Linux Btrfs and XFS:
     `ioctl(FICLONE)`; ext4: plain copy. Windows NTFS: plain `std::fs::copy`; Windows 11 on a Dev Drive (ReFS):
     whether `CopyFileEx` block-clones by itself. Time and extra disk used for a 5 GB cluster built from the
     `pg_upgrade.rs` test fixture, on GitHub's macOS, Windows and Ubuntu runners and on the owner's Mac.
  2. **A copied cluster starts elsewhere.** Unix modes survive (Postgres refuses a data folder that isn't 0700);
     Windows ACLs inherited in the new folder let the embedded server start; `postmaster.pid` and `postmaster.opts`
     in the copy are harmless or must be skipped.
  3. **"Lifer ran since the copy" check.** `global/pg_control` changes on every start and clean stop of a cluster.
  4. **Path inventory.** `pg_dump` a migrated test database with derived files and grep it for the app data prefix:
     the full list of columns holding app-data paths (expected: the five above), feeding MOD4-05's check.
  5. **Lightroom (macOS and Windows).** With the plugin installed by Lifer (`plugin.ts`, into Lightroom's `Modules`),
     copy a test library to a scratch Beaver, uninstall Lifer, and run Identify and Send from Lightroom: it works
     with no reinstall and no new pairing (the key is in the database, `LrPasswords` keys it by the address).
     Beaver's Connected apps says the plugin is current. A hand-installed plugin from the release zip behaves the same.
  6. **The phone.** A paired phone finds the scratch Beaver with the copied certificate and instance id, with no new
     pairing (`companion_listener.rs:41`, `:577`).
  7. **Autostart.** Lifer's login item (`tauri-plugin-autostart`) can be read from Beaver to carry the choice over,
     and Lifer can switch its own off at a hidden start.
- **Done when:** this doc's "Spike findings" lists each answer, the chosen clone call per system, and any task change
  the findings force. If a system can't start a copied cluster, MOD-4 stops and the owner is told.

---

## Wave 2: the building blocks

### MOD4-02 Clone or copy a folder tree, and the spare-port Postgres helpers

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/desktop/src-tauri/src/fsutil.rs`, `apps/desktop/src-tauri/src/pg_upgrade.rs` (visibility only:
  `Servers`, `free_port`, `stop_server`, `dir_size`, `free_bytes`, `bytes_at` become `pub(crate)`; no behaviour
  change), their tests.
- **What changes:** `fsutil::clone_tree(from, to, skip: &[&str], progress: impl Fn(u64, u64), cancel: &AtomicBool)
-> Result<CloneReport, String>`: walks the tree, per file tries the spike's clone call and falls back to
  `std::fs::copy`, keeps Unix modes, copies symlinks as links, writes into `to.partial` and renames to `to` only
  when complete (so a half copy is never mistaken for a whole one), and reports `{ files, bytes, cloned: bool }`.
  `clone_tree_fits(from, to_parent) -> (needed, free)`: needed is 0 when a test clone of one file succeeds on that
  volume. No new crate.
- **Test:** a tree with nested folders, a 0700 folder, a symlink, a 0-byte and a 200 MB file copies identically
  (hash per file, modes); cancel midway leaves only `to.partial`, and a rerun replaces it; a missing source file
  is an error naming nothing private. Existing `pg_upgrade` tests pass unedited.

### MOD4-03 The handover marker, the family page's "moved" state, and the guards

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/desktop/src-tauri/src/handover.rs` (new), `src/family.rs`, `src/lib.rs` (startup only),
  `src/remove_data.rs`, `apps/desktop/src/family.html`, `family.js`, Rust tests.
- **What changes:**
  - `handover.rs`: `handed-over.json` in an app's app data folder, `{ to: identifier, name, at, libraryFolder }`,
    written atomically (`fsutil::write_atomic`). `read(app_data)`, `write`, `clear`. `sibling_app_data(app,
identifier)` resolves the other app's app data folder (`app_data_dir().parent().join(identifier)`), the one place
    either app names the other's folders.
  - `hand_library_to(library, app)`: rewrites `library-owner.json` (the only writer besides first claim, as MOD3-10
    promised) and `pub(crate)` wrappers around `family.rs`'s `read` and `write` for it.
  - Startup: `claim_at_startup` reads the marker before anything else. With one, the app starts no database and no
    API, and shows the family page with `moved=1`: "Your library now lives in Beaver", with **Open Beaver** and
    **Move back** (MOD4-06's job, its progress on the same page). If the other app's data folder is gone (it was
    removed), the page says "Beaver's copy of your library isn't on this computer anymore" and offers
    **Open my library as it was on <date>** (`handover_use_old_copy`: clears the marker and takes the library-owner
    file back). Started hidden at login (`companion::started_hidden`) with a marker: switch this app's autostart off
    and quit silently.
  - `remove_data.rs`: never removes a library folder whose `library-owner.json` names another app, and never removes
    a folder set aside as a backup by MOD4-06 without listing it in the confirm.
- **UX rules:** W3, W5, W8, N5, X4, S1.
- **Test:** Rust tests: a marker makes `claim_at_startup` refuse with the moved page and starts nothing; a torn marker
  counts as present (fail safe: the page shows, never the old database); `hand_library_to` flips the owner and
  `claim_library` then refuses the old owner; the owner file is respected when the library folder is
  `<app data>/data`; `remove_data` skips a library another app owns. Without a marker, every existing family test and
  the startup order are unchanged.

### MOD4-04 The API's library state, for "is Beaver empty" and Lifer's other-modes line

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it decides which path the job takes). **Size:** S.
- **Files:** `apps/api/src/settings/libraryState.ts` (new; registered from the app's route list), its integration
  test.
- **What changes:** `GET /settings/library-state` returns `{ photos, albums, trips, otherModes }`: `photos` counts
  `captures_all` rows for the account including trashed and every mode (so a photo in a mode switched off still
  makes Beaver non-empty), `otherModes` counts live photos whose `domain` isn't in the account's modes. Plain session
  auth, and the shell's token for the shell's own call. Cheap: one statement with `count(*) FILTER`.
- **Test:** a fresh account is all zeros; a trashed General photo with General off makes `photos` 1 and `otherModes`
  0; a Wildlife-only Lifer account with one General photo (arrived by sync) has `otherModes` 1. Takes well under
  100 ms on the 500,000-photo extreme seed.

---

## Wave 3: the job and its UI

### MOD4-05 Bring-over, part 1: find, check, copy, rewrite, migrate, verify

- **Model:** Opus 5.5. **Review:** Opus 5.5, with a second read of every path that deletes or renames. **Size:** L.
- **Files:** `apps/desktop/src-tauri/src/bring_over.rs` (new), `src/lib.rs` (command list), `capabilities/default.json`,
  Rust tests.
- **What changes:** one job in the shell (the API can't do it: it runs on the database being replaced), state in
  `app-data/bring-over.json` with phases `Checking`, `Copying`, `Verifying`, `Ready`, `Switching`, `Switched`,
  `Merging`, `Done` (the `pg_upgrade.rs` marker pattern), so every step resumes after a crash or quit.
  - **Find (`bring_over_find`).** The sibling Lifer folder (`handover::sibling_app_data`) with a `desktop-config.json`
    and either `app-data/postgres-data/PG_VERSION` or a remote mode. Blocked, in plain words, when: Lifer's pg upgrade
    marker exists ("Open Lifer once to finish its update"), `~/.lifer/settings.json` has a `migration` ("Open Lifer
    once to finish moving its library"), Lifer's `PG_VERSION` major isn't `BUNDLED_PG_MAJOR` ("Update Lifer and open
    it once"), there's no room, or Lifer's `postmaster.pid` names a live Postgres (stopped with `pg_ctl stop -m fast`
    first, as `embedded_db.rs` `stop_orphaned_postgres` does; refused only if that fails).
  - **Copy.** `fsutil::clone_tree` from Lifer's app data into `app-data/bring-over/stage/`, skipping `api.pid`,
    `database-backups`, `pack-*-cache.json`, pg upgrade work folders, and the library folder when it sits inside app
    data. The models cache into `bring-over/stage-cache/` (open decision 6). Record Lifer's `global/pg_control`
    fingerprint. Progress by bytes.
  - **Rewrite and check on a spare port.** Start the staged cluster with `Servers::start` on `free_port()`, using the
    staged password file. Before migrating: record per-table row counts for every table with a `user_id` column or a
    foreign key to `captures_all`, the `captures` view hash (the MOD-1 guard query), the instance id from
    `install_settings`, and a 200-row sample of `originals (id, ref, volume_id, volume_relative_path)`. Rewrite every
    text column whose value starts with Lifer's app data path to Beaver's (one `UPDATE ... SET c = $new || substr(c,
length($old) + 1) WHERE c LIKE $old || '%'` per column found in `information_schema.columns`, so a column added
    later is covered). Then `run_migrations` against it (no pre-update dump: the source is the backup); exit code 3
    means "Lifer is newer: update Beaver first".
  - **Verify.** Counts and the `captures` hash equal (or, if migrations were pending, equal for `captures_all`,
    `photos`, `originals`, `albums`, `album_captures`, `trips`, `user_species`, `api_keys`, `storage_volumes`), the
    instance id unchanged, the originals sample unchanged row for row, no text column still starts with Lifer's
    path, and 200 sampled `thumb_path` files exist. Stop the spare server. Any failure: phase `Failed` with the
    reason, the stage kept for a retry, Lifer untouched.
  - Commands: `bring_over_find`, `bring_over_start`, `bring_over_status`, `bring_over_cancel` (the contract above).
    Status also goes to the startup page through `pg_upgrade::report_setup` when the job runs before Beaver has a
    library (MOD4-08's picker path).
- **Test:** Rust integration tests on a fixture cluster in temp folders, both builds' identifiers faked: a full run
  ends `Ready` with paths rewritten and counts equal; killing the process in each phase and rerunning resumes without
  a second copy; a running fake Lifer Postgres is stopped first; a Lifer cluster from an older major is blocked with
  the right reason; the skip list test fails when the fixture gains an unknown top-level item. The real
  `~/Library/Application Support` is never touched (asserted by the paths the test passes in).

### MOD4-06 Bring-over, part 2: switch, recover, backups and Move back

- **Model:** Opus 5.5. **Review:** Opus 5.5, plus a read of the order of writes against "never two writers".
  **Size:** M. Same worker as MOD4-05, after it.
- **Files:** `apps/desktop/src-tauri/src/bring_over.rs`, `src/api.rs` (startup recovery hook only), `src/lib.rs`,
  `capabilities/default.json`, Rust tests.
- **What changes:**
  - **When to switch.** At `Ready`, the shell asks the API `GET /settings/library-state`. Empty and
    `SWITCH_WHEN_EMPTY`: switch now. Not empty: MOD-4a stops at `Ready` and the UI says merging comes in a later
    update; MOD-4b (MOD4-13) merges. Before switching, Lifer's `pg_control` fingerprint is checked again; changed
    means Lifer ran since the copy, so the job starts the copy over.
  - **The switch, in this order** (each step recorded in `bring-over.json` before it runs):
    1. Write Lifer's `handed-over.json` (to Beaver). From here Lifer can't open its database even if the library
       drive is unplugged.
    2. `hand_library_to(libraryFolder, Beaver)`.
    3. Stop Beaver's API and Postgres (`api::stop_api_async`).
    4. Rename Beaver's own `postgres-data`, `postgres-password`, `secrets`, `server-link.json`, companion files and
       `desktop-config.json` into `app-data/library-backups/<date> Beaver before bring-over/`. Move the staged items
       into place. Derived-image folders are merged, not replaced: files are named by photo id, so Lifer's staged
       files move into Beaver's folders beside any Beaver had (this is what lets MOD-4b find Beaver's thumbnails
       without copying them).
    5. Write `~/.beaver/settings.json` `dataDir` and `librarySeen` from Lifer's library folder, and Beaver's
       `desktop-config.json` from Lifer's (same mode, same server addresses, same folder). Turn Beaver's autostart on
       if Lifer's was.
    6. Carry Beaver's own choices into the switched database: `users.modes` becomes Lifer's modes plus Beaver's, with
       `modes_changed_at = now()` when that adds a mode, and each mode in Beaver's `mode_filing_rules` that Lifer's
       lacks is added. One SQL statement through the spare-port `psql` before the swap.
    7. `apply_config`: Beaver starts on the library; the window reloads; a toast says "Your Lifer library is here".
  - **Recovery at startup** (`api.rs`, before `check_library_owner`): a `Switching` marker finishes the remaining
    steps forward (every step is idempotent); it never rolls back once step 1 ran, because from then on Lifer is
    locked out and Beaver must end up owning a whole library. Before step 1, a crash just leaves the stage for a retry.
  - **Backups.** `library_backups` lists `library-backups/*` in this app's data folder, plus, in Beaver after a
    bring-over, Lifer's old database and derived files (in Lifer's data folder) as "Your Lifer library before it came
    over", with sizes. `library_backup_remove` deletes one after the UI's confirm (it can't be undone, F7); removing
    Lifer's old copy also deletes Lifer's `handed-over.json` target data but keeps the marker, so Lifer still opens
    to the moved page. Never touches the library folder.
  - **Move back** (`handover_move_back`, both builds, run from the moved page in Lifer or Settings > Library in
    Beaver): the same job with the directions swapped (Beaver's current database copied into Lifer's, Lifer's stale
    one set aside as a backup, Beaver gets the marker, the owner file names Lifer). Lifer's migrations decide the
    version rule: exit code 3 means "Update Lifer to move your library back", and nothing changes. Photos in other
    modes stay in the database, unseen in Lifer.
  - **No duplicates if run twice:** a source whose instance id equals this library's and whose own marker says it
    handed over here is "already here" and the job does nothing.
- **Test:** Rust tests in temp folders for each crash point (before step 1: Lifer still opens; after step 1, before
  step 7: Beaver finishes the switch at next start; at no point can both `claim_library` calls succeed, checked by a
  test that interleaves every step with both apps' startup checks). Move back then bring over again ends with one
  owner and two listed backups. Remove backup never deletes a file under the library folder.

### MOD4-07 Beaver: Settings > Library "Bring your Lifer library over"

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it starts the job and removes backups). **Size:** M.
- **Files:** `apps/web/src/pages/settings/BringOverGroup.tsx` (new) and its test, `pages/settings/LibrarySettings.tsx`
  (one line), `apps/web/src/lib/bringOver.ts` (new: typed wrappers over `lib/tauri.ts`'s invoke for the contract),
  `apps/web/src/locales/en.json`.
- **What changes:** a `SettingsGroup` shown in the Beaver build on the desktop when `bring_over_find` returns a
  library or a backup exists. Rows:
  - **Found, not started:** "Lifer library found" with the folder (wrapping, S8) and size, one line "Your photos stay
    where they are" and **Bring it over**. Blocked states say why with the one action that fixes it (S6).
  - **Running:** the shared progress bar with bytes, the phase in plain words ("Copying", "Checking the copy") and
    Cancel; leaving the page or the window keeps it running (F2, F4). On a plain copy over 10 GB, one line "This
    disk can't make instant copies, so this takes a while".
  - **Ready, Beaver not empty (MOD-4a):** "Merging into a library that already has photos comes in a later update."
  - **Done:** "Brought over on <date>" and **Move back to Lifer**.
  - **Backups:** one row each, size, **Remove** with the shared confirm Modal (`sm`), since removal can't be undone.
  - When the library folder is inside Lifer's app data (open decision 5): one line with the existing Move action.
    Polls `bring_over_status` every second while running, not otherwise.
- **UX rules:** C1, C6, L3, L5, F1, F2, F4, F7, A1, A4, S1, S6, S8, S10, W3, W5, W8, W9, W13.
- **Test:** each state renders from a mocked invoke; Bring it over calls start once; Cancel shows only before
  `switching`; Remove confirms then calls remove; nothing renders in the Lifer build or a browser. HIG screenshots
  per state, both themes, three widths, with the 200-character path and the hour-long copy.

### MOD4-08 Beaver's first run offers it

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it decides whether a database is created). **Size:** S.
- **Files:** `apps/desktop/src/picker.html`, `apps/desktop/src/picker.js`, `apps/web/src/pages/onboarding/ModesStep.tsx`
  and its test, `en.json`.
- **What changes:**
  - **Picker** (before Beaver has any database): when `bring_over_find` finds a library, the "Where should Beaver
    run?" step gains a first option, **Bring my Lifer library over**, with the folder and "Your photos stay where they
    are". Choosing it starts the job with progress on the startup page (Beaver has no library yet, so there is
    nothing to block; Back stays available until `switching`), then opens Beaver on the brought-over library and
    skips the "What do you photograph?" step's empty case: it opens preselected with Wildlife and asks only whether
    to add others.
  - **Onboarding** (Beaver already started on an empty library): ModesStep shows one quiet line with
    **Bring your Lifer library over**, which starts the job and continues onboarding; the toast arrives when done.
- **UX rules:** N5, D1, A5, F2, W3, W5, X4.
- **Test:** a picker run with a found Lifer library (faked via the command) shows the option first; without one, the
  picker is today's; Playwright: the onboarding line starts the job once and the first run still completes.

### MOD4-09 Lifer: the other-modes line, and the moved page's Move back

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S. Same worker as MOD4-07, after it.
- **Files:** `apps/web/src/pages/settings/LibrarySettings.tsx`, a small row component beside it, `en.json`;
  `apps/desktop/src/family.js` (the Move back button's progress text only, after MOD4-03).
- **What changes:** in any build, when `otherModes` from `GET /settings/library-state` is above zero, Settings >
  Library shows "{count, plural, one {# photo} other {# photos}} in other modes are kept. Open them in Beaver." For a
  Wildlife-only Lifer user the count is 0 and nothing renders, so Lifer is unchanged. The moved page shows Move
  back's progress from `bring_over_status`.
- **UX rules:** W9, W13, A1, L5.
- **Test:** count 0 renders nothing (snapshot identical to before); count 312 renders the line; HIG screenshots.

---

## Wave 4: docs and verification of MOD-4a

### MOD4-10 Docs

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Files:** a user guide page "Bring your Lifer library over" (what moves, what stays, how long, backups, Move back,
  what to do if it stops), `docs/docs/contributing/desktop-app.md` (the handover marker, `bring-over.json` phases,
  the copy list and skip list, the never-two-writers order of writes), `docs/plans/modular-photo-apps.md` (MOD-4a
  marked done when MOD4-11 passes), this doc's spike findings kept.
- **Test:** `npm run check:em-dashes`, prettier, links resolve.

### MOD4-11 Verify MOD-4a end to end on three systems

- **Model:** Opus 5.5. **Size:** M. Runs after every other wave 1 to 4 task is committed and no worker is editing.

1. **Suites:** `npm test`, `npm run test:integration` on `lifer_test` in the three mode sets, `check:api-types`,
   lint, `check:ux-code`, `check:copy`, the em dash scan, `cargo test` for both builds.
2. **Lifer unchanged:** the MOD-3 screenshot pass for a Lifer build with a Wildlife account matches; a Lifer start
   log shows no new step without a marker.
3. **Real installs** from a dry-run release on macOS (APFS), Windows (NTFS) and Linux (ext4, and Btrfs if a runner or
   VM has it), each with `HOME` and the OS data folders pointed at scratch, an invented library of 2,000 photos with
   albums, trips, an iNaturalist link stub, an API key for the Lightroom plugin, a server link to a Docker server, and
   a paired phone where available:
   - Bring over from Settings and from the picker. Everything appears; thumbnails load with Lifer's folder renamed
     away; the server push and pull carry on with nothing re-uploaded; the Lightroom plugin (macOS, Windows) and the
     phone work without pairing again; Lifer opens to the moved page.
   - Kill Beaver (`kill -9`, Task Manager) once in each phase, reopen: it resumes or finishes; at no point does Lifer
     open its database.
   - Open Lifer mid-copy through the family page's "Quit Beaver and open Lifer", make an edit, reopen Beaver: the
     job notices and copies again; the edit is there after the switch.
   - Run it twice: the second run does nothing. Move back: Lifer opens the library with every edit made in Beaver;
     Beaver shows the moved page. Remove each backup: the library folder is untouched.
   - Unplug the library drive (a disk image) after the switch and open Lifer: the moved page, not the old database.
4. **Timing:** a 50 GB app data folder on each system: CoW under a minute; plain copy with live progress and a usable
   window.

---

## Wave 5: MOD-4b, merging into a Beaver that already has photos

How it works: MOD-4a's copy, check and switch run unchanged, so Lifer's library becomes Beaver's (open decision 2)
and Beaver's own database is set aside as a backup. Then Beaver's photos are merged into it from that set-aside
database, which the shell starts on a spare port, read-only. Nothing is uploaded and no original is copied: merged
photos point at the same files on the same drives. The merge is a background job with progress, resumable, and safe
to run twice.

### MOD4-12 The merge engine (API)

- **Model:** Opus 5.5. **Review:** Opus 5.5 (data loss, duplicates, secrets). **Size:** L.
- **Files:** `apps/api/src/library/merge/mergeLibrary.ts` (job and route), `merge/mergeCaptures.ts`,
  `merge/copyTables.ts`, `merge/mergePlan.ts` (the table list), the app's route list; refactor only:
  `apps/api/src/sync/pushServer.ts` (export the capture update so it takes a forced base, no behaviour change);
  integration tests with two databases.
- **What changes:**
  - `POST /library/merge { sourceUrl, sourceSecretsDir, sourceAppData }`, shell token only (`requireShell`), starts
    `mergeJob` (`createJob`); `GET /library/merge` is its status. The source is a second `pg.Pool` used only for
    `SELECT`. Resume point in `install_settings.library_merge` (`{ sourceInstanceId, step, lastId }`).
  - **Order:** storage volumes, users' choices, albums, trips, saved spots, captures, then everything hanging off
    them, then species marks, as sync's push orders its feeds (`sync/push.ts` `run`).
  - **Users:** the one local user on each side maps to each other; modes and `mode_filing_rules` merged as in
    MOD4-06 step 6; nothing else on `users` changes.
  - **Storage volumes** match by `platform_volume_id` (unique per user, migration 050); an unknown one is added. Every
    `volume_id` copied after is mapped.
  - **Captures:** a source photo whose fingerprint matches a live target photo is the same photo: its metadata goes
    through the push path's update (`applyPushedCaptures`' statement, with the base forced when the source is newer,
    open decision 3, species never dropped), its album and trip membership and any original of a kind the target
    lacks are added, and nothing else of it is copied (no second set of versions). A source photo with no match keeps
    its id and is copied whole with every row hanging off it. A trashed source photo stays trashed.
  - **Generic table copy (`copyTables.ts`):** for each table in foreign-key order (read from `pg_constraint`), rows
    are read in batches of 1,000 and written with
    `INSERT INTO t SELECT * FROM jsonb_populate_recordset(NULL::t, $1) ON CONFLICT DO NOTHING`, after mapping
    `user_id`, capture ids (the fingerprint map) and volume ids. One function covers the many tables that hang off a
    photo (embeddings, smart tags, versions, breeds, places, iNaturalist observations, original copies, filing queue)
    with no per-table code. `mergePlan.ts` lists the skipped tables: the catalog (species, regions, sea zones,
    gazetteer, packs), `install_settings`, `schema_migrations`, `sessions`, `api_keys` (the base's keys win; a
    Lightroom or phone paired only to Beaver reconnects, and the summary says so), `password_reset_tokens`,
    `invite_codes`, `pipeline_runs`, and sync's bookkeeping (`sync_tombstones`, `capture_migrations`). A test fails
    when a table is neither copied nor skipped.
  - **Albums and trips** keep their ids, so a rerun matches them; same-named ones are kept and reported (open
    decision 4). Species marks go through `applyPushedUserSpecies`.
  - **Secrets:** any copied text value starting `lifer-enc:` is decrypted with a `SecretBox` on `sourceSecretsDir`
    and encrypted with the live one; a value that can't be decrypted is dropped and counted (the iNaturalist link is
    made again), never copied unreadable.
  - **Derived files:** paths under `sourceAppData` are rewritten to this app data folder; the files are already there
    (MOD4-06 merged the folders), so nothing is copied.
  - **Sync afterwards:** merged rows are `origin = 'local'` with `pushed_at` null, so a linked server receives them on
    the next push and dedupes by fingerprint.
  - The summary: added, already there, kept-both names, things to reconnect.
- **Test:** two databases from `TEST_DATABASE_URL`: target with 3 Wildlife photos, source with 5 General photos (one
  the same file as a target photo, one trashed, one on a drive both know, one with an iNaturalist token encrypted
  with the source key), albums with one same name. After merge: 7 live photos plus the trashed one, the duplicate
  newest-wins with species kept, both same-named albums, the token readable, volumes mapped, no row pointing at the
  source's app data. Killing the job mid-table and rerunning gives the same result; running twice adds nothing.
  Every existing sync test passes unedited. 50,000 source photos merge in under 10 minutes on CI.

### MOD4-13 Merge orchestration in the shell

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Files:** `apps/desktop/src-tauri/src/bring_over.rs` (the `Merging` phase), `src/api.rs` (a shell-token POST
  helper beside `report_picked_files`), Rust tests.
- **What changes:** at `Ready` with a non-empty Beaver, the switch runs as in MOD4-06 (the empty check no longer
  stops it), then phase `Merging`: start the set-aside Beaver cluster from `library-backups/<date> Beaver before
bring-over/` on a spare port (its own password file), call `POST /library/merge` with its URL, secrets folder and
  Beaver's app data path, and poll `GET /library/merge` into `bring_over_status`. The spare server runs until the
  job reports done, then stops; at next start a `Merging` marker starts it again and the job resumes. The window is
  usable throughout; Beaver's own photos appear as they merge. Move back during `Merging` is refused with "Wait for
  the merge to finish".
- **Test:** a faked API answers the merge calls: a quit mid-merge restarts the spare server and resumes; the spare
  server is stopped on success and on a clean quit; the backup set is never written to (opened with
  `default_transaction_read_only = on`).

### MOD4-14 Merge in the UI

- **Model:** Sonnet 5.5. **Review:** Opus 5.5. **Size:** S.
- **Files:** `apps/web/src/pages/settings/BringOverGroup.tsx` and its test, `en.json`.
- **What changes:** the "later update" line becomes the merge: "Your Beaver photos stay, and any photo in both
  libraries is kept once." with **Bring it over**. While merging: progress with counts. Done: the summary in plain
  words ("12,400 photos came over, 35 were already here"), the kept-both album and trip names in a list that
  filters past 8 (S11), and the reconnect lines ("Connect Lightroom again in Connected apps").
- **UX rules:** S7, S8, S11, F4, W8, W9, W13, A1.
- **Test:** each state from a mocked status; 300 kept-both names stay usable; HIG screenshots.

---

## Wave 6: verification of MOD-4b

### MOD4-15 Verify MOD-4b end to end, and docs

- **Model:** Opus 5.5. **Size:** M.

1. MOD4-11's suites and the Lifer-unchanged checks again.
2. On macOS, Windows and Linux with scratch homes: a Beaver with 500 General photos (20 of them also in the Lifer
   library), albums, a General filing rule and a server link; a Lifer with 2,000 Wildlife photos. Bring over: 2,480
   photos, no duplicate, every original resolves where it was, thumbnails for all, Beaver's filing rule kept, Lifer's
   server link kept and the push sends only Beaver's 480 new photos. Kill during the merge and reopen: it resumes.
3. Move back after a merge: Lifer shows 2,000 Wildlife photos and the "480 photos in other modes" line.
4. Update `modular-photo-apps.md` (MOD-4b done) and the user guide page (the merge, the summary, reconnecting).

---

## Spike findings

MOD4-01, 2026-12-24. macOS measured on the owner's Mac (APFS, Apple silicon) in a scratch folder, never the real app
data or Lightroom. Windows and Linux are ready to measure but **not yet run**: the `Clone spike` workflow
(`.github/workflows/clone-spike.yml`, started by hand only) runs the same test, `fsutil::tests::clone_spike`
(`cargo test --lib clone_spike -- --ignored --nocapture` with `LIFER_CLONE_SPIKE_DIR` and, optionally,
`LIFER_CLONE_SPIKE_GB` and `LIFER_CLONE_SPIKE_RESOURCES`), on ext4, Btrfs and XFS (loop devices), NTFS and a ReFS Dev
Drive (if the runner can make one). The test builds a real cluster with the bundled PostgreSQL, fills it to the size
asked, copies the whole app data folder with each method, and starts each copy.

| Question                                  | macOS (measured)                                                                                               | Windows, Linux                               |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| 1. Clone method, time and extra disk      | 6.49 GB, 1,747 files: `clonefile` 0.3 s, `std::fs::copy` 0.2 s, **0.00 GB extra for both**                     | Workflow run pending                         |
| 2. A copy starts elsewhere                | Yes, both methods: mode 0700 kept, a stale `postmaster.pid` (dead pid) cleared, old `postmaster.opts` harmless | Workflow (NTFS ACLs, Dev Drive) pending      |
| 3. `pg_control` changes on start and stop | Yes, the hash changes on start and again on clean stop, and is stable at rest                                  | Same file format; the workflow checks it too |
| 4. App-data paths in the database         | See below                                                                                                      | Same code                                    |
| 5. Lightroom keeps working                | Yes by code and a scratch `Modules` install; one change needed, see below                                      | Same code; Lightroom itself not run          |
| 6. The phone finds Beaver                 | Yes by code, no phone run                                                                                      | Same code                                    |
| 7. Autostart can be read and switched off | Yes by code                                                                                                    | Yes by code                                  |

**1. The clone call (MOD4-02).** Rust's `std::fs::copy` already clones on APFS (it calls `fclonefileat`), so macOS
needs nothing more for speed. MOD4-02 still uses an explicit clone per file, because the job and `clone_tree_fits`
need a reliable "was it cloned" answer for the space check, which `std::fs::copy` can't give:

- macOS: `libc::clonefile(from, to, CLONE_NOFOLLOW)` (the constant is `1`; libc doesn't export it), keeps modes.
- Linux: `ioctl(dst, libc::FICLONE, src)` then copy the mode; `EOPNOTSUPP`/`EXDEV` on ext4 falls back to
  `std::fs::copy` (which itself reflinks through `copy_file_range` where the kernel can; the workflow shows how much).
- Windows: `std::fs::copy` (`CopyFileExW`), reported as not cloned; whether a Dev Drive block-clones by itself is the
  workflow's Dev Drive step. If it does, `clone_tree_fits` should measure free space before and after its one-file
  test rather than trust `cloned`.
- The spike's `clone_file` in `fsutil.rs`'s tests is the shape to lift.

**2. Starting a copy.** Skip `postmaster.pid` in the copy list anyway (a copy of a stopped cluster has none, and the
job already refuses a live one); `postmaster.opts` is rewritten at every start and can be copied.

**3. "Lifer ran since the copy".** The SHA-256 of `global/pg_control` is enough on its own; size and mtime add
nothing.

**4. Path inventory (MOD4-05).** `lifer_test` holds no derived-file rows to grep (tests clean them up), so the list
comes from every `path.join(APP_DATA_DIR, ...)` in `apps/api` and `packages/core` that reaches a row:

- The five expected: `photos.display_path`, `thumb_path`, `preview_path`; `species.reference_display_path`,
  `reference_thumb_path`; `species_reference_photos.display_path`, `thumb_path`.
- **New: `originals.ref`** for a file waiting on this computer for an unplugged library drive
  (`app-data/library-incoming`, `uploads/managedFolders.ts` `LOCAL_HOLD_DIR`, moved by `filingQueue.ts`). The copy
  carries `library-incoming`, so the generic rewrite is right for it.
- Staged phone imports (`app-data/app-imports`) can sit in `import_job_files.path` while an import runs; the job
  should refuse while an import is running, like "moving".
- Everything else under app data (`medium`, `card`, `full`, `hdr`, `phone`, `square`, `cover-clip`, `video-preview`,
  `reference-gallery-*`) is found by photo id, never stored.
- **Two rewrite fixes for MOD4-05:** compare with `starts_with(c, $old)`, not `LIKE $old || '%'` (on Windows the
  backslashes in the path are `LIKE` escapes, and `_` in a folder name matches any character). And when the library
  folder sits inside Lifer's app data (`<app data>/data`), paths under it must **not** be rewritten (those originals
  stay where they are), so the rewrite skips values that start with the library folder. Beaver's Remove backup must
  skip that folder too, like `remove_data` (MOD4-03, MOD4-06).

**5. Lightroom.** Installed by "Lifer" into a scratch `Modules` (`LIFER_LIGHTROOM_SUPPORT_DIR`), then read as
Beaver: the plugin keeps working with no reinstall and no pairing, because it talks to `127.0.0.1:4310`, keeps its
key in `LrPasswords` by that address and the paired instance id in its prefs (both the same after a copy), and reads
the app's name from `/health`. Uninstalling Lifer leaves `Modules` alone. But **Beaver's Connected apps says
"older" (Update), not "current"**: `pluginState` treats a copy stamped for the other build as out of date, and the
menus still read "Identify species with Lifer". A hand-installed copy from Lifer's release zip is the same. Running
Install as Beaver restamps it in place (`LrToolkitIdentifier` unchanged, so prefs and the key stay). **Task change:**
MOD4-06's switch calls the API's plugin install once after the switch when a Lifer-stamped plugin is installed
(best effort, a failure only leaves the Update button), and MOD4-11 expects "current" after that. Running Identify
and Send inside Lightroom itself is still the owner's check in MOD4-11.

**6. The phone.** The listener's certificate is `companion-cert.pem`/`companion-key.pem` at the app data root
(`companion_listener.rs` `load_or_create_identity`), the pin the phone holds is that certificate's SHA-256, the mDNS
name and TXT carry the instance id from the API's `/health` (the copied database), the service type and port 4311 are
the same in both builds, and paired devices live in the database. A copy therefore answers as the same computer.
Not run with a real phone; MOD4-11 does.

**7. Autostart.** `tauri-plugin-autostart` names the entry after the product name: macOS
`~/Library/LaunchAgents/Lifer.plist` (enabled means the file exists; no `launchctl` call), Windows `HKCU\...\Run`
value `Lifer` plus its `StartupApproved` entry, Linux `~/.config/autostart/Lifer.desktop`. Beaver reads Lifer's with
`auto_launch` (already in the lock file through the plugin) built with the name `Lifer`, or by checking those three
places. Lifer switches its own off at a hidden start with `app.autolaunch().disable()`, as MOD4-03 plans. Read only
by code; MOD4-11 checks it on each system.

**Nothing stops MOD-4 on macOS.** If the workflow shows a system that can't start a copied cluster, MOD-4 stops there
and the owner is told.

## Risks

| Risk                                                                 | Guard                                                                                               |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Two apps write one library after a crash mid-switch                  | Lifer's marker written first; switch only rolls forward after it; interleaving test (MOD4-06)       |
| Lifer opens its old database with the library drive unplugged        | App-data marker checked before the database, independent of the library folder (MOD4-03)            |
| Lifer edits after the copy are lost                                  | `pg_control` fingerprint checked before the switch; changed means copy again (MOD4-06)              |
| Thumbnails vanish when the old copy is removed                       | Every app-data path rewritten, and a check that none is left (MOD4-05)                              |
| iNaturalist and share links unreadable                               | The at-rest key is copied (4a); merged values re-encrypted (4b)                                     |
| Removing Lifer's data deletes the library Beaver uses                | `remove_data` skips a library another app owns (MOD4-03)                                            |
| A plain copy on Windows fills the disk                               | Space check before the copy, written to `.partial`, Cancel, the window stays usable                 |
| Same instance id in two databases                                    | The marker keeps the old one closed; Remove backup ends it                                          |
| The merge duplicates photos or versions                              | Fingerprint map; a matched photo copies only metadata, membership and missing originals; rerun test |
| A new table is silently left out of the merge or the copy            | Tests fail when a table or top-level app data item is neither copied nor skipped                    |
| A Lightroom or phone pairing made only in Beaver stops after a merge | Named in the summary with the one place to reconnect                                                |
| Lifer older than the library at Move back                            | Lifer's own migrations refuse (exit code 3) and nothing changes                                     |
